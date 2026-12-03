import { z } from 'zod';
import { OrganFailure, type Artifact, type Organ, type OrganContext, type Provenance } from '../../../shared/contracts';
import { aic } from './aic';
import { met } from './met';
import { CollectionHit, CollectionKey, type CollectionSource } from './types';

/**
 * museum.find: search public-domain artworks with images in The Met (images
 * embed) and the Art Institute of Chicago (credited record + link-out). Each
 * collection falls back independently to a dated cache of earlier cleared
 * results. Every artifact names the collection it came from.
 */

const SOURCES: Record<CollectionKey, CollectionSource> = { met, aic };
const LIVE_TIMEOUT_MS = 7000;
const CC0 = 'https://creativecommons.org/publicdomain/zero/1.0/';

const Args = z.object({
  query: z.string().trim().min(1).max(200).describe('What to look for in the collections'),
  collections: z.array(CollectionKey).min(1).max(2).default(['met', 'aic']),
  /** Results per collection. */
  limit: z.number().int().min(1).max(4).default(2),
});

const SourceStatus = z.object({
  collection: CollectionKey,
  name: z.string(),
  execution: z.enum(['live', 'cache', 'failed']),
  total: z.number().int().nonnegative(),
  asOf: z.string().optional(),
  note: z.string().optional(),
});

const Content = z.object({
  query: z.string(),
  sources: z.array(SourceStatus),
  items: z.array(CollectionHit),
});
type Content = z.infer<typeof Content>;

interface Cached {
  collection: CollectionKey;
  query: string;
  total: number;
  hits: CollectionHit[];
}

const cacheKey = (c: CollectionKey, query: string, limit: number) => `${c}|${query.toLowerCase().replace(/\s+/g, ' ')}|${limit}`;

interface SourceOutcome {
  status: z.infer<typeof SourceStatus>;
  hits: CollectionHit[];
  provenance?: Omit<Provenance, 'source' | 'rights'>;
}

async function fromSource(src: CollectionSource, query: string, limit: number, ctx: OrganContext): Promise<SourceOutcome> {
  const key = cacheKey(src.key, query, limit);
  let liveError: string;
  if (process.env.FRANKENSTEIN_OFFLINE === '1') {
    liveError = 'offline mode is on';
  } else {
    try {
      const got = await src.search(query, limit, ctx, AbortSignal.any([ctx.signal, AbortSignal.timeout(LIVE_TIMEOUT_MS)]));
      const hits = got.hits.slice(0, limit);
      const at = ctx.now().toISOString();
      const base = { retrievedAt: at, asOf: at, sensitivity: 'public', dataOrigin: 'public', execution: 'live' } as const;
      if (hits.length > 0) {
        const value: Cached = { collection: src.key, query, total: got.total, hits };
        // Only public-domain hits with images reach here (see aic.ts / met.ts filters).
        ctx.publicCache.put(key, value, [query, ...hits.flatMap((h) => [h.title, h.maker])].join(' '), {
          ...base,
          source: { name: src.name },
          rights: { status: 'public_domain', license: 'CC0-1.0', licenseUrl: CC0, credit: `${src.name} (CC0)` },
        });
      }
      return {
        status: { collection: src.key, name: src.name, execution: 'live', total: got.total },
        hits,
        provenance: base,
      };
    } catch (err) {
      liveError = err instanceof OrganFailure ? err.failure.message : (err as Error).message;
    }
  }
  const exact = ctx.publicCache.get<Cached>(key);
  const hit = exact ?? ctx.publicCache.search<Cached>(query, 10).find((e) => e.value.collection === src.key);
  if (!hit) {
    return { status: { collection: src.key, name: src.name, execution: 'failed', total: 0, note: `${src.name}: ${liveError}; nothing related is cached.` }, hits: [] };
  }
  const day = hit.storedAt.slice(0, 10);
  const note = exact
    ? `${src.name} live search unavailable (${liveError}). Showing the cached result for this search from ${day}.`
    : `${src.name} live search unavailable (${liveError}). Showing the closest cached search "${hit.value.query}" from ${day}.`;
  return {
    status: { collection: src.key, name: src.name, execution: 'cache', total: hit.value.total, asOf: hit.storedAt, note },
    hits: hit.value.hits,
    provenance: { retrievedAt: ctx.now().toISOString(), asOf: hit.storedAt, sensitivity: 'public', dataOrigin: 'public', execution: 'cache', note },
  };
}

function toArtifact(h: CollectionHit, src: CollectionSource, base: Omit<Provenance, 'source' | 'rights'>): Artifact {
  return {
    id: `${h.collection}-${h.id}`,
    kind: 'image',
    title: h.title,
    payload: {
      image: { url: h.imageUrl, iiifBase: h.iiifBase, width: h.width, height: h.height, alt: h.alt },
      embed: h.embed,
      maker: h.maker,
      objectDate: h.date,
      link: h.page,
    },
    provenance: {
      ...base,
      source: { name: src.name, url: h.page, upstreamId: h.id },
      rights: { status: 'public_domain', license: 'CC0-1.0', licenseUrl: CC0, credit: h.credit },
    },
  };
}

const museum: Organ<z.infer<typeof Args>, Content> = {
  name: 'museum.find',
  title: 'Museum search',
  description: 'Find public-domain artworks with images in The Met and the Art Institute of Chicago collections.',
  effect: 'read',
  args: Args,
  result: Content,
  allowedTargets: ['https://collectionapi.metmuseum.org', 'https://images.metmuseum.org', 'https://api.artic.edu', 'https://www.artic.edu/iiif/2'],
  requiredGrants: [],
  dataClasses: ['public_query'],
  timeoutMs: 12_000,
  artifactKinds: ['image'],
  connection: () => ({ state: 'ready', service: 'https://collectionapi.metmuseum.org, https://api.artic.edu' }),

  async run({ query, collections, limit }, ctx) {
    const unique = [...new Set(collections)];
    const outcomes = await Promise.all(unique.map((c) => fromSource(SOURCES[c], query, limit, ctx)));
    if (outcomes.every((o) => o.status.execution === 'failed')) {
      throw new OrganFailure({
        state: 'unavailable',
        message: `The museums could not be reached and nothing related is cached. ${outcomes.map((o) => o.status.note).join(' ')}`,
        nextStep: 'Try again in a moment, or search for something seen earlier.',
      });
    }
    const artifacts: Artifact[] = [];
    const items: CollectionHit[] = [];
    for (const o of outcomes) {
      if (!o.provenance) continue;
      const src = SOURCES[o.status.collection];
      for (const h of o.hits) {
        items.push(h);
        artifacts.push(toArtifact(h, src, o.provenance));
      }
    }
    // The aggregate is only "live" when every answering collection was live; per-source labels stay on each artifact.
    const anyLive = outcomes.filter((o) => o.status.execution !== 'failed').every((o) => o.status.execution === 'live');
    const at = ctx.now().toISOString();
    const notes = outcomes.map((o) => o.status.note).filter(Boolean).join(' ');
    return {
      content: { query, sources: outcomes.map((o) => o.status), items },
      artifacts,
      provenance: {
        source: { name: outcomes.map((o) => o.status.name).join(' + ') },
        retrievedAt: at,
        asOf: anyLive ? at : outcomes.map((o) => o.status.asOf).filter((x): x is string => !!x).sort()[0],
        rights: { status: 'public_domain', license: 'CC0-1.0', licenseUrl: CC0, credit: 'Collection data: The Metropolitan Museum of Art and the Art Institute of Chicago (CC0).' },
        sensitivity: 'public',
        dataOrigin: 'public',
        execution: anyLive ? 'live' : 'cache',
        note: notes || undefined,
      },
    };
  },
};

export default museum;
