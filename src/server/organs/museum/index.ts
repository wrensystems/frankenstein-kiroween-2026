import { z } from 'zod';
import { OrganFailure, type Artifact, type Organ, type OrganContext, type OrganResult, type Provenance } from '../../../shared/contracts';

/**
 * museum.find: search the Art Institute of Chicago collection for public-domain
 * artworks with IIIF images. Falls back to a dated cache of earlier cleared
 * results when the live API is unreachable. API data is CC0; images flagged
 * is_public_domain are released under CC0 by the museum.
 */

const API = 'https://api.artic.edu/api/v1/artworks/search';
const FIELDS = 'id,title,artist_display,date_display,image_id,credit_line,is_public_domain,thumbnail';
const SOURCE = 'Art Institute of Chicago';
const CC0 = 'https://creativecommons.org/publicdomain/zero/1.0/';
const LIVE_TIMEOUT_MS = 7000;

const Args = z.object({
  query: z.string().trim().min(1).max(200).describe('What to look for in the collection'),
  limit: z.number().int().min(1).max(6).default(3),
});

const Item = z.object({
  id: z.number().int(),
  title: z.string(),
  maker: z.string(),
  date: z.string(),
  imageId: z.string(),
  creditLine: z.string(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  alt: z.string(),
});
type Item = z.infer<typeof Item>;

const Content = z.object({
  query: z.string(),
  total: z.number().int().nonnegative(),
  items: z.array(Item),
});
type Content = z.infer<typeof Content>;

/** Upstream response shape (validated at connector return). */
const AicResponse = z.object({
  pagination: z.object({ total: z.number().int().nonnegative() }),
  config: z.object({ iiif_url: z.url(), website_url: z.url() }),
  data: z.array(
    z.object({
      id: z.number().int(),
      title: z.string().nullable(),
      artist_display: z.string().nullable(),
      date_display: z.string().nullable(),
      image_id: z.string().nullable(),
      credit_line: z.string().nullable(),
      is_public_domain: z.boolean(),
      thumbnail: z
        .object({ width: z.number().nullable().optional(), height: z.number().nullable().optional(), alt_text: z.string().nullable().optional() })
        .nullable()
        .optional(),
    }),
  ),
});

interface Cached {
  content: Content;
  iiifUrl: string;
}

export function searchUrl(query: string, limit: number): string {
  const u = new URL(API);
  u.searchParams.set('q', query);
  u.searchParams.set('query[term][is_public_domain]', 'true');
  u.searchParams.set('limit', String(limit));
  u.searchParams.set('fields', FIELDS);
  return u.toString();
}

/** Map a raw AIC response to cleared items only (public domain with an image). */
export function mapResponse(query: string, raw: unknown): Cached {
  const r = AicResponse.parse(raw);
  const items: Item[] = r.data
    .filter((d) => d.is_public_domain && d.image_id)
    .map((d) => ({
      id: d.id,
      title: d.title?.trim() || 'Untitled',
      maker: (d.artist_display ?? 'Unknown maker').replace(/\s*\n\s*/g, ', '),
      date: d.date_display ?? 'undated',
      imageId: d.image_id!,
      creditLine: d.credit_line ?? '',
      width: d.thumbnail?.width ?? undefined,
      height: d.thumbnail?.height ?? undefined,
      alt: d.thumbnail?.alt_text ?? `${d.title ?? 'Artwork'} from the Art Institute of Chicago`,
    }));
  return { content: { query, total: r.pagination.total, items }, iiifUrl: r.config.iiif_url };
}

const cacheKey = (query: string, limit: number) => `${query.toLowerCase().replace(/\s+/g, ' ')}|${limit}`;

function credit(i: Item): string {
  const line = i.creditLine ? ` ${i.creditLine}.` : '';
  return `${i.title}, ${i.maker}, ${i.date}. The Art Institute of Chicago.${line} Public domain (CC0).`;
}

function toArtifact(i: Item, iiifUrl: string, base: Omit<Provenance, 'source' | 'rights'>): Artifact {
  const page = `https://www.artic.edu/artworks/${i.id}`;
  const iiifBase = `${iiifUrl}/${i.imageId}`;
  return {
    id: `aic-${i.id}`,
    kind: 'image',
    title: i.title,
    payload: {
      image: { url: `${iiifBase}/full/843,/0/default.jpg`, iiifBase, width: i.width, height: i.height, alt: i.alt },
      // www.artic.edu/iiif answers embedded requests with a Cloudflare challenge (checked 2026-12-03).
      embed: 'link_out',
      maker: i.maker,
      objectDate: i.date,
      link: page,
    },
    provenance: {
      ...base,
      source: { name: SOURCE, url: page, upstreamId: String(i.id) },
      rights: { status: 'public_domain', license: 'CC0-1.0', licenseUrl: CC0, credit: credit(i) },
    },
  };
}

function build(cached: Cached, base: Omit<Provenance, 'source' | 'rights'>, apiUrl: string): OrganResult<Content> {
  return {
    content: cached.content,
    artifacts: cached.content.items.map((i) => toArtifact(i, cached.iiifUrl, base)),
    provenance: {
      ...base,
      source: { name: `${SOURCE} API`, url: apiUrl },
      rights: { status: 'public_domain', license: 'CC0-1.0', licenseUrl: CC0, credit: 'Collection data: Art Institute of Chicago (CC0).' },
    },
  };
}

async function live(query: string, limit: number, ctx: OrganContext): Promise<Cached> {
  const res = await ctx.fetch(searchUrl(query, limit), {
    headers: { 'AIC-User-Agent': 'frankenstein-kiroween (https://github.com/wrensystems/frankenstein-kiroween-2026)', accept: 'application/json' },
    signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(LIVE_TIMEOUT_MS)]),
  });
  if (res.status === 429) {
    const retry = Number(res.headers.get('retry-after') ?? '0');
    throw new OrganFailure({ state: 'quota', message: 'The museum API is rate limiting requests.', retryAfterMs: retry > 0 ? retry * 1000 : undefined });
  }
  if (!res.ok) throw new Error(`AIC API answered HTTP ${res.status}`);
  return mapResponse(query, await res.json());
}

const museum: Organ<z.infer<typeof Args>, Content> = {
  name: 'museum.find',
  title: 'Art Institute of Chicago search',
  description: 'Find public-domain artworks with images in the Art Institute of Chicago collection.',
  effect: 'read',
  args: Args,
  result: Content,
  allowedTargets: ['https://api.artic.edu', 'https://www.artic.edu/iiif/2'],
  requiredGrants: [],
  dataClasses: ['public_query'],
  timeoutMs: 10_000,
  artifactKinds: ['image'],
  connection: () => ({ state: 'ready', service: 'https://api.artic.edu' }),

  async run({ query, limit }, ctx) {
    const key = cacheKey(query, limit);
    const cache = ctx.cache;
    const apiUrl = searchUrl(query, limit);
    let liveError: string;
    if (process.env.FRANKENSTEIN_OFFLINE === '1') {
      liveError = 'offline mode is on';
    } else {
      try {
        const got = await live(query, limit, ctx);
        if (got.content.items.length > 0) {
          cache.put(key, got, [query, ...got.content.items.flatMap((i) => [i.title, i.maker])].join(' '));
        }
        const at = ctx.now().toISOString();
        return build(got, { retrievedAt: at, asOf: at, sensitivity: 'public', dataOrigin: 'public', execution: 'live' }, apiUrl);
      } catch (err) {
        if (err instanceof OrganFailure && err.failure.state !== 'quota') throw err;
        liveError = err instanceof OrganFailure ? err.failure.message : (err as Error).message;
      }
    }

    // Dated cleared cache: exact query first, then the closest cached search.
    const exact = cache.get<Cached>(key);
    const hit = exact ?? cache.search<Cached>(query, 1)[0];
    if (!hit) {
      throw new OrganFailure({
        state: 'unavailable',
        message: `The museum could not be reached (${liveError}) and nothing related is cached.`,
        nextStep: 'Try again in a moment, or search for something seen earlier.',
      });
    }
    const day = hit.storedAt.slice(0, 10);
    const note = exact
      ? `Live search unavailable (${liveError}). Showing the cached result for this search from ${day}.`
      : `Live search unavailable (${liveError}). Showing the closest cached search "${hit.value.content.query}" from ${day}.`;
    return build(
      hit.value,
      { retrievedAt: ctx.now().toISOString(), asOf: hit.storedAt, sensitivity: 'public', dataOrigin: 'public', execution: 'cache', note },
      apiUrl,
    );
  },
};

export default museum;
