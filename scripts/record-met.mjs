// Record a dated Met Collection API response (search + object records) for offline tests.
// Usage: node scripts/record-met.mjs <query> <outfile>
import { writeFileSync } from 'node:fs';

const [query = 'owl', out = 'tests/fixtures/met-search-owl.json'] = process.argv.slice(2);
const KEEP = ['objectID', 'isPublicDomain', 'primaryImage', 'primaryImageSmall', 'title', 'artistDisplayName', 'artistDisplayBio', 'culture', 'objectDate', 'creditLine', 'objectURL', 'department', 'medium'];
const base = 'https://collectionapi.metmuseum.org/public/collection';
const searchUrl = `${base}/v1.1/search?q=${encodeURIComponent(query)}&hasImages=true&limit=12`;
const retrievedAt = new Date().toISOString();
const res = await fetch(searchUrl);
const search = await res.json();
const objects = {};
for (const id of search.objectIDs.slice(0, 12)) {
  const o = await (await fetch(`${base}/v1/objects/${id}`)).json();
  objects[id] = Object.fromEntries(KEEP.map((k) => [k, o[k]]));
}
writeFileSync(
  out,
  JSON.stringify(
    {
      source: 'The Metropolitan Museum of Art Collection API',
      request: searchUrl,
      objectRequest: `${base}/v1/objects/{objectID}`,
      retrievedAt,
      httpStatus: res.status,
      rights: 'Open Access data CC0 1.0 (metmuseum.github.io); images used only where isPublicDomain=true',
      illustrative: `none; object records trimmed to fields ${KEEP.join(',')}, values unchanged`,
      search,
      objects,
    },
    null,
    2,
  ) + '\n',
);
console.log(out, search.total, Object.values(objects).filter((o) => o.isPublicDomain && o.primaryImageSmall).length, 'public-domain with image');
