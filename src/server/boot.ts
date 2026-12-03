import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import type { ViteDevServer } from 'vite';
import { buildApp } from './app';
import { selectProvider } from './inference';
import { discoverOrgans } from './registry';
import { seedHabitats } from './seed';
import { openStore } from './store';

export interface BootOptions {
  root: string;
  /** Present in dev: Vite serves the client from source in middleware mode. */
  vite?: ViteDevServer;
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
  const store = openStore(dbFile);
  const habitats = seedHabitats(store);
  const defaultHabitatId = process.env.FRANKENSTEIN_HABITAT ?? habitats[0]?.id;
  if (!defaultHabitatId || !store.getHabitat(defaultHabitatId)) {
    throw new Error('No synthetic habitat found. Add one under fixtures/habitats/.');
  }
  const registry = discoverOrgans();
  const provider = selectProvider();

  const app = await buildApp({
    services: { store, registry, provider, defaultHabitatId, now: () => new Date(), fetch },
    clientDir: vite ? undefined : join(root, 'dist', 'client'),
    logger: true,
  });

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
  const rel = relative(root, dbFile);
  if (!rel.startsWith('..') || /onedrive/i.test(dbFile)) {
    app.log.warn({ dbFile }, 'The database is inside the repository or a synced folder. Set FRANKENSTEIN_DATA_DIR to a local disk path.');
  }
  await app.listen({ port, host });
  app.log.info({ organs: registry.names(), provider: provider.info.label, habitat: defaultHabitatId }, 'Frankenstein is awake');

  const close = async () => {
    await app.close();
    await vite?.close();
    store.close();
    process.exit(0);
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  return app;
}
