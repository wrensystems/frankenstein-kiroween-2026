import Fastify, { type FastifyInstance, type FastifyPluginAsync, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { InferenceProvider } from '../shared/contracts';
import type { Registry } from './registry';
import type { Store } from './store';

/** Services every route plugin receives as `app.frank`. */
export interface Services {
  store: Store;
  registry: Registry;
  provider: InferenceProvider;
  defaultHabitatId: string;
  now: () => Date;
  fetch: typeof fetch;
}

declare module 'fastify' {
  interface FastifyInstance {
    frank: Services;
  }
  interface FastifyRequest {
    /** Habitat bound to this request's session. Derived server-side only. */
    habitatId: string;
    sessionId: string;
  }
}

/** Route plugins discovered from src/server/routes/<name>.ts (default export). */
const routeModules = import.meta.glob<{ default: FastifyPluginAsync }>('./routes/*.ts', { eager: true });

const SESSION_COOKIE = 'fk_session';

export interface AppOptions {
  services: Services;
  /** Built client directory to serve (production). */
  clientDir?: string;
  logger?: boolean;
}

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 1_000_000 });
  app.decorate('frank', opts.services);
  app.decorateRequest('habitatId', '');
  app.decorateRequest('sessionId', '');

  // Same-origin session: an HttpOnly cookie maps to one habitat in the store.
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
    const { store, defaultHabitatId } = opts.services;
    const existing = readCookie(req, SESSION_COOKIE);
    const habitat = existing ? store.sessionHabitat(existing) : undefined;
    if (existing && habitat) {
      req.sessionId = existing;
      req.habitatId = habitat;
      return;
    }
    const id = `ses_${randomUUID()}`;
    store.createSession(id, defaultHabitatId);
    req.sessionId = id;
    req.habitatId = defaultHabitatId;
    reply.header('set-cookie', `${SESSION_COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax`);
  });

  for (const [path, mod] of Object.entries(routeModules).sort(([a], [b]) => a.localeCompare(b))) {
    if (typeof mod.default !== 'function') throw new Error(`${path} must default-export a Fastify plugin`);
    await app.register(mod.default);
  }

  if (opts.clientDir && existsSync(opts.clientDir)) {
    await app.register(fastifyStatic, { root: opts.clientDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/')) return reply.sendFile('index.html');
      return reply.code(404).send({ error: 'not_found' });
    });
  }
  return app;
}

function readCookie(req: FastifyRequest, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=') || undefined;
  }
  return undefined;
}
