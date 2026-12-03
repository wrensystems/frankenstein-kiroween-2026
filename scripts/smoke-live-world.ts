/**
 * Live smoke for sky.viewing, books.find and nature.find against the real Open-Meteo,
 * Open Library and iNaturalist APIs. Not part of `pnpm test` (CI stays offline).
 * Prints one JSON record per capability: HTTP calls and statuses, time, rights, a short result.
 * Usage: pnpm exec tsx scripts/smoke-live-world.ts   (a few requests; be kind to free services)
 */
import books from '../src/server/organs/books/index';
import nature from '../src/server/organs/nature/index';
import viewing from '../src/server/organs/sky_viewing/index';
import { openStore } from '../src/server/store';

const store = openStore(':memory:');
const calls: { url: string; status: number }[] = [];
const recordingFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  calls.push({ url: String(input), status: res.status });
  return res;
};
const ctx = (name: string) => {
  const at = new Date();
  return {
    host: { habitatId: 'smoke', actor: { kind: 'job' as const, id: 'smoke' }, deadline: new Date(at.getTime() + 20_000).toISOString(), budget: {} },
    signal: AbortSignal.timeout(20_000),
    now: () => new Date(),
    fetch: recordingFetch,
    publicCache: store.publicCache(name),
    effects: store.effects('smoke'),
  };
};

const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const runs = [
  ['sky.viewing', () => viewing.run({ place: { name: 'Calgary', latitudeDeg: 51.0447, longitudeDeg: -114.0719, elevationM: 0 }, zone: 'America/Edmonton', date: tomorrow }, ctx('sky.viewing'))],
  ['books.find', () => books.run({ query: 'frankenstein', limit: 2 }, ctx('books.find'))],
  ['nature.find', () => nature.run({ query: 'barn owl', limit: 2 }, ctx('nature.find'))],
] as const;

for (const [name, run] of runs) {
  calls.length = 0;
  const r = await run();
  console.log(
    JSON.stringify(
      {
        capability: name,
        at: new Date().toISOString(),
        calls: [...calls],
        provenance: { execution: r.provenance.execution, rights: r.provenance.rights, note: r.provenance.note },
        artifacts: r.artifacts.map((a) => `${a.kind}: ${a.title}`),
        summary: String((r.content as { summary: string }).summary).slice(0, 400),
      },
      null,
      2,
    ),
  );
}
