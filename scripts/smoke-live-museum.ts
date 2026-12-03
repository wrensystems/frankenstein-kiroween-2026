/**
 * Live smoke for museum.find against the real Met and AIC APIs.
 * Not part of `pnpm test` (CI stays offline). Prints one JSON record:
 * sources, time, HTTP statuses, rights, what came back, and whether each
 * collection's first image is fetchable from this machine.
 * Usage: pnpm smoke:museum [query]
 */
import museum from '../src/server/organs/museum/index';
import { openStore } from '../src/server/store';

const query = process.argv[2] ?? 'lantern';
const at = new Date();
const store = openStore(':memory:');
const calls: { url: string; status: number }[] = [];
const recordingFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  calls.push({ url: String(input), status: res.status });
  return res;
};

const result = await museum.run(
  { query, collections: ['met', 'aic'], limit: 2 },
  {
    host: { habitatId: 'smoke', actor: { kind: 'job', id: 'smoke' }, deadline: new Date(at.getTime() + 20_000).toISOString(), budget: {} },
    signal: AbortSignal.timeout(20_000),
    now: () => new Date(),
    fetch: recordingFetch,
    publicCache: store.publicCache('museum.find'),
    effects: store.effects('smoke'),
  },
);

const imageChecks: Record<string, string> = {};
for (const a of result.artifacts) {
  if (a.kind !== 'image' || imageChecks[a.provenance.source.name]) continue;
  const img = await fetch(a.payload.image.url);
  imageChecks[a.provenance.source.name] =
    `${img.status} ${img.headers.get('content-type') ?? ''}${img.headers.get('cf-mitigated') ? ` cf-mitigated=${img.headers.get('cf-mitigated')}` : ''} embed=${a.payload.embed}`;
}

console.log(
  JSON.stringify(
    {
      query,
      at: at.toISOString(),
      sources: result.content.sources,
      calls: calls.map((c) => `${c.status} ${c.url.slice(0, 120)}`),
      items: result.artifacts.map((a) => ({ source: a.provenance.source.name, title: a.title, page: a.provenance.source.url, credit: a.provenance.rights.credit })),
      imageFetchFromThisMachine: imageChecks,
    },
    null,
    2,
  ),
);
store.close();
