import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Registry } from '../src/server/registry';
import {
  ApprovalRecord,
  InferenceGrant,
  type EgressReservation,
  type Organ,
  EncounterHistory,
  ExhibitList,
  ResetResponse,
  SessionInfo,
  StoredArtifact,
  TurnEvent,
  TurnRecord,
  type InferenceProvider,
} from '../src/shared/contracts';
import { buildApp } from '../src/server/app';
import { fixtureProvider } from '../src/server/inference/fixture';
import { discoverOrgans } from '../src/server/registry';
import { seedHabitats } from '../src/server/seed';
import { openSpendLedger } from '../src/server/spend-ledger';
import { openStore } from '../src/server/store';
import { recordedFetch } from './helpers/recorded';

const dir = mkdtempSync(join(tmpdir(), 'frankenstein-api-'));
const dbFile = join(dir, 'test.db');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A provider that fails the test if the server asks it for anything. */
const noInference: InferenceProvider = {
  info: { id: 'none', label: 'must not be called', kind: 'fixture', modalities: ['text'], toolCalling: false, egress: false },
  propose() {
    throw new Error('replay must not call inference');
  },
};

async function start(provider: InferenceProvider) {
  // Tests never touch the machine-wide spend ledger: each store gets its own in-memory one.
  const store = openStore(dbFile, undefined, { spend: openSpendLedger(':memory:') });
  const habitats = seedHabitats(store);
  const app = await buildApp({
    services: { store, registry: discoverOrgans(), provider, defaultHabitatId: habitats[0]!.id, now: () => new Date(), fetch: recordedFetch },
  });
  return { app, store, close: async () => { await app.close(); store.close(); } };
}

describe('HTTP boundary, approvals and egress grants', () => {
  const taskWrite: Organ<{ content: string }, null> = {
    name: 'task.create', title: 'Test tasks', description: 'Create a task', effect: 'write',
    args: z.object({ content: z.string().min(1) }), result: z.null(),
    allowedTargets: ['tasks:test'], requiredGrants: [], dataClasses: ['habitat_text'], timeoutMs: 1000, artifactKinds: [],
    connection: () => ({ state: 'ready' }),
    target: () => 'tasks:test/inbox',
    run: async () => ({ content: null, artifacts: [], provenance: { source: { name: 'Test tasks' }, retrievedAt: new Date().toISOString(), rights: { status: 'owner', credit: 'Yours' }, sensitivity: 'personal', dataOrigin: 'fictional', execution: 'simulated' } }),
  };

  async function boundaryApp(provider: InferenceProvider = fixtureProvider) {
    const store = openStore(':memory:', undefined, { spend: openSpendLedger(':memory:') });
    const habitats = seedHabitats(store);
    const app = await buildApp({ services: { store, registry: new Registry([taskWrite]), provider, defaultHabitatId: habitats[0]!.id, now: () => new Date(), fetch: recordedFetch } });
    const res = await app.inject({ method: 'GET', url: '/api/session' });
    const cookie = String(res.headers['set-cookie']).split(';')[0]!;
    const post = (url: string, payload?: unknown, headers: Record<string, string> = {}) =>
      app.inject({
        method: 'POST',
        url,
        headers: { cookie, ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
        payload: payload === undefined ? undefined : JSON.stringify(payload),
      });
    const turnEvents = async (payload: unknown) => (await post('/api/turns', payload)).body.trim().split('\n').map((l) => TurnEvent.parse(JSON.parse(l)));
    return { app, store, cookie, post, turnEvents };
  }

  it('refuses foreign hosts and cross-site state changes', async () => {
    const { app, post } = await boundaryApp();
    expect((await app.inject({ method: 'GET', url: '/api/session', headers: { host: 'evil.example' } })).statusCode).toBe(403);
    expect((await post('/api/habitat/reset', undefined, { origin: 'https://evil.example' })).statusCode).toBe(403);
    expect((await post('/api/habitat/reset', undefined, { 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
    expect((await post('/api/habitat/reset', undefined, { origin: 'http://localhost:80' })).statusCode).toBe(200);
    await app.close();
  });

  it('runs a write only after the person previews and approves that exact payload', async () => {
    const { app, post, turnEvents } = await boundaryApp();
    const invoke = { capability: 'task.create', args: { content: 'Fix the clock' } };
    const denied = await turnEvents({ text: 'task', invoke });
    expect(denied.find((e) => e.type === 'tool.failed')).toMatchObject({ failure: { state: 'permission_missing' } });

    const previewRes = await post('/api/approvals', invoke);
    expect(previewRes.statusCode, previewRes.body).toBe(201);
    const preview = ApprovalRecord.parse(previewRes.json());
    expect(preview).toMatchObject({ status: 'pending', target: 'tasks:test/inbox', payload: { content: 'Fix the clock' } });
    expect((await turnEvents({ text: 'task', invoke })).some((e) => e.type === 'tool.failed')).toBe(true); // pending is not approved
    expect(ApprovalRecord.parse((await post(`/api/approvals/${preview.id}/approve`)).json()).status).toBe('approved');

    const changed = await turnEvents({ text: 'task', invoke: { ...invoke, args: { content: 'Fix the clock twice' } } });
    expect(changed.find((e) => e.type === 'tool.failed')).toMatchObject({ failure: { state: 'permission_missing' } });
    const done = await turnEvents({ text: 'task', invoke });
    expect(done.some((e) => e.type === 'tool.completed')).toBe(true);
    const again = await turnEvents({ text: 'task', invoke });
    expect(again.find((e) => e.type === 'tool.failed')).toMatchObject({ failure: { state: 'permission_missing' } });
    expect((await post(`/api/approvals/${preview.id}/approve`)).statusCode).toBe(409);
    await app.close();
  });

  it('sends nothing to a live provider without a grant, and reserves and settles with one', async () => {
    const seen: (EgressReservation | undefined)[] = [];
    let bound: { ok: true; maxUsd: number } | { ok: false; reason: string } = { ok: true, maxUsd: 0.05 };
    const live: InferenceProvider = {
      info: { id: 'test-live', label: 'Test live provider', kind: 'live', model: 'm', modalities: ['text'], toolCalling: false, egress: true, budgetAccount: 'openai' },
      maxCost: () => bound,
      async *propose(input) {
        seen.push(input.egress);
        yield { type: 'text', text: 'hello' };
        yield { type: 'usage', inputTokens: 10, outputTokens: 5, costUsd: 0.01 };
      },
    };
    const { app, store, post, turnEvents } = await boundaryApp(live);
    const blocked = await turnEvents({ text: 'hi' });
    expect(seen).toHaveLength(0);
    expect(blocked.find((e) => e.type === 'text')).toMatchObject({ text: expect.stringMatching(/not approved/) });

    const grant = InferenceGrant.parse((await post('/api/inference/grants', { providerId: 'test-live', maxCostUsd: 0.2, hours: 1 })).json());
    await turnEvents({ text: 'hi' });
    expect(seen[0]).toMatchObject({ grantId: grant.id, providerId: 'test-live', reservedUsd: 0.05 });
    const after = store.listInferenceGrants(grant.habitatId)[0]!;
    expect(after).toMatchObject({ reservedUsd: 0, spentUsd: 0.01 });

    // A bound above what is left of the ceiling (0.19) is refused before dispatch.
    bound = { ok: true, maxUsd: 0.5 };
    const tooDear = await turnEvents({ text: 'hi' });
    expect(tooDear.find((e) => e.type === 'text')).toMatchObject({ text: expect.stringMatching(/maximum cost exceeds/) });
    // A provider that cannot bound the call (e.g. unknown model) is refused too.
    bound = { ok: false, reason: 'No pinned price for model "m".' };
    const unknown = await turnEvents({ text: 'hi' });
    expect(unknown.find((e) => e.type === 'text')).toMatchObject({ text: expect.stringMatching(/No pinned price/) });
    expect(seen).toHaveLength(1);
    expect(store.listInferenceGrants(grant.habitatId)[0]).toMatchObject({ reservedUsd: 0, spentUsd: 0.01 });
    // The account's global budget row moved with the grant.
    expect(store.providerBudget('openai')).toMatchObject({ maxUsd: 10, reservedUsd: 0, spentUsd: 0.01 });
    expect((await app.inject({ method: 'GET', url: '/api/inference/budget' })).json()).toMatchObject({ account: 'openai', maxUsd: 10, spentUsd: 0.01 });
    await app.close();
  });
});

describe('encounter persistence, replay and exhibits over HTTP', () => {
  let cookie = '';
  let turnId = '';
  let exhibitId = '';

  it('creates a session bound to a synthetic habitat with seeded history', async () => {
    const s = await start(fixtureProvider);
    const res = await s.app.inject({ method: 'GET', url: '/api/session' });
    cookie = String(res.headers['set-cookie']).split(';')[0]!;
    const info = SessionInfo.parse(res.json());
    expect(info.habitat.id).toBe('hab_marrow_lane');
    expect(info.habitats.map((h) => h.id)).toEqual(['hab_marrow_lane', 'hab_tidewater']);
    expect(info.provider.label).toMatch(/fixture/i);
    const seeded = (await s.app.inject({ method: 'GET', url: '/api/artifacts', headers: { cookie } })).json().artifacts as StoredArtifact[];
    expect(seeded.map((a) => a.artifact.title)).toContain('Dream: the lantern shop');
    expect(seeded.every((a) => a.artifact.provenance.dataOrigin === 'fictional')).toBe(true);
    await s.close();
  });

  it('streams a turn, persists it and saves a sourced exhibit', async () => {
    const s = await start(fixtureProvider);
    const res = await s.app.inject({
      method: 'POST',
      url: '/api/turns',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { text: 'owl', invoke: { capability: 'museum.find', args: { query: 'owl' } } },
    });
    const events = res.body.trim().split('\n').map((l) => TurnEvent.parse(JSON.parse(l)));
    expect(events[0]!.type).toBe('turn.accepted');
    expect(events.at(-1)!.type).toBe('turn.completed');
    turnId = (events[0] as Extract<TurnEvent, { type: 'turn.accepted' }>).turnId;
    const images = events.filter((e): e is Extract<TurnEvent, { type: 'artifact' }> => e.type === 'artifact').map((e) => e.stored);
    expect(images.length).toBeGreaterThan(0);

    const saved = await s.app.inject({
      method: 'POST',
      url: '/api/exhibits',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { title: 'Owls I liked', artifactIds: [images[0]!.artifact.id], itemNotes: { [images[0]!.artifact.id]: 'the pillar' } },
    });
    expect(saved.statusCode).toBe(201);
    const exhibit = StoredArtifact.parse(saved.json());
    exhibitId = exhibit.artifact.id;
    if (exhibit.artifact.kind !== 'exhibit') throw new Error('expected an exhibit');
    expect(exhibit.artifact.payload.items[0]).toMatchObject({ credit: images[0]!.artifact.provenance.rights.credit, note: 'the pillar' });

    const bad = await s.app.inject({ method: 'POST', url: '/api/exhibits', headers: { cookie, 'content-type': 'application/json' }, payload: { title: 'x', artifactIds: ['art_nope'] } });
    expect(bad.statusCode).toBe(422);
    await s.close();
  });

  it('replays the turn and reopens the exhibit after a restart without inference', async () => {
    const s = await start(noInference);
    const history = EncounterHistory.parse((await s.app.inject({ method: 'GET', url: '/api/encounter', headers: { cookie } })).json());
    expect(history.turns).toHaveLength(1);
    const t = history.turns[0]!;
    expect(t.id).toBe(turnId);
    expect(t.status).toBe('completed');
    expect(t.messages[0]).toMatchObject({ role: 'person', text: 'owl' });
    expect(t.toolCalls[0]).toMatchObject({ capability: 'museum.find', status: 'completed' });
    expect(t.artifacts.length).toBeGreaterThan(0);

    const one = TurnRecord.parse((await s.app.inject({ method: 'GET', url: `/api/turns/${turnId}`, headers: { cookie } })).json());
    expect(one.artifacts.map((a) => a.artifact.id)).toEqual(t.artifacts.map((a) => a.artifact.id));

    const reopened = StoredArtifact.parse((await s.app.inject({ method: 'GET', url: `/api/exhibits/${exhibitId}`, headers: { cookie } })).json());
    expect(reopened.artifact.title).toBe('Owls I liked');
    expect(ExhibitList.parse((await s.app.inject({ method: 'GET', url: '/api/exhibits', headers: { cookie } })).json()).exhibits).toHaveLength(1);
    await s.close();
  });

  it('keeps habitats apart, switches, and resets only the current one', async () => {
    const s = await start(fixtureProvider);
    const other = await s.app.inject({ method: 'GET', url: '/api/session' }); // a second visitor
    const otherCookie = String(other.headers['set-cookie']).split(';')[0]!;
    expect((await s.app.inject({ method: 'GET', url: `/api/turns/${turnId}`, headers: { cookie: otherCookie } })).statusCode).toBe(200); // same default habitat

    const switched = SessionInfo.parse((await s.app.inject({ method: 'POST', url: '/api/session/habitat', headers: { cookie: otherCookie, 'content-type': 'application/json' }, payload: { habitatId: 'hab_tidewater' } })).json());
    expect(switched.habitat.name).toMatch(/Tomas/);
    expect((await s.app.inject({ method: 'GET', url: `/api/turns/${turnId}`, headers: { cookie: otherCookie } })).statusCode).toBe(404);
    const tomas = (await s.app.inject({ method: 'GET', url: '/api/artifacts', headers: { cookie: otherCookie } })).json().artifacts as StoredArtifact[];
    expect(tomas.map((a) => a.artifact.title)).toContain('Dream: moths in the engine room');
    expect(tomas.map((a) => a.artifact.title)).not.toContain('Dream: the lantern shop');

    const reset = ResetResponse.parse((await s.app.inject({ method: 'POST', url: '/api/habitat/reset', headers: { cookie } })).json());
    expect(reset.habitat.id).toBe('hab_marrow_lane');
    expect(reset.removed.turns).toBe(1);
    const after = EncounterHistory.parse((await s.app.inject({ method: 'GET', url: '/api/encounter', headers: { cookie } })).json());
    expect(after.turns).toHaveLength(0);
    const reseeded = (await s.app.inject({ method: 'GET', url: '/api/artifacts', headers: { cookie } })).json().artifacts as StoredArtifact[];
    expect(reseeded.map((a) => a.artifact.title).sort()).toEqual(['Correction: not stars any more', 'Dream: the lantern shop', 'Journal: after the night shift', 'Promise: fix Theo\'s mantel clock']);
    expect((await s.app.inject({ method: 'GET', url: '/api/artifacts', headers: { cookie: otherCookie } })).json().artifacts).toHaveLength(tomas.length);
    await s.close();
  });
});
