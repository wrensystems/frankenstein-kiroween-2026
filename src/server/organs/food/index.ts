import { z } from 'zod';
import { OrganFailure, type Artifact, type Organ, type OrganContext, type Provenance } from '../../../shared/contracts';

/**
 * food.lookup: one packaged-food product by barcode, or a short list by search, from Open Food
 * Facts (public, no key, User-Agent sent as their terms ask). Nutrients are reported per 100 g
 * (per 100 ml for drinks) and per serving, with units, exactly as the product reports them: a
 * value the product does not give stays absent, never 0 and never computed. When the live
 * service is unavailable, a dated cached copy of an earlier public answer is shown and labelled.
 * Data: Open Food Facts contributors, ODbL-1.0. A lookup says what a product is, not what anyone ate.
 */

const ORIGIN = 'https://world.openfoodfacts.org';
const USER_AGENT = 'Frankenstein/0.1 (https://github.com/wrensystems/frankenstein-kiroween-2026)';
const LIVE_TIMEOUT_MS = 8000;
const FIELDS = 'code,product_name,brands,quantity,serving_size,serving_quantity,nutrition_data_per,nutriments';
const ODBL = 'https://opendatacommons.org/licenses/odbl/1-0/';
const CREDIT = 'Open Food Facts contributors (ODbL-1.0; individual contents DbCL-1.0)';

const NUTRIENTS = [
  { key: 'energy-kcal', label: 'Energy', unit: 'kcal' },
  { key: 'energy-kj', label: 'Energy', unit: 'kJ' },
  { key: 'fat', label: 'Fat', unit: 'g' },
  { key: 'saturated-fat', label: 'Saturated fat', unit: 'g' },
  { key: 'carbohydrates', label: 'Carbohydrate', unit: 'g' },
  { key: 'sugars', label: 'Sugars', unit: 'g' },
  { key: 'fiber', label: 'Fibre', unit: 'g' },
  { key: 'proteins', label: 'Protein', unit: 'g' },
  { key: 'salt', label: 'Salt', unit: 'g' },
  { key: 'sodium', label: 'Sodium', unit: 'g' },
] as const;

const Args = z
  .object({
    barcode: z.string().trim().regex(/^\d{8,14}$/, 'A barcode is 8 to 14 digits').optional().describe('EAN/UPC barcode digits'),
    query: z.string().trim().min(1).max(120).optional().describe('Product words to search for'),
    limit: z.number().int().min(1).max(5).default(3).describe('Most products to return for a search'),
  })
  .refine((a) => (a.barcode === undefined) !== (a.query === undefined), 'Give either a barcode or a search, not both and not neither.');

const Nutrient = z.object({
  key: z.string(),
  label: z.string(),
  unit: z.string(),
  /** "<", ">" or "~" when the product gives the value as less than, more than or about. Applies to both values. */
  modifier: z.enum(['<', '>', '~']).optional(),
  per100: z.number().optional(),
  perServing: z.number().optional(),
});

const Product = z.object({
  code: z.string(),
  name: z.string(),
  brand: z.string().optional(),
  quantity: z.string().optional(),
  servingSize: z.string().optional(),
  /** What "per 100" means for this product. */
  basis: z.enum(['100 g', '100 ml', '100 g or 100 ml']),
  nutrients: z.array(Nutrient),
  url: z.url(),
});
type Product = z.infer<typeof Product>;

const Content = z.object({
  mode: z.enum(['barcode', 'search']),
  query: z.string(),
  /** Matches Open Food Facts reports for a search; absent for a barcode. */
  total: z.number().int().nonnegative().optional(),
  execution: z.enum(['live', 'cache']),
  /** When the answer was fetched (live) or stored (cache). */
  asOf: z.string(),
  note: z.string().optional(),
  products: z.array(Product),
});
type Content = z.infer<typeof Content>;

const Upstream = z.object({
  code: z.union([z.string(), z.number()]).optional(),
  product_name: z.string().optional(),
  brands: z.string().optional(),
  quantity: z.string().optional(),
  serving_size: z.string().optional(),
  nutrition_data_per: z.string().optional(),
  nutriments: z.record(z.string(), z.unknown()).optional(),
});
const BarcodeBody = z.object({ status: z.number().optional(), product: Upstream.optional() });
// Open Food Facts sends `count` as a number for some searches and a string ("1096") for others.
const Count = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]);
const SearchBody = z.object({ count: Count.optional(), products: z.array(Upstream).default([]) });

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const text = (s: string | undefined) => (s?.trim() ? s.trim() : undefined);

function toProduct(p: z.infer<typeof Upstream>): Product | undefined {
  const code = p.code === undefined ? '' : String(p.code);
  const name = text(p.product_name);
  if (!/^\d{4,}$/.test(code) || !name) return undefined; // a record with no barcode or no name says nothing a person can check
  const n = p.nutriments ?? {};
  const nutrients = NUTRIENTS.flatMap((d) => {
    const per100 = num(n[`${d.key}_100g`]);
    const perServing = num(n[`${d.key}_serving`]);
    if (per100 === undefined && perServing === undefined) return [];
    // The unit is fixed per nutrient, not read from `<key>_unit`: Open Food Facts documents the _100g and
    // _serving values as grams (kJ for energy, kcal for energy-kcal); `_unit` is only what a contributor typed.
    const m = n[`${d.key}_modifier`];
    const modifier = m === '<' || m === '>' || m === '~' ? m : undefined;
    return [{ key: d.key, label: d.label, unit: d.unit, modifier, per100, perServing }];
  });
  // `nutrition_data_per: "100ml"` is explicit. "100g" is also sent for drinks (an oat drink in the recordings), so a
  // litre quantity or a millilitre serving decides next; with none of those the product's own "100g" stands.
  const liquid = /\b\d+([.,]\d+)?\s*(ml|cl|dl|l)\b/i.test(`${p.quantity ?? ''} ${p.serving_size ?? ''}`);
  const basis = p.nutrition_data_per === '100ml' ? '100 ml' : liquid ? '100 ml' : p.nutrition_data_per === '100g' ? '100 g' : '100 g or 100 ml';
  return Product.parse({
    code,
    name,
    brand: text(p.brands),
    quantity: text(p.quantity),
    servingSize: text(p.serving_size),
    basis,
    nutrients,
    url: `${ORIGIN}/product/${code}`,
  });
}

interface Cached {
  mode: 'barcode' | 'search';
  query: string;
  total?: number;
  products: Product[];
}

async function getJson(url: string, ctx: OrganContext): Promise<unknown> {
  let res: Response;
  try {
    res = await ctx.fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(LIVE_TIMEOUT_MS)]),
    });
  } catch (err) {
    throw new OrganFailure({ state: 'unavailable', message: `Open Food Facts could not be reached (${(err as Error).message}).`, nextStep: 'Try again in a moment.' });
  }
  if (res.status === 429) {
    const secs = Number(res.headers.get('retry-after'));
    throw new OrganFailure({ state: 'quota', message: 'Open Food Facts is asking for fewer requests.', nextStep: 'Wait a minute and ask again.', retryAfterMs: Number.isFinite(secs) && secs > 0 ? secs * 1000 : 60_000 });
  }
  // An unknown barcode answers 404 with a JSON body; read that before judging the status.
  const body: unknown = await res.json().catch(() => undefined);
  if (res.status === 404) return body ?? { status: 0 };
  if (!res.ok) throw new OrganFailure({ state: 'unavailable', message: `Open Food Facts answered ${res.status}.`, nextStep: 'Try again in a moment.' });
  if (body === undefined) throw new OrganFailure({ state: 'invalid_result', message: 'Open Food Facts did not return JSON.' });
  return body;
}

async function live(args: z.infer<typeof Args>, ctx: OrganContext): Promise<Cached> {
  if (args.barcode !== undefined) {
    const body = BarcodeBody.safeParse(await getJson(`${ORIGIN}/api/v2/product/${args.barcode}.json?fields=${FIELDS}`, ctx));
    if (!body.success) throw new OrganFailure({ state: 'invalid_result', message: 'Open Food Facts returned an answer in a shape this app does not know.' });
    const product = body.data.status === 0 || !body.data.product ? undefined : toProduct(body.data.product);
    if (!product) {
      throw new OrganFailure({ state: 'not_found', message: `Open Food Facts has no product for barcode ${args.barcode}.`, nextStep: 'Check the digits, or search by name.' });
    }
    return { mode: 'barcode', query: args.barcode, products: [product] };
  }
  const query = args.query!;
  const url = `${ORIGIN}/cgi/search.pl?search_terms=${encodeURIComponent(query)}&search_simple=1&action=process&json=1&page_size=${args.limit}&fields=${FIELDS}`;
  const body = SearchBody.safeParse(await getJson(url, ctx));
  if (!body.success) throw new OrganFailure({ state: 'invalid_result', message: 'Open Food Facts returned an answer in a shape this app does not know.' });
  const products = body.data.products.flatMap((p) => toProduct(p) ?? []).slice(0, args.limit);
  return { mode: 'search', query, total: body.data.count ?? products.length, products };
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const cacheKey = (a: z.infer<typeof Args>) => (a.barcode !== undefined ? `barcode|${a.barcode}` : `search|${norm(a.query!)}|${a.limit}`);

function provenance(p: { url?: string; upstreamId?: string; at: string; asOf: string; execution: 'live' | 'cache'; note?: string }): Provenance {
  return {
    source: { name: 'Open Food Facts', url: p.url ?? 'https://world.openfoodfacts.org', upstreamId: p.upstreamId },
    retrievedAt: p.at,
    asOf: p.asOf,
    rights: { status: 'licensed', license: 'ODbL-1.0', licenseUrl: ODBL, credit: CREDIT },
    sensitivity: 'public',
    dataOrigin: 'public',
    execution: p.execution,
    note: p.note,
  };
}

/**
 * The `nutrition` payload (src/shared/contracts.ts) has no field for a trace mark or for what "per 100" means.
 * Until it has, both ride in text the renderer reads back: `amount` is the reference amount (100 g, 100 ml, or
 * "100 g or ml" when the product does not say), and a trace mark is a leading "<", ">" or "~" and a space in
 * the nutrient name ("< Salt"). Per-serving values stay in the organ's content, not in the artifact.
 */
const toPayload = (p: Product) => ({
  food: { name: p.name, brand: p.brand, barcode: p.code, sourceId: p.code },
  amount: { quantity: 100, unit: p.basis === '100 g' ? 'g' : p.basis === '100 ml' ? 'ml' : 'g or ml' },
  nutrients: p.nutrients.flatMap((n) => (n.per100 === undefined ? [] : [{ name: `${n.modifier ? `${n.modifier} ` : ''}${n.label}`, quantity: n.per100, unit: n.unit }])),
  confirmedByPerson: false, // a lookup says what a product is, never that anyone ate it
});

const food: Organ<z.infer<typeof Args>, Content> = {
  name: 'food.lookup',
  title: 'Food lookup',
  description: 'Look up a packaged food by barcode or name in Open Food Facts: nutrients per 100 g and per serving, with units. Says what the product is, not that anyone ate it.',
  effect: 'read',
  args: Args,
  result: Content,
  allowedTargets: [ORIGIN],
  requiredGrants: [],
  dataClasses: ['public_query'],
  timeoutMs: 12_000,
  artifactKinds: ['nutrition'],
  connection: () => ({ state: 'ready', service: ORIGIN }),

  async run(args, ctx) {
    const key = cacheKey(args);
    const at = ctx.now().toISOString();
    let got: Cached;
    let execution: 'live' | 'cache' = 'live';
    let asOf = at;
    let note: string | undefined;
    try {
      if (process.env.FRANKENSTEIN_OFFLINE === '1') throw new OrganFailure({ state: 'unavailable', message: 'offline mode is on' });
      got = await live(args, ctx);
      if (got.products.length > 0) {
        ctx.publicCache.put(key, got, [got.query, ...got.products.flatMap((p) => [p.name, p.brand ?? ''])].join(' '), provenance({ at, asOf: at, execution: 'live' }));
      }
    } catch (err) {
      // Only "the service did not answer" falls back to the dated copy. A refusal to find or a malformed answer is reported as it is.
      const failure = err instanceof OrganFailure ? err.failure : undefined;
      if (!failure || !['unavailable', 'timeout', 'quota'].includes(failure.state)) throw err;
      const hit = ctx.publicCache.get<Cached>(key);
      if (!hit) throw new OrganFailure({ ...failure, message: `${failure.message} Nothing like this is saved from an earlier look.` });
      got = hit.value;
      execution = 'cache';
      asOf = hit.storedAt;
      note = `Open Food Facts live lookup unavailable (${failure.message.replace(/\.$/, '')}). Showing the copy saved on ${hit.storedAt.slice(0, 10)}.`;
    }
    const artifacts: Artifact[] = got.products.map((p) => ({
      id: `off-${p.code}`,
      kind: 'nutrition',
      title: p.name,
      payload: toPayload(p),
      provenance: provenance({ url: p.url, upstreamId: p.code, at, asOf, execution, note }),
    }));
    return {
      content: { mode: got.mode, query: got.query, total: got.total, execution, asOf, note, products: got.products },
      artifacts,
      provenance: provenance({ at, asOf, execution, note, url: got.mode === 'barcode' ? got.products[0]?.url : undefined, upstreamId: got.mode === 'barcode' ? got.query : undefined }),
    };
  },
};

export default food;
