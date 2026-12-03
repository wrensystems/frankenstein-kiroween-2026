import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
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
  const store = openStore(dbFile);
  const habitats = seedHabitats(store);
  const app = await buildApp({
    services: { store, registry: discoverOrgans(), provider, defaultHabitatId: habitats[0]!.id, now: () => new Date(), fetch: recordedFetch },
  });
  return { app, store, close: async () => { await app.close(); store.close(); } };
}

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
