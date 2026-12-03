import Fastify, { type FastifyInstance, type FastifyPluginAsync, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { InferenceProvider, Recall } from '../shared/contracts';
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
  /** Memory retrieval (src/server/memory/index.ts via lifecycle.loadRecall). boot always sets it; tests may omit it. */
  recall?: Recall;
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
  /** Hosted mode only: the one public origin (e.g. https://frankenstein.example). Unset = loopback only. */
  publicOrigin?: string;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const isLoopbackHost = (hostname: string) => LOOPBACK.has(hostname.toLowerCase());

/** Returns a reason to refuse, or undefined when Host, Origin and fetch metadata are acceptable. */
export function checkOrigin(req: FastifyRequest, publicOrigin?: string): string | undefined {
  const host = req.headers.host ?? '';
  let hostname: string;
  try {
    hostname = new URL(`http://${host}`).hostname;
  } catch {
    return 'Bad Host header.';
  }
  const expectedOrigin = publicOrigin ? new URL(publicOrigin).origin : `http://${host}`;
  if (publicOrigin ? host !== new URL(publicOrigin).host : !isLoopbackHost(hostname)) return `Host ${host} is not served here.`;
  if (SAFE_METHODS.has(req.method)) return undefined;
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== expectedOrigin) return `Origin ${origin} may not change state here.`;
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return `Cross-site request (${site}) refused.`;
  return undefined;
}

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 1_000_000 });
  app.decorate('frank', opts.services);
  app.decorateRequest('habitatId', '');
  app.decorateRequest('sessionId', '');

  // Same-origin session: an HttpOnly cookie maps to one habitat in the store.
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
    // Before any session work: refuse unexpected hosts (DNS rebinding) and cross-site state changes (CSRF).
    const refusal = checkOrigin(req, opts.publicOrigin);
    if (refusal) return reply.code(403).send({ error: 'forbidden_origin', message: refusal });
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
