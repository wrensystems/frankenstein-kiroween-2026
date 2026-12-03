import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { HostContext } from '../src/shared/contracts';
import { execute } from '../src/server/executor';
import { discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';

/**
 * books.find against dated recordings of Open Library (tests/recorded/openlibrary, made by
 * scripts/record-world.mjs). A query with no recording gets an empty, valid answer; any other
 * host throws. No request leaves the machine.
 */
const NOW = new Date('2026-12-03T21:10:00.000Z');
const recordings = new Map<string, unknown>();
for (const f of readdirSync('tests/recorded/openlibrary')) {
  const r = JSON.parse(readFileSync(`tests/recorded/openlibrary/${f}`, 'utf8'));
  recordings.set(r.request, r.response);
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const recorded = (async (input: string | URL | Request) => {
  const url = String(input);
  if (new URL(url).host !== 'openlibrary.org') throw new TypeError(`no recording for ${url}`);
  if (recordings.has(url)) return json(recordings.get(url));
  return url.includes('/editions.json') ? json({ error: 'notfound' }, 404) : json({ numFound: 0, docs: [] });
}) as typeof fetch;
const status = (code: number) => (async () => new Response('', { status: code })) as unknown as typeof fetch;
const offline = (async () => {
  throw new TypeError('fetch failed');
}) as unknown as typeof fetch;

const host: HostContext = { habitatId: 'hab_test', actor: { kind: 'person', id: 'ses_test' }, deadline: new Date(NOW.getTime() + 30_000).toISOString(), budget: {} };
const registry = discoverOrgans();
const call = (args: unknown, fetchImpl: typeof fetch) =>
  execute({ registry, store: openStore(':memory:'), now: () => NOW, fetch: fetchImpl }, { capability: 'books.find', args }, host);

async function ok(args: unknown, fetchImpl: typeof fetch = recorded) {
  const out = await call(args, fetchImpl);
  if (!out.ok) throw new Error(`failed: ${out.failure.state} ${out.failure.message}`);
  return { ...out.result, content: out.result.content as any };
}

describe('books.find', () => {
  it('searches works with author, first year, edition count and a link back', async () => {
    const r = await ok({ query: 'frankenstein', limit: 3 });
    const w = r.content.works[0];
    expect(w).toMatchObject({ workId: 'OL450063W', authors: ['Mary Shelley'], firstPublishYear: 1818, editionCount: 2187, url: 'https://openlibrary.org/works/OL450063W' });
    expect(w.matchingEdition).toMatchObject({ editionId: 'OL36620178M', year: 2015, url: 'https://openlibrary.org/books/OL36620178M' });
    expect(r.content.works).toHaveLength(3);
    expect(r.artifacts.map((a) => a.kind)).toEqual(['text', 'text', 'text']);
    expect((r.artifacts[0]!.payload as any).body).toContain('https://openlibrary.org/works/OL450063W');
    expect(r.artifacts[0]!.provenance).toMatchObject({ dataOrigin: 'public', execution: 'live', source: { name: 'Open Library', upstreamId: 'OL450063W' } });
    expect(r.artifacts[0]!.provenance.rights.status).toBe('unknown');
  });

  it('lists the editions of one work with publisher, date, year and ISBN', async () => {
    const r = await ok({ work: 'OL450063W', limit: 4 });
    expect(r.content.mode).toBe('work');
    expect(r.content.total).toBe(2187);
    expect(r.content.works[0]).toMatchObject({ title: 'Frankenstein; or, The Modern Prometheus', authors: ['Mary Shelley'] });
    expect(r.content.editions).toHaveLength(4);
    expect(r.content.editions[0]).toMatchObject({ editionId: 'OL62603167M', publishers: ['Deutscher Taschenbuch Verlag'], year: 1980, isbn: '3423018607' });
    // A dd/mm/yyyy date still gives a year.
    expect(r.content.editions[2]).toMatchObject({ publishDate: '31/12/2024', year: 2024, isbn: '9788576576457' });
  });

  it('gives a different answer for a different query, and says plainly when nothing matches', async () => {
    const r = await ok({ query: 'zzzqqxx' });
    expect(r.content.works).toEqual([]);
    expect(r.content.summary).toMatch(/no work matching/);
    expect(r.content.summary).toContain('https://openlibrary.org/search?q=zzzqqxx');
    expect(r.artifacts).toEqual([]);
  });

  it('names a work that does not exist', async () => {
    const out = await call({ work: 'OL1W' }, recorded);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.failure.state).toBe('not_found');
  });

  it('refuses arguments that name neither or both of query and work', async () => {
    expect((await call({}, recorded)).ok).toBe(false);
    expect((await call({ query: 'a', work: 'OL1W' }, recorded)).ok).toBe(false);
    expect((await call({ work: 'frankenstein' }, recorded)).ok).toBe(false);
  });

  it('when Open Library is down, fails with a next step and a link, not an invented answer', async () => {
    for (const f of [offline, status(503)]) {
      const out = await call({ query: 'frankenstein' }, f);
      expect(out.ok).toBe(false);
      if (!out.ok) {
        expect(out.failure.state).toBe('unavailable');
        expect(out.failure.nextStep).toContain('https://openlibrary.org/search?q=frankenstein');
      }
    }
  });

  it('reports rate limiting as quota with the wait it was told', async () => {
    const limited = (async () => new Response('', { status: 429, headers: { 'retry-after': '30' } })) as unknown as typeof fetch;
    const out = await call({ query: 'frankenstein' }, limited);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.failure).toMatchObject({ state: 'quota', retryAfterMs: 30_000 });
  });
});
