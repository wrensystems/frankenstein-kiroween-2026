import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import type { ViteDevServer } from 'vite';
import { buildApp, isLoopbackHost } from './app';
import { selectProvider } from './inference';
import { discoverServices, loadRecall, startServices } from './lifecycle';
import { reconcileUnknownEffects } from './reconcile';
import { openSpendLedger } from './spend-ledger';
import { discoverOrgans } from './registry';
import { seedHabitats } from './seed';
import { openStore } from './store';

export interface BootOptions {
  root: string;
  /** Present in dev: Vite serves the client from source in middleware mode. */
  vite?: ViteDevServer;
}

/**
 * The one provider spend ledger for this machine user, shared by every data
 * dir, checkout and qualification database. Deliberately NOT moved by
 * FRANKENSTEIN_DATA_DIR or FRANKENSTEIN_DB; tests pass their own ledger to openStore.
 */
export function providerBudgetFile(): string {
  const base = process.env.LOCALAPPDATA ?? process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share');
  return join(base, 'frankenstein', 'provider-budget.sqlite');
}

/**
 * Runtime data lives outside the source tree and outside synced folders:
 * %LOCALAPPDATA%\frankenstein on Windows, $XDG_DATA_HOME/frankenstein or
 * ~/.local/share/frankenstein elsewhere. FRANKENSTEIN_DATA_DIR overrides.
 */
export function dataDir(): string {
  if (process.env.FRANKENSTEIN_DATA_DIR) return process.env.FRANKENSTEIN_DATA_DIR;
  if (process.env.LOCALAPPDATA) return join(process.env.LOCALAPPDATA, 'frankenstein');
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), 'frankenstein');
}

/** Start the single web process: store, registry, provider, routes and client. */
export async function boot({ root, vite }: BootOptions) {
  const dbFile = resolve(process.env.FRANKENSTEIN_DB ?? join(dataDir(), 'frankenstein.db'));
  const spend = openSpendLedger(providerBudgetFile());
  const store = openStore(dbFile, undefined, { spend });
  const habitats = seedHabitats(store);
  const defaultHabitatId = process.env.FRANKENSTEIN_HABITAT ?? habitats[0]?.id;
  if (!defaultHabitatId || !store.getHabitat(defaultHabitatId)) {
    throw new Error('No synthetic habitat found. Add one under fixtures/habitats/.');
  }
  const registry = discoverOrgans();
  // The repository root from main.ts's module path (never cwd), for the key-file containment check.
  const provider = selectProvider(undefined, process.env, root);
  const interrupted = store.markInterruptedDispatches();
  // shortcut: hosted mode has no sign-in yet; it is for synthetic judge deployments only (006).
  const publicOrigin = process.env.FRANKENSTEIN_HOSTED === '1' ? process.env.FRANKENSTEIN_PUBLIC_ORIGIN : undefined;
  if (process.env.FRANKENSTEIN_HOSTED === '1' && !publicOrigin) throw new Error('FRANKENSTEIN_HOSTED=1 needs FRANKENSTEIN_PUBLIC_ORIGIN.');

  const now = () => new Date();
  const recall = loadRecall(store, now);
  const app = await buildApp({
    services: { store, registry, provider, defaultHabitatId, now, fetch, recall },
    clientDir: vite ? undefined : join(root, 'dist', 'client'),
    logger: true,
    publicOrigin,
  });
  if (interrupted) app.log.warn({ interrupted }, 'Effects left dispatched by a previous process are now unknown and need reconciliation.');
  // Independent scoped reads for unknown effects (organs with reconcile()). Never writes.
  const reconciled = await reconcileUnknownEffects({ store, registry, now, fetch });
  if (reconciled.checked) app.log.info({ ...reconciled }, 'Startup reconciliation of unknown effects');
  const stopServices = await startServices(discoverServices(), { store, registry, provider, recall, now, fetch, log: app.log, deps: { store, registry, now, fetch } });

  if (vite) {
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not_found' });
      reply.hijack();
      vite.middlewares(req.raw, reply.raw, () => {
        reply.raw.statusCode = 404;
        reply.raw.end('Not found');
      });
    });
  }

  const port = Number(process.env.PORT ?? 4317);
  const host = process.env.HOST ?? '127.0.0.1';
  if (!isLoopbackHost(host) && !publicOrigin) {
    throw new Error(
      `Refusing to listen on ${host}: set FRANKENSTEIN_HOSTED=1 and FRANKENSTEIN_PUBLIC_ORIGIN for a hosted deployment (synthetic habitats only until sign-in exists).`,
    );
  }
  const rel = relative(root, dbFile);
  if (!rel.startsWith('..') || /onedrive/i.test(dbFile)) {
    app.log.warn({ dbFile }, 'The database is inside the repository or a synced folder. Set FRANKENSTEIN_DATA_DIR to a local disk path.');
  }
  await app.listen({ port, host });
  app.log.info({ organs: registry.names(), provider: provider.info.label, habitat: defaultHabitatId }, 'Frankenstein is awake');

  const close = async () => {
    await stopServices();
    await app.close();
    await vite?.close();
    store.close();
    spend.close();
    process.exit(0);
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  return app;
}
