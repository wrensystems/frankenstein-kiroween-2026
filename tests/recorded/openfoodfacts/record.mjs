// Records dated Open Food Facts responses for offline tests. Run by hand: node tests/recorded/openfoodfacts/record.mjs
// Each file keeps the request, time, HTTP status, rights and the upstream body. To keep files small,
// `nutriments` is cut to the keys food.lookup reads; every other field is untouched.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const UA = 'Frankenstein/0.1 (https://github.com/wrensystems/frankenstein-kiroween-2026)';
const FIELDS = 'code,product_name,brands,quantity,serving_size,serving_quantity,nutrition_data_per,nutriments';
const KEEP = /^(energy-kcal|energy-kj|fat|saturated-fat|carbohydrates|sugars|fiber|proteins|salt|sodium)(_100g|_serving|_unit|_modifier)$/;
const RIGHTS = {
  source: 'Open Food Facts',
  license: 'ODbL-1.0 (database); individual contents DbCL-1.0',
  licenseUrl: 'https://opendatacommons.org/licenses/odbl/1-0/',
  credit: 'Open Food Facts contributors',
};

async function record(name, request) {
  const res = await fetch(request, { headers: { 'User-Agent': UA } });
  const body = await res.json();
  for (const p of body.products ?? (body.product ? [body.product] : [])) {
    if (p.nutriments) p.nutriments = Object.fromEntries(Object.entries(p.nutriments).filter(([k]) => KEEP.test(k)));
  }
  const doc = { request, retrievedAt: new Date().toISOString(), status: res.status, rights: RIGHTS, illustrative: ['nutriments filtered to the keys food.lookup reads'], response: body };
  writeFileSync(join(dir, name), JSON.stringify(doc, null, 2) + '\n');
  console.log(name, res.status);
}

await record('product-3017624010701.json', `https://world.openfoodfacts.org/api/v2/product/3017624010701.json?fields=${FIELDS}`);
await record('product-3057640385148.json', `https://world.openfoodfacts.org/api/v2/product/3057640385148.json?fields=${FIELDS}`);
await record('product-0000000000000.json', `https://world.openfoodfacts.org/api/v2/product/0000000000000.json?fields=${FIELDS}`);
await record('search-oat-drink.json', `https://world.openfoodfacts.org/cgi/search.pl?search_terms=oat+drink&search_simple=1&action=process&json=1&page_size=2&fields=${FIELDS}`);
