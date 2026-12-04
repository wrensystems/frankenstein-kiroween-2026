import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { HostContext, Outcome } from '../src/shared/contracts';
import { execute } from '../src/server/executor';
import { discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';

// Offline: answers come from tests/recorded/openfoodfacts (dated, credited, written by record.mjs there).
const rec = (name: string) => JSON.parse(readFileSync(new URL(`./recorded/openfoodfacts/${name}`, import.meta.url), 'utf8'));
const NUTELLA = rec('product-3017624010701.json');
const OATS = rec('search-oat-drink.json');
const NONE = rec('product-0000000000000.json');
const VOLVIC = rec('product-3057640385148.json');

const NOW = new Date('2026-12-03T12:00:00.000Z');
const registry = discoverOrgans();
const host: HostContext = { habitatId: 'hab_test', actor: { kind: 'person', id: 'ses_test' }, deadline: new Date(NOW.getTime() + 60_000).toISOString(), budget: {} };

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const seen: { url: string; ua: string | null }[] = [];

/** Serves the recordings; any other request to Open Food Facts is a 404 with the documented empty body. Any other host throws. */
const recordedFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  seen.push({ url: url.href, ua: new Headers(init?.headers).get('user-agent') });
  if (url.host !== 'world.openfoodfacts.org') throw new TypeError(`no recording for ${url.host}`);
  for (const r of [NUTELLA, OATS, VOLVIC, NONE]) {
    const rq = new URL(r.request);
    if (rq.pathname === url.pathname && rq.searchParams.get('search_terms') === url.searchParams.get('search_terms')) return json(r.response, r.status);
  }
  return json({ status: 0, status_verbose: 'product not found' }, 404);
}) as typeof fetch;
const downFetch = (async () => {
  throw new TypeError('fetch failed');
}) as unknown as typeof fetch;

let store = openStore(':memory:');
afterEach(() => {
  delete process.env.FRANKENSTEIN_OFFLINE;
  seen.length = 0;
});
const lookup = (args: unknown, f: typeof fetch = recordedFetch, now = NOW) => execute({ registry, store, now: () => now, fetch: f }, { capability: 'food.lookup', args }, host);
const good = (o: Outcome) => {
  if (!o.ok) throw new Error(`${o.failure.state}: ${o.failure.message}`);
  return o.result;
};
const bad = (o: Outcome) => {
  if (o.ok) throw new Error('expected a failure');
  return o.failure;
};

describe('food.lookup', () => {
  it('reads a product by barcode with units, credit and the licence', async () => {
    store = openStore(':memory:');
    const r = good(await lookup({ barcode: '3017624010701' }));
    const c = r.content as any;
    expect(c.mode).toBe('barcode');
    expect(c.products[0]).toMatchObject({ code: '3017624010701', name: 'Nutella', brand: 'Ferrero', quantity: '400.0 g', basis: '100 g' });
    const kcal = c.products[0].nutrients.find((n: any) => n.key === 'energy-kcal');
    expect(kcal).toMatchObject({ per100: 539, unit: 'kcal' });
    expect(c.products[0].nutrients.find((n: any) => n.key === 'energy-kj')).toMatchObject({ per100: 2228, unit: 'kJ' });
    expect(r.provenance).toMatchObject({ execution: 'live', dataOrigin: 'public', rights: { license: 'ODbL-1.0', credit: expect.stringContaining('Open Food Facts contributors') } });
    expect(r.artifacts).toHaveLength(1);
    expect(r.artifacts[0]!.provenance.source.url).toBe('https://world.openfoodfacts.org/product/3017624010701');
  });

  it('sends a User-Agent that names the app', async () => {
    store = openStore(':memory:');
    good(await lookup({ barcode: '3017624010701' }));
    expect(seen[0]!.ua).toMatch(/^Frankenstein\/0\.1 \(https:\/\/github\.com\//);
  });

  it('leaves a missing value unknown instead of writing 0 or computing it', async () => {
    store = openStore(':memory:');
    const r = good(await lookup({ barcode: '3017624010701' }));
    const p = (r.content as any).products[0];
    expect(p.nutrients.find((n: any) => n.key === 'fiber')).toBeUndefined(); // the product reports no fibre
    expect(p.nutrients.every((n: any) => n.perServing === undefined)).toBe(true); // no per-serving values were reported
    expect(r.artifacts[0]).toMatchObject({ kind: 'nutrition', payload: { amount: { quantity: 100, unit: 'g' }, confirmedByPerson: false } });
  });

  it('shows "less than" when the product gives a trace value, and reads the 100 ml basis from the product', async () => {
    store = openStore(':memory:');
    const r = good(await lookup({ barcode: '3057640385148' }));
    const p = (r.content as any).products[0];
    expect(p.basis).toBe('100 ml'); // nutrition_data_per: "100ml"
    expect(p.nutrients.find((n: any) => n.key === 'salt')).toMatchObject({ modifier: '<', per100: 0.01, perServing: 0.025, unit: 'g' });
    // the artifact is a `nutrition` payload: reference amount 100 ml, a leading "<" in the name for the trace mark
    const payload = (r.artifacts[0] as any).payload;
    expect(r.artifacts[0]!.kind).toBe('nutrition');
    expect(payload.amount).toEqual({ quantity: 100, unit: 'ml' });
    expect(payload.confirmedByPerson).toBe(false);
    expect(payload.nutrients).toContainEqual({ name: '< Salt', quantity: 0.01, unit: 'g' });
    expect(payload.nutrients).toContainEqual({ name: '< Sodium', quantity: 0.004, unit: 'g' }); // not rounded to 0
    expect(r.artifacts[0]!.provenance.rights).toMatchObject({ license: 'ODbL-1.0', credit: expect.stringContaining('Open Food Facts contributors') });
  });

  it('ignores the contributor-typed _unit: _100g and _serving are grams, whatever _unit says', async () => {
    store = openStore(':memory:');
    const odd = (async () => json({ status: 1, product: { code: '4000000000017', product_name: 'Odd', nutrition_data_per: '100g', nutriments: { sodium_100g: 0.004, sodium_unit: 'mg', 'energy-kcal_100g': 50, 'energy-kcal_unit': 'kJ' } } })) as unknown as typeof fetch;
    const p = (good(await lookup({ barcode: '4000000000017' }, odd)).content as any).products[0];
    expect(p.nutrients.find((n: any) => n.key === 'sodium')).toMatchObject({ per100: 0.004, unit: 'g' }); // synthetic body
    expect(p.nutrients.find((n: any) => n.key === 'energy-kcal')).toMatchObject({ per100: 50, unit: 'kcal' });
  });

  it('accepts a search count sent as a string, as Open Food Facts does for some queries', async () => {
    store = openStore(':memory:');
    const asString = (async () => json({ ...OATS.response, count: String(OATS.response.count ?? 1096) })) as unknown as typeof fetch;
    const c = good(await lookup({ query: 'nutella' }, asString)).content as any;
    expect(c.mode).toBe('search');
    expect(c.total).toBe(Number(OATS.response.count ?? 1096));
  });

  it('does not guess a basis it was not given', async () => {
    store = openStore(':memory:');
    const bare = (async () => json({ status: 1, product: { code: '4000000000024', product_name: 'Bare', nutriments: { fat_100g: 1 } } })) as unknown as typeof fetch;
    expect(((good(await lookup({ barcode: '4000000000024' }, bare)).content as any).products[0]).basis).toBe('100 g or 100 ml'); // synthetic body
  });

  it('searches by name: a different query gives different products, drinks per 100 ml with serving values', async () => {
    store = openStore(':memory:');
    const c = good(await lookup({ query: 'oat drink', limit: 2 })).content as any;
    expect(c.mode).toBe('search');
    expect(c.total).toBe(OATS.response.count);
    expect(c.products).toHaveLength(2);
    expect(c.products[0]).toMatchObject({ basis: '100 ml', servingSize: '1 portion (100 ml)' });
    const protein = c.products[0].nutrients.find((n: any) => n.key === 'proteins');
    expect(protein).toMatchObject({ per100: 0.8, perServing: 0.8, unit: 'g' });
    const other = good(await lookup({ query: 'zzz no such thing' })).content as any;
    expect(other.products).toEqual([]);
  });

  it('says plainly when a barcode is unknown, for both answers Open Food Facts gives', async () => {
    store = openStore(':memory:');
    expect(bad(await lookup({ barcode: '0000000000000' })).state).toBe('not_found'); // recorded: HTTP 200, status 0
    const f = bad(await lookup({ barcode: '9999999999999' })); // synthetic: HTTP 404 with the documented body
    expect(f.state).toBe('not_found');
    expect(f.nextStep).toMatch(/search by name/);
  });

  it('refuses a malformed barcode, and giving both or neither', async () => {
    store = openStore(':memory:');
    expect(bad(await lookup({ barcode: '12ab' })).state).toBe('invalid_arguments');
    expect(bad(await lookup({ barcode: '3017624010701', query: 'x' })).state).toBe('invalid_arguments');
    expect(bad(await lookup({})).state).toBe('invalid_arguments');
    expect(seen).toHaveLength(0);
  });

  it('falls back to a dated copy when the service is down, and labels it', async () => {
    // The store's clock dates the cached copy; pin it so the test does not depend on today's date.
    store = openStore(':memory:', () => NOW);
    good(await lookup({ barcode: '3017624010701' }));
    const later = new Date('2026-12-05T09:00:00.000Z');
    const r = good(await lookup({ barcode: '3017624010701' }, downFetch, later));
    expect(r.provenance.execution).toBe('cache');
    expect(r.provenance.note).toContain('2026-12-03');
    expect((r.content as any).execution).toBe('cache');
    expect(r.artifacts[0]!.provenance.execution).toBe('cache');
    // nothing cached for another barcode: the failure names the reason
    expect(bad(await lookup({ barcode: '4000000000000' }, downFetch)).state).toBe('unavailable');
  });

  it('does not route around a rate limit: it reports quota with the wait', async () => {
    store = openStore(':memory:');
    const limited = (async () => json({}, 429, { 'retry-after': '30' })) as unknown as typeof fetch;
    const f = bad(await lookup({ query: 'milk' }, limited));
    expect(f).toMatchObject({ state: 'quota', retryAfterMs: 30_000 });
  });

  it('offline mode never calls the service', async () => {
    store = openStore(':memory:');
    process.env.FRANKENSTEIN_OFFLINE = '1';
    expect(bad(await lookup({ barcode: '3017624010701' })).state).toBe('unavailable');
    expect(seen).toHaveLength(0);
  });
});
