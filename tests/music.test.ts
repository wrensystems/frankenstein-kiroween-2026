import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { execute } from '../src/server/executor';
import { discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';
import { buildQuery, createThrottle } from '../src/server/organs/music';
import { host } from './helpers/recorded';

type Rec = { request: string; retrievedAt: string; httpStatus: number; response: Record<string, unknown> };
const rec = (type: string) => JSON.parse(readFileSync(new URL(`./recorded/musicbrainz/${type}.json`, import.meta.url), 'utf8')) as Rec;
const recorded = { recording: rec('recording'), release: rec('release'), artist: rec('artist') };

const NOW = new Date('2026-12-03T21:05:00.000Z');

/** Recorded transport for MusicBrainz. `status` forces an HTTP failure instead. */
function setup(status = 200, store = openStore(':memory:')) {
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host !== 'musicbrainz.org') throw new TypeError(`no recording for ${url.host}`);
    seen.push({ url: url.toString(), headers: init?.headers as Record<string, string> });
    const type = url.pathname.split('/').pop() as keyof typeof recorded;
    if (status !== 200) return new Response(JSON.stringify({ error: 'The MusicBrainz web server is currently busy. Please try again later.' }), { status, headers: status === 503 ? { 'retry-after': '3' } : {} });
    return new Response(JSON.stringify(recorded[type].response), { status: 200 });
  }) as typeof globalThis.fetch;
  const deps = { registry: discoverOrgans(), store, now: () => NOW, fetch };
  const call = (args: unknown) => execute(deps, { capability: 'music.find', args }, host(NOW));
  return { seen, call, store, deps };
}
type Item = { type: string; mbid: string; title: string; artist?: string; url: string; releases: { url: string }[]; details: string[] };
const items = (r: { content: unknown }) => (r.content as { items: Item[] }).items;

// Real calls wait one second between requests, so allow for that.
describe('music.find', { timeout: 20_000 }, () => {
  it('finds recordings with MBIDs, artist, releases and MusicBrainz links, and credits MusicBrainz', async () => {
    const s = setup();
    const out = await s.call({ query: 'Gymnopédie no. 1', artist: 'Satie', limit: 3 });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(s.seen[0]!.url).toBe(recorded.recording.request); // the query the organ builds is the one that was recorded
    const first = items(out.result)[0]!;
    expect(first).toMatchObject({ type: 'recording', title: expect.stringContaining('Gymnop'), artist: 'Erik Satie' });
    expect(first.mbid).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect(first.url).toBe(`https://musicbrainz.org/recording/${first.mbid}`);
    expect(first.details.join(' ')).toMatch(/length \d+:\d\d/);
    expect(items(out.result).some((i) => i.releases.some((r) => r.url.startsWith('https://musicbrainz.org/release/')))).toBe(true);
    expect(out.result.provenance).toMatchObject({
      execution: 'live', dataOrigin: 'public', source: { name: 'MusicBrainz' }, rights: { license: 'CC0-1.0' },
    });
    expect(out.result.provenance.rights.credit).toMatch(/MusicBrainz/);
    expect(out.result.artifacts[0]).toMatchObject({ kind: 'text', payload: { format: 'plain', body: expect.stringContaining(first.mbid) } });
  });

  it('sends a User-Agent that names the project', async () => {
    const s = setup();
    await s.call({ query: 'Gymnopédie no. 1', artist: 'Satie' });
    expect(s.seen[0]!.headers['User-Agent']).toMatch(/^Frankenstein\/\d.* \( https:\/\/github\.com\/wrensystems\/frankenstein-kiroween-2026 \)$/);
  });

  it('searches releases and artists too, each with its own links and details', async () => {
    const s = setup();
    const rel = await s.call({ query: 'Kind of Blue', artist: 'Miles Davis', type: 'release' });
    const artist = await s.call({ query: 'Nina Simone', type: 'artist' });
    expect(s.seen.map((x) => x.url)).toEqual([recorded.release.request, recorded.artist.request]);
    if (!rel.ok || !artist.ok) throw new Error('search failed');
    expect(items(rel.result)[0]).toMatchObject({ type: 'release', artist: 'Miles Davis', url: expect.stringMatching(/^https:\/\/musicbrainz\.org\/release\//) });
    expect(items(artist.result)[0]).toMatchObject({ type: 'artist', title: 'Nina Simone', mbid: '2944824d-4c26-476f-a981-be849081942f' });
    expect(items(artist.result)[0]!.details.join(' ')).toMatch(/Person.*US/);
  });

  it('escapes quotes so the person\'s words cannot add search operators', () => {
    expect(buildQuery('recording', 'a" OR title:"b', 'x\\y')).toBe('recording:"a\\" OR title:\\"b" AND artist:"x\\\\y"');
    expect(buildQuery('artist', 'Nina', 'ignored')).toBe('artist:"Nina"');
  });

  it('names the wait when MusicBrainz is busy, and shows the same search from cache when it has one', async () => {
    const store = openStore(':memory:');
    const busyFirst = await setup(503, store).call({ query: 'Gymnopédie no. 1', artist: 'Satie' });
    expect(busyFirst).toMatchObject({ ok: false, failure: { state: 'quota', retryAfterMs: 3000 } });
    await setup(200, store).call({ query: 'Gymnopédie no. 1', artist: 'Satie' });
    const cached = await setup(503, store).call({ query: 'Gymnopédie no. 1', artist: 'Satie' });
    expect(cached.ok).toBe(true);
    if (!cached.ok) return;
    expect(cached.result.provenance.execution).toBe('cache');
    expect(cached.result.provenance.note).toMatch(/MusicBrainz is unavailable.*cached on \d{4}-\d{2}-\d{2}/);
    expect(items(cached.result)[0]!.artist).toBe('Erik Satie');
  });

  it('refuses a reply whose ids are not MBIDs, so a link is never built from arbitrary text', async () => {
    const s = setup();
    const real = recorded.artist.response as { artists: { id: string }[] };
    const bad = { ...real, artists: [{ ...real.artists[0]!, id: '../../evil?x=1' }] };
    const deps = { ...s.deps, fetch: (async () => new Response(JSON.stringify(bad), { status: 200 })) as typeof globalThis.fetch };
    const out = await execute(deps, { capability: 'music.find', args: { query: 'Nina Simone', type: 'artist' } }, host(NOW));
    expect(out).toMatchObject({ ok: false, failure: { state: 'invalid_result' } });
  });

  it('reports a failed lookup honestly when nothing is cached', async () => {
    const out = await setup(500).call({ query: 'anything' });
    expect(out).toMatchObject({ ok: false, failure: { state: 'unavailable' } });
  });
});

describe('request spacing', () => {
  it('queues calls at least one interval apart, in order', async () => {
    let t = 10_000;
    const slept: number[] = [];
    const wait = createThrottle(1000, () => t, async (ms) => {
      slept.push(ms);
      t += ms;
    });
    await wait(); // first goes at once
    await wait(); // second waits the whole interval
    t += 400;
    await wait(); // 400 ms already passed, so it waits 600
    t += 5000;
    await wait(); // long gap: no wait
    expect(slept).toEqual([1000, 600]);
  });

  it('puts the organ\'s own calls through that queue (two calls, one gap of a second)', async () => {
    const s = setup();
    await s.call({ query: 'Nina Simone', type: 'artist' }); // may wait for an earlier test's call
    const t0 = Date.now();
    await s.call({ query: 'Nina Simone', type: 'artist' });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(900);
  }, 15_000);
});
