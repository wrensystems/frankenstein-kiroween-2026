import { z } from 'zod';
import type { OrganContext } from '../../../shared/contracts';

export const CollectionKey = z.enum(['met', 'aic']);
export type CollectionKey = z.infer<typeof CollectionKey>;

/** One rights-cleared collection object, normalized across museums. */
export const CollectionHit = z.object({
  collection: CollectionKey,
  id: z.string(),
  title: z.string(),
  maker: z.string(),
  date: z.string(),
  imageUrl: z.url(),
  iiifBase: z.url().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  alt: z.string(),
  page: z.url(),
  credit: z.string(),
  embed: z.enum(['direct', 'link_out']),
});
export type CollectionHit = z.infer<typeof CollectionHit>;

export interface CollectionSource {
  key: CollectionKey;
  name: string;
  search(query: string, limit: number, ctx: OrganContext, signal: AbortSignal): Promise<{ total: number; hits: CollectionHit[] }>;
}
