import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import recorded from './fixtures/aic-search-lantern.json';
import type { HostContext, Organ } from '../src/shared/contracts';
import { execute } from '../src/server/executor';
import { Registry, discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';

// Recorded transport: the dated AIC response in tests/fixtures (source, request, time, rights inside).
const RECORDED_AT = recorded.retrievedAt;
function recordedFetch(onlyQuery: string): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.searchParams.get('q') !== onlyQuery) {
      return new Response(JSON.stringify({ pagination: { total: 0 }, config: recorded.response.config, data: [] }), { status: 200 });
    }
    return new Response(JSON.stringify(recorded.response), { status: 200 });
  }) as typeof fetch;
}
const offlineFetch = (async () => {
  throw new TypeError('fetch failed');
}) as unknown as typeof fetch;

function host(at: Date): HostContext {
  return { habitatId: 'hab_test', actor: { kind: 'person', id: 'ses_test' }, deadline: new Date(at.getTime() + 30_000).toISOString(), budget: {} };
}

describe('registry discovery', () => {
  it('finds museum.find from its folder and publishes an input schema', async () => {
    const registry = discoverOrgans();
    expect(registry.names()).toContain('museum.find');
    const [museum] = (await registry.describe()).filter((d) => d.name === 'museum.find');
    expect(museum?.argsSchema.required).toEqual(['query']);
    expect(museum?.connection.state).toBe('ready');
  });

  it('rejects duplicate capability names', () => {
    const o = { name: 'x.find', timeoutMs: 1, run: async () => ({}) } as unknown as Organ;
    expect(() => new Registry([o, o])).toThrow(/Duplicate/);
  });
});

describe('store', () => {
  it('enables foreign keys, FTS5 and generic habitat-scoped artifacts', () => {
    const store = openStore(':memory:');
    expect(store.db.pragma('foreign_keys', { simple: true })).toBe(1);
    store.upsertHabitat({ id: 'hab_test', name: 'Test (fictional)', dataOrigin: 'fictional', city: 'Chicago', zone: 'America/Chicago', description: 'test' });
    const stored = store.insertArtifact(
      {
        id: 'placeholder',
        kind: 'text',
        title: 'Note',
        payload: { format: 'plain', body: 'hello' },
        provenance: {
          source: { name: 'Frankenstein' },
          retrievedAt: '2026-12-03T00:00:00.000Z',
          rights: { status: 'original', credit: 'Original text' },
          sensitivity: 'personal',
          dataOrigin: 'fictional',
          execution: 'local',
        },
      },
      { habitatId: 'hab_test' },
    );
    expect(stored.artifact.id).toMatch(/^art_/);
    expect(store.listArtifacts('hab_test')).toHaveLength(1);
    expect(store.listArtifacts('hab_other')).toHaveLength(0);
    expect(() =>
      store.insertArtifact(stored.artifact, { habitatId: 'hab_missing' }),
    ).toThrow(/FOREIGN KEY/);
  });
});

describe('museum.find through the executor', () => {
  it('maps a recorded AIC response to credited public-domain image artifacts', async () => {
    const store = openStore(':memory:');
    const now = () => new Date(RECORDED_AT);
    const outcome = await execute({ registry: discoverOrgans(), store, now, fetch: recordedFetch('lantern') }, { capability: 'museum.find', args: { query: 'lantern' } }, host(now()));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const { artifacts, provenance } = outcome.result;
    expect(provenance.execution).toBe('live');
    expect(artifacts.length).toBeGreaterThan(0);
    const first = artifacts[0]!;
    expect(first.kind).toBe('image');
    expect(first.provenance.rights).toMatchObject({ status: 'public_domain', license: 'CC0-1.0' });
    expect(first.provenance.rights.credit).toContain('The Art Institute of Chicago');
    expect(first.provenance.source.url).toBe(`https://www.artic.edu/artworks/${first.provenance.source.upstreamId}`);
    if (first.kind === 'image') expect(first.payload.image.url).toMatch(/^https:\/\/www\.artic\.edu\/iiif\/2\/.+\/full\/843,\/0\/default\.jpg$/);
  });

  it('gives a different result for a different query', async () => {
    const store = openStore(':memory:');
    const deps = { registry: discoverOrgans(), store, fetch: recordedFetch('lantern') };
    const a = await execute(deps, { capability: 'museum.find', args: { query: 'lantern' } }, host(new Date()));
    const b = await execute(deps, { capability: 'museum.find', args: { query: 'owl' } }, host(new Date()));
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.result.artifacts.map((x) => x.title)).not.toEqual(b.result.artifacts.map((x) => x.title));
  });

  it('falls back to the dated cache when the live API is unreachable', async () => {
    const store = openStore(':memory:', () => new Date(RECORDED_AT));
    const registry = discoverOrgans();
    await execute({ registry, store, fetch: recordedFetch('lantern') }, { capability: 'museum.find', args: { query: 'lantern' } }, host(new Date()));
    const later = () => new Date('2026-12-10T12:00:00.000Z');
    const out = await execute({ registry, store, now: later, fetch: offlineFetch }, { capability: 'museum.find', args: { query: 'portico at dusk' } }, host(later()));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.result.provenance.execution).toBe('cache');
    expect(out.result.provenance.asOf).toBe(new Date(RECORDED_AT).toISOString());
    expect(out.result.provenance.note).toMatch(/closest cached search "lantern"/);
  });

  it('returns actionable failures for bad arguments and an empty cache', async () => {
    const store = openStore(':memory:');
    const registry = discoverOrgans();
    const bad = await execute({ registry, store }, { capability: 'museum.find', args: { query: '' } }, host(new Date()));
    expect(bad).toMatchObject({ ok: false, failure: { state: 'invalid_arguments' } });
    const down = await execute({ registry, store, fetch: offlineFetch }, { capability: 'museum.find', args: { query: 'lantern' } }, host(new Date()));
    expect(down).toMatchObject({ ok: false, failure: { state: 'unavailable' } });
    const unknown = await execute({ registry, store }, { capability: 'museum.nothing', args: {} }, host(new Date()));
    expect(unknown).toMatchObject({ ok: false, failure: { state: 'unknown_capability' } });
  });

  it('times out a slow organ', async () => {
    const slow: Organ<{ q: string }, null> = {
      name: 'slow.read', title: 'Slow', description: 'slow', effect: 'read', args: z.object({ q: z.string() }), result: z.null(),
      allowedTargets: [], requiredGrants: [], dataClasses: [], timeoutMs: 20, artifactKinds: [],
      connection: () => ({ state: 'ready' }),
      run: () => new Promise(() => {}),
    };
    const out = await execute({ registry: new Registry([slow]), store: openStore(':memory:') }, { capability: 'slow.read', args: { q: 'x' } }, host(new Date()));
    expect(out).toMatchObject({ ok: false, failure: { state: 'timeout' } });
  });
});
