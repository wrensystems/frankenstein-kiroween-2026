/**
 * Live smoke for museum.find against the real Art Institute of Chicago API.
 * Not part of `pnpm test` (CI stays offline). Prints one JSON record:
 * source, request, time, HTTP status, rights, what came back, and whether the
 * first IIIF image is fetchable from this machine.
 * Usage: pnpm smoke:aic [query]
 */
import museum, { searchUrl } from '../src/server/organs/museum/index';
import { openStore } from '../src/server/store';

const query = process.argv[2] ?? 'lantern';
const at = new Date();
const store = openStore(':memory:');
let httpStatus: number | undefined;
const recordingFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  httpStatus = res.status;
  return res;
};

const result = await museum.run(
  { query, limit: 3 },
  {
    host: { habitatId: 'smoke', actor: { kind: 'job', id: 'smoke' }, deadline: new Date(at.getTime() + 15_000).toISOString(), budget: {} },
    signal: AbortSignal.timeout(15_000),
    now: () => new Date(),
    fetch: recordingFetch,
    cache: store.organCache('museum.find'),
  },
);

const first = result.artifacts[0];
let imageStatus: string | undefined;
if (first?.kind === 'image') {
  const img = await fetch(first.payload.image.url, { method: 'GET' });
  imageStatus = `${img.status} ${img.headers.get('content-type') ?? ''}${img.headers.get('cf-mitigated') ? ` cf-mitigated=${img.headers.get('cf-mitigated')}` : ''}`;
}

console.log(
  JSON.stringify(
    {
      source: result.provenance.source.name,
      request: searchUrl(query, 3),
      at: at.toISOString(),
      httpStatus,
      execution: result.provenance.execution,
      rights: result.provenance.rights,
      items: result.artifacts.map((a) => ({ title: a.title, page: a.provenance.source.url, credit: a.provenance.rights.credit })),
      firstImage: first?.kind === 'image' ? { url: first.payload.image.url, serverFetch: imageStatus } : undefined,
    },
    null,
    2,
  ),
);
store.close();
