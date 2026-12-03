import { z } from 'zod';
import { OrganFailure, type OrganContext } from '../../../shared/contracts';
import type { CollectionHit, CollectionSource } from './types';

/**
 * Art Institute of Chicago. API data is CC0. Images flagged is_public_domain
 * are CC0, but www.artic.edu/iiif answers embedded requests with a Cloudflare
 * challenge (checked 2026-12-03), so its hits are marked link_out.
 */
const API = 'https://api.artic.edu/api/v1/artworks/search';
const FIELDS = 'id,title,artist_display,date_display,image_id,credit_line,is_public_domain,thumbnail';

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

export function aicSearchUrl(query: string, limit: number): string {
  const u = new URL(API);
  u.searchParams.set('q', query);
  u.searchParams.set('query[term][is_public_domain]', 'true');
  u.searchParams.set('limit', String(limit));
  u.searchParams.set('fields', FIELDS);
  return u.toString();
}

/** Map a raw AIC response to cleared hits only (public domain with an image). */
export function mapAic(raw: unknown): { total: number; hits: CollectionHit[] } {
  const r = AicResponse.parse(raw);
  const hits = r.data
    .filter((d) => d.is_public_domain && d.image_id)
    .map((d): CollectionHit => {
      const title = d.title?.trim() || 'Untitled';
      const maker = (d.artist_display ?? 'Unknown maker').replace(/\s*\n\s*/g, ', ');
      const date = d.date_display ?? 'undated';
      const iiifBase = `${r.config.iiif_url}/${d.image_id}`;
      return {
        collection: 'aic',
        id: String(d.id),
        title,
        maker,
        date,
        imageUrl: `${iiifBase}/full/843,/0/default.jpg`,
        iiifBase,
        width: d.thumbnail?.width ?? undefined,
        height: d.thumbnail?.height ?? undefined,
        alt: d.thumbnail?.alt_text ?? `${title} from the Art Institute of Chicago`,
        page: `https://www.artic.edu/artworks/${d.id}`,
        credit: `${title}, ${maker}, ${date}. The Art Institute of Chicago.${d.credit_line ? ` ${d.credit_line}.` : ''} Public domain (CC0).`,
        embed: 'link_out',
      };
    });
  return { total: r.pagination.total, hits };
}

export const aic: CollectionSource = {
  key: 'aic',
  name: 'Art Institute of Chicago',
  async search(query, limit, ctx: OrganContext, signal) {
    const res = await ctx.fetch(aicSearchUrl(query, limit), {
      headers: { 'AIC-User-Agent': 'frankenstein-kiroween (https://github.com/wrensystems/frankenstein-kiroween-2026)', accept: 'application/json' },
      signal,
    });
    if (res.status === 429) {
      const retry = Number(res.headers.get('retry-after') ?? '0');
      throw new OrganFailure({ state: 'quota', message: 'The AIC API is rate limiting requests.', retryAfterMs: retry > 0 ? retry * 1000 : undefined });
    }
    if (!res.ok) throw new Error(`AIC API answered HTTP ${res.status}`);
    return mapAic(await res.json());
  },
};
