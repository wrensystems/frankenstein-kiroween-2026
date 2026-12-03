// Record dated Open-Meteo, Open Library and iNaturalist responses for the offline world-organ tests.
// Usage: node scripts/record-world.mjs [name-filter]   (a filter records only matching jobs, e.g. "delhi")
// The request URLs must match what the organs build (sky_viewing, books, nature).
// Responses are stored unchanged; nothing is illustrative except where noted.
import { mkdirSync, writeFileSync } from 'node:fs';

const UA = 'Frankenstein/0.1 (non-commercial prototype; https://github.com/wrensystems/frankenstein-kiroween-2026)';
const FIELDS = 'key,title,author_name,first_publish_year,edition_count,editions,editions.key,editions.title,editions.publisher,editions.publish_year';
const meteo = (lat, lon, zone, date, next) =>
  `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=cloud_cover,visibility&timeformat=unixtime&timezone=${encodeURIComponent(zone)}&start_date=${date}&end_date=${next}`;

const METEO = {
  source: 'Open-Meteo forecast API (free, non-commercial)',
  rights: 'Weather data by Open-Meteo.com, CC BY 4.0; free API for non-commercial use (open-meteo.com/en/terms)',
};
const OL = { source: 'Open Library (Internet Archive)', rights: 'Reuse terms for records are not stated by the API; tests use facts only' };
const INAT = { source: 'iNaturalist API v1', rights: 'Photo licences are per photo (license_code); taxon fields are facts' };

const jobs = [
  ['open-meteo', 'phoenix-2026-12-04', METEO, meteo('33.4', '-112.1', 'America/Phoenix', '2026-12-04', '2026-12-05')],
  ['open-meteo', 'phoenix-2026-12-05', METEO, meteo('33.4', '-112.1', 'America/Phoenix', '2026-12-05', '2026-12-06')],
  ['open-meteo', 'calgary-2026-12-03', METEO, meteo('51.0', '-114.1', 'America/Edmonton', '2026-12-03', '2026-12-04')],
  // A +05:30 zone: Open-Meteo stamps fall on :30 UTC marks, not UTC hours.
  ['open-meteo', 'delhi-2026-12-04', METEO, meteo('28.6', '77.2', 'Asia/Kolkata', '2026-12-04', '2026-12-05')],
  ['openlibrary', 'search-frankenstein', OL, `https://openlibrary.org/search.json?q=frankenstein&limit=3&fields=${FIELDS}`],
  ['openlibrary', 'work-OL450063W-head', OL, 'https://openlibrary.org/search.json?q=key%3A%2Fworks%2FOL450063W&limit=1&fields=key,title,author_name,first_publish_year,edition_count'],
  ['openlibrary', 'work-OL450063W-editions', OL, 'https://openlibrary.org/works/OL450063W/editions.json?limit=4'],
  ['inaturalist', 'taxa-barn-owl', INAT, 'https://api.inaturalist.org/v1/taxa?q=barn%20owl&per_page=2&is_active=true&locale=en'],
  ['inaturalist', 'taxa-monarch', INAT, 'https://api.inaturalist.org/v1/taxa?q=monarch&per_page=3&is_active=true&locale=en'],
];

const only = process.argv[2];
for (const [dir, name, meta, request] of jobs) {
  if (only && !name.includes(only)) continue;
  const res = await fetch(request, { headers: { accept: 'application/json', 'user-agent': UA } });
  const response = await res.json();
  mkdirSync(`tests/recorded/${dir}`, { recursive: true });
  writeFileSync(
    `tests/recorded/${dir}/${name}.json`,
    JSON.stringify({ source: meta.source, request, retrievedAt: new Date().toISOString(), httpStatus: res.status, rights: meta.rights, illustrative: 'none; response stored unchanged', response }, null, 2) + '\n',
  );
  console.log(dir, name, res.status);
}
