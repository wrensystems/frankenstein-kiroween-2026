// Record dated, credited responses for the play organs (trivia.ask, music.find).
// Usage: node tests/recorded/record-play.mjs [opentdb|musicbrainz]   (no argument records both)
// Open Trivia DB allows one request per 5 seconds and MusicBrainz one per second: this script waits.
// A recording keeps the upstream body unchanged except MusicBrainz, where each hit is trimmed to the fields the organ reads.
import { mkdirSync, writeFileSync } from 'node:fs';

const UA = 'Frankenstein/0.1 ( https://github.com/wrensystems/frankenstein-kiroween-2026 )';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url, headers = {}, tries = 4) {
  for (let i = 0; i < tries; i++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', ...headers } });
    if (res.status !== 503 || i === tries - 1) return { status: res.status, body: await res.json(), retrievedAt: new Date().toISOString() };
    await sleep(3000);
  }
}

function save(dir, name, meta) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/${name}.json`, JSON.stringify(meta, null, 2) + '\n');
  console.log(`${dir}/${name}.json`, meta.httpStatus);
}

const tdb = (qs) => `https://opentdb.com/api.php?${qs}`;
const TDB_RIGHTS = 'Open Trivia Database, CC BY-SA 4.0 (https://opentdb.com)';

const only = process.argv[2];
if (only !== 'musicbrainz') {
for (const [name, qs] of [
  ['art-medium', 'amount=3&category=25&difficulty=medium&type=multiple'],
  ['boolean-any', 'amount=2&type=boolean'],
  ['no-results', 'amount=50&category=13&difficulty=hard&type=boolean'],
]) {
  const r = await get(tdb(qs));
  save('tests/recorded/opentdb', name, { source: 'Open Trivia Database', request: tdb(qs), retrievedAt: r.retrievedAt, httpStatus: r.status, rights: TDB_RIGHTS, illustrative: 'none; body unchanged', response: r.body });
  await sleep(5500);
}
// Rate limit: a second request inside five seconds.
await get(tdb('amount=1'));
const limited = await get(tdb('amount=1'));
save('tests/recorded/opentdb', 'rate-limited', { source: 'Open Trivia Database', request: tdb('amount=1'), retrievedAt: limited.retrievedAt, httpStatus: limited.status, rights: TDB_RIGHTS, illustrative: 'none; body unchanged. Recorded by sending two requests less than five seconds apart.', response: limited.body });
}

const KEEP_ARTIST = ['id', 'name', 'sort-name', 'type', 'country', 'disambiguation', 'life-span', 'score'];
const trim = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));
const ac = (list) => (list ?? []).map((a) => ({ name: a.name, joinphrase: a.joinphrase, artist: trim(a.artist ?? {}, ['id', 'name', 'disambiguation']) }));
const releases = (list) => (list ?? []).slice(0, 4).map((r) => trim(r, ['id', 'title', 'date', 'country', 'status']));
const MB = {
  recording: { keys: [], map: (r) => ({ ...trim(r, ['id', 'score', 'title', 'length', 'first-release-date', 'disambiguation']), 'artist-credit': ac(r['artist-credit']), releases: releases(r.releases) }) },
  release: { keys: [], map: (r) => ({ ...trim(r, ['id', 'score', 'title', 'date', 'country', 'status', 'barcode', 'track-count']), 'artist-credit': ac(r['artist-credit']) }) },
  artist: { keys: KEEP_ARTIST, map: (r) => trim(r, KEEP_ARTIST) },
};
for (const [type, query] of (only === 'opentdb' ? [] : [
  ['recording', 'recording:"Gymnopédie no. 1" AND artist:"Satie"'],
  ['release', 'release:"Kind of Blue" AND artist:"Miles Davis"'],
  ['artist', 'artist:"Nina Simone"'],
])) {
  const url = `https://musicbrainz.org/ws/2/${type}?query=${encodeURIComponent(query)}&fmt=json&limit=3`;
  const r = await get(url);
  const list = r.body[`${type}s`] ?? [];
  save('tests/recorded/musicbrainz', type, {
    source: 'MusicBrainz web service 2',
    request: url,
    retrievedAt: r.retrievedAt,
    httpStatus: r.status,
    rights: 'MusicBrainz core data is CC0 (https://musicbrainz.org/doc/About/Data_License)',
    illustrative: `none; each hit trimmed to the fields the organ reads (${Object.keys(MB[type].map(list[0] ?? {})).join(',')}), values unchanged`,
    response: { created: r.body.created, count: r.body.count, offset: r.body.offset, [`${type}s`]: list.map(MB[type].map) },
  });
  await sleep(1500);
}
