import type { HostContext, InferenceProvider, OrganResult, Outcome, Recall, RetrievalQuery } from '../shared/contracts';
import { execute, type ExecutorDeps } from './executor';
import type { Registry } from './registry';
import type { Store } from './store';

/** What a background service receives. `execute` is the same executor foreground turns use. */
export interface ServiceHost {
  store: Store;
  registry: Registry;
  provider: InferenceProvider;
  recall: Recall;
  now: () => Date;
  fetch: typeof fetch;
  log: { info(obj: object, msg?: string): void; warn(obj: object, msg?: string): void; error(obj: object, msg?: string): void };
  /** `persist` stores the result; it runs in the transaction that settles confirmed effects (see executor). */
  execute(request: { capability: string; args: unknown }, host: HostContext, signal?: AbortSignal, persist?: (result: OrganResult) => void): Promise<Outcome>;
}

/**
 * A background service: default export of src/server/<lane>/service.ts (e.g.
 * src/server/work/service.ts). boot starts each after migrations, seeding and
 * startup reconciliation, before listening, and stops each on shutdown before
 * the store closes. Adding one never edits boot.
 */
export interface HostService {
  name: string;
  start(host: ServiceHost): void | Promise<void>;
  /** Stop timers and stop leasing; leases still held simply expire. */
  stop?(): void | Promise<void>;
}

const serviceModules = import.meta.glob<{ default: HostService }>('./*/service.ts', { eager: true });
const memoryModules = import.meta.glob<{ default: (store: Store) => Recall }>('./memory/index.ts', { eager: true });

export function discoverServices(modules: Record<string, { default: HostService }> = serviceModules): HostService[] {
  return Object.entries(modules)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, mod]) => {
      if (!mod.default || typeof mod.default.start !== 'function') throw new Error(`${path} must default-export a HostService (src/server/lifecycle.ts)`);
      return mod.default;
    });
}

/** Recall from src/server/memory/index.ts, or an honest empty one until the memory lane lands. */
export function loadRecall(store: Store, now: () => Date = () => new Date()): Recall {
  const factory = Object.values(memoryModules)[0]?.default;
  if (factory) return factory(store);
  return {
    ready: false,
    retrieve(habitatId: string, query: RetrievalQuery) {
      const at = query.at ?? now().toISOString();
      return { habitatId, query: { text: query.text, at, forProvider: query.forProvider ?? false }, claims: [], withheld: [], conflicts: [], retrievedAt: now().toISOString() };
    },
  };
}

/** Start services in order; returns a stopper that stops them in reverse order. */
export async function startServices(services: HostService[], host: Omit<ServiceHost, 'execute'> & { deps: ExecutorDeps }): Promise<() => Promise<void>> {
  const { deps, ...rest } = host;
  const serviceHost: ServiceHost = { ...rest, execute: (request, h, signal, persist) => execute(deps, request, h, signal, persist) };
  const started: HostService[] = [];
  for (const s of services) {
    await s.start(serviceHost);
    started.push(s);
    host.log.info({ service: s.name }, 'service started');
  }
  return async () => {
    for (const s of started.reverse()) {
      try {
        await s.stop?.();
      } catch (err) {
        host.log.error({ err, service: s.name }, 'service failed to stop');
      }
    }
  };
}
