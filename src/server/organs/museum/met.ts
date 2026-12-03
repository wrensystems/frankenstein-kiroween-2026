import { z } from 'zod';
import { OrganFailure, type OrganContext } from '../../../shared/contracts';
import type { CollectionHit, CollectionSource } from './types';

/**
 * The Metropolitan Museum of Art Collection API (Open Access, CC0 data).
 * /v1/search was retired 2026-10-01; /v1.1/search is paginated. Images come
 * from images.metmuseum.org, which allows embedding. Only isPublicDomain
 * objects with an image are kept.
 */
const BASE = 'https://collectionapi.metmuseum.org/public/collection';
/** Candidates fetched per search: many hits lack an open-access image. */
const CANDIDATES = 8;

const MetSearch = z.object({ total: z.number().int().nonnegative(), objectIDs: z.array(z.number().int()).nullable() });
const MetObject = z.object({
  objectID: z.number().int(),
  isPublicDomain: z.boolean(),
  primaryImage: z.string(),
  primaryImageSmall: z.string(),
  title: z.string(),
  artistDisplayName: z.string(),
  artistDisplayBio: z.string().optional(),
  culture: z.string().optional(),
  objectDate: z.string(),
  creditLine: z.string(),
  objectURL: z.string(),
  medium: z.string().optional(),
});
type MetObject = z.infer<typeof MetObject>;

export const metSearchUrl = (query: string) =>
  `${BASE}/v1.1/search?q=${encodeURIComponent(query)}&hasImages=true&limit=${CANDIDATES}`;
export const metObjectUrl = (id: number) => `${BASE}/v1/objects/${id}`;

export function mapMetObject(raw: unknown): CollectionHit | undefined {
  const o: MetObject = MetObject.parse(raw);
  if (!o.isPublicDomain || !o.primaryImageSmall) return undefined;
  const title = o.title.trim() || 'Untitled';
  const maker = o.artistDisplayName
    ? `${o.artistDisplayName}${o.artistDisplayBio ? ` (${o.artistDisplayBio})` : ''}`
    : o.culture || 'Unknown maker';
  const date = o.objectDate || 'undated';
  return {
    collection: 'met',
    id: String(o.objectID),
    title,
    maker,
    date,
    imageUrl: o.primaryImageSmall,
    alt: `${title}${o.medium ? `, ${o.medium}` : ''}, from The Metropolitan Museum of Art`,
    page: o.objectURL || `https://www.metmuseum.org/art/collection/search/${o.objectID}`,
    credit: `${title}, ${maker}, ${date}. The Metropolitan Museum of Art.${o.creditLine ? ` ${o.creditLine}.` : ''} Public domain (CC0, Open Access).`,
    embed: 'direct',
  };
}

export const met: CollectionSource = {
  key: 'met',
  name: 'The Metropolitan Museum of Art',
  async search(query, limit, ctx: OrganContext, signal) {
    const get = async (url: string) => {
      const res = await ctx.fetch(url, { headers: { accept: 'application/json' }, signal });
      if (res.status === 429) throw new OrganFailure({ state: 'quota', message: 'The Met API is rate limiting requests.' });
      if (!res.ok) throw new Error(`Met API answered HTTP ${res.status}`);
      return res.json();
    };
    const s = MetSearch.parse(await get(metSearchUrl(query)));
    const ids = (s.objectIDs ?? []).slice(0, CANDIDATES);
    const objects = await Promise.allSettled(ids.map((id) => get(metObjectUrl(id))));
    const hits: CollectionHit[] = [];
    for (const r of objects) {
      if (r.status !== 'fulfilled') continue;
      const hit = mapMetObject(r.value);
      if (hit) hits.push(hit);
      if (hits.length >= limit) break;
    }
    return { total: s.total, hits };
  },
};
