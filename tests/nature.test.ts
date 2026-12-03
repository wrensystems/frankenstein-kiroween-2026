import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { HostContext } from '../src/shared/contracts';
import { execute } from '../src/server/executor';
import { discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';

/**
 * nature.find against dated recordings of the iNaturalist API (tests/recorded/inaturalist, made
 * by scripts/record-world.mjs). A query with no recording gets an empty, valid answer; any
 * other host throws. No request leaves the machine.
 */
const NOW = new Date('2026-12-03T21:10:00.000Z');
const recordings = new Map<string, any>();
for (const f of readdirSync('tests/recorded/inaturalist')) {
  const r = JSON.parse(readFileSync(`tests/recorded/inaturalist/${f}`, 'utf8'));
  recordings.set(r.request, r.response);
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const recorded = (async (input: string | URL | Request) => {
  const url = String(input);
  if (new URL(url).host !== 'api.inaturalist.org') throw new TypeError(`no recording for ${url}`);
  return recordings.has(url) ? json(recordings.get(url)) : json({ total_results: 0, page: 1, per_page: 3, results: [] });
}) as typeof fetch;
const offline = (async () => {
  throw new TypeError('fetch failed');
}) as unknown as typeof fetch;

const host: HostContext = { habitatId: 'hab_test', actor: { kind: 'person', id: 'ses_test' }, deadline: new Date(NOW.getTime() + 30_000).toISOString(), budget: {} };
const registry = discoverOrgans();
const call = (args: unknown, fetchImpl: typeof fetch) =>
  execute({ registry, store: openStore(':memory:'), now: () => NOW, fetch: fetchImpl }, { capability: 'nature.find', args }, host);

async function ok(args: unknown, fetchImpl: typeof fetch = recorded) {
  const out = await call(args, fetchImpl);
  if (!out.ok) throw new Error(`failed: ${out.failure.state} ${out.failure.message}`);
  return { ...out.result, content: out.result.content as any };
}

describe('nature.find', () => {
  it('shows a photo with its licence and credit when the licence allows it', async () => {
    const r = await ok({ query: 'barn owl', limit: 2 });
    const family = r.content.taxa[0];
    expect(family).toMatchObject({ taxonId: 20413, scientificName: 'Tytonidae', commonName: 'Barn Owls', rank: 'family', url: 'https://www.inaturalist.org/taxa/20413' });
    expect(family.photo).toMatchObject({ shown: true, licenseCode: 'cc-by-nc', pageUrl: 'https://www.inaturalist.org/photos/80583761' });
    const art = r.artifacts[0]!;
    expect(art.kind).toBe('image');
    if (art.kind === 'image') {
      expect(art.payload.image.url).toBe('https://inaturalist-open-data.s3.amazonaws.com/photos/80583761/medium.jpg');
      expect(art.payload.link).toBe('https://www.inaturalist.org/taxa/20413');
    }
    expect(art.provenance.rights).toMatchObject({ status: 'licensed', license: 'CC BY-NC' });
    expect(art.provenance.rights.credit).toContain('Phil Chaon');
    expect(art.provenance).toMatchObject({ dataOrigin: 'public', execution: 'live', source: { name: 'iNaturalist', upstreamId: '20413' } });
  });

  it('does not show an all-rights-reserved photo: it links out instead', async () => {
    const r = await ok({ query: 'barn owl', limit: 2 });
    const genus = r.content.taxa[1];
    expect(genus).toMatchObject({ scientificName: 'Tyto', photo: { shown: false, licenseCode: null } });
    expect(genus.photo.imageUrl).toBeUndefined();
    const art = r.artifacts[1]!;
    expect(art.kind).toBe('text');
    if (art.kind === 'text') {
      expect(art.payload.body).toContain('reserves all rights');
      expect(art.payload.body).toContain('https://www.inaturalist.org/taxa/20414');
    }
    expect(JSON.stringify(r.artifacts[1])).not.toContain('static.inaturalist.org/photos/65372280');
    expect(r.content.summary).toMatch(/1 with a photo whose licence allows showing it/);
  });

  it('gives a different answer for a different query', async () => {
    const owl = await ok({ query: 'barn owl', limit: 2 });
    const monarch = await ok({ query: 'monarch', limit: 3 });
    expect(monarch.content.taxa.map((t: any) => t.scientificName)).toContain('Danaus plexippus');
    expect(monarch.content.taxa.map((t: any) => t.taxonId)).not.toEqual(owl.content.taxa.map((t: any) => t.taxonId));
    const none = await ok({ query: 'zzzqqxx' });
    expect(none.content.taxa).toEqual([]);
    expect(none.content.summary).toContain('https://www.inaturalist.org/taxa/search?q=zzzqqxx');
  });

  it('shows only the licences that allow display and cropping', async () => {
    const recording = structuredClone(recordings.get('https://api.inaturalist.org/v1/taxa?q=monarch&per_page=3&is_active=true&locale=en'));
    const codes = ['cc-by-nd', 'cc0', 'cc-by-nc-nd'];
    recording.results.forEach((t: any, i: number) => (t.default_photo.license_code = codes[i]));
    const out = await ok({ query: 'monarch', limit: 3 }, (async () => json(recording)) as unknown as typeof fetch);
    expect(out.content.taxa.map((t: any) => t.photo.shown)).toEqual([false, true, false]);
    expect(out.artifacts.map((a) => a.kind)).toEqual(['text', 'image', 'text']);
    expect(out.artifacts[1]!.provenance.rights.status).toBe('public_domain');
  });

  it('links out when the photo is not https on a declared image host', async () => {
    const recording = structuredClone(recordings.get('https://api.inaturalist.org/v1/taxa?q=monarch&per_page=3&is_active=true&locale=en'));
    const urls = [
      'http://static.inaturalist.org/photos/1/medium.jpg',
      'https://images.example.net/photos/2/medium.jpg',
      'https://static.inaturalist.org/photos/3/medium.jpg',
    ];
    recording.results.forEach((t: any, i: number) => {
      t.default_photo.license_code = 'cc-by';
      t.default_photo.medium_url = urls[i];
    });
    const out = await ok({ query: 'monarch', limit: 3 }, (async () => json(recording)) as unknown as typeof fetch);
    expect(out.content.taxa.map((t: any) => t.photo.shown)).toEqual([false, false, true]);
    expect(out.artifacts.map((a) => a.kind)).toEqual(['text', 'text', 'image']);
    expect(JSON.stringify(out.artifacts.slice(0, 2))).not.toMatch(/images\.example|http:\/\/static/);
    expect(out.artifacts[2]!.provenance.note).toMatch(/directly from the iNaturalist image host/);
  });

  it('when iNaturalist is down, fails with a next step and a link', async () => {
    const out = await call({ query: 'barn owl' }, offline);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.failure.state).toBe('unavailable');
      expect(out.failure.nextStep).toContain('https://www.inaturalist.org/taxa/search?q=barn%20owl');
    }
  });

  it('refuses an empty query', async () => {
    expect((await call({ query: '  ' }, recorded)).ok).toBe(false);
  });
});
