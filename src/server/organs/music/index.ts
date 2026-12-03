import { z } from 'zod';
import { OrganFailure, type Organ, type OrganContext, type Provenance } from '../../../shared/contracts';

/**
 * music.find: search MusicBrainz for a recording, release or artist. Every hit
 * keeps its MBID and a link to its MusicBrainz page. Metadata only: no audio,
 * no streaming links. MusicBrainz asks for a real User-Agent and at most one
 * request per second per client; both are kept here. A live failure falls back
 * to the dated result of the same search, labelled as cache.
 */

const BASE = 'https://musicbrainz.org/ws/2';
const SITE = 'https://musicbrainz.org';
const USER_AGENT = 'Frankenstein/0.1 ( https://github.com/wrensystems/frankenstein-kiroween-2026 )';
const MIN_GAP_MS = 1000;
const LIVE_TIMEOUT_MS = 8000;
const CC0 = 'https://creativecommons.org/publicdomain/zero/1.0/';
const CREDIT = 'Music metadata from MusicBrainz (musicbrainz.org), core data CC0.';

/**
 * Hands out request slots at least `intervalMs` apart, in call order. Clock and
 * sleep are parameters so a test can run it without waiting.
 * shortcut: one process-wide queue; with several server processes behind one IP, share the limit through the database.
 */
export function createThrottle(intervalMs: number, now: () => number = Date.now, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))) {
  let next = 0;
  return async () => {
    const t = now();
    const start = Math.max(t, next);
    next = start + intervalMs;
    if (start > t) await sleep(start - t);
  };
}
const throttle = createThrottle(MIN_GAP_MS);

// --- upstream shapes (only the fields this organ reads) ------------------------

const Credit = z.array(z.object({ name: z.string(), joinphrase: z.string().optional(), artist: z.object({ id: z.string(), name: z.string(), disambiguation: z.string().optional() }) }));
const ReleaseRef = z.object({ id: z.string(), title: z.string(), date: z.string().optional(), country: z.string().optional(), status: z.string().optional() });
const Upstream = z.object({
  count: z.number().int().nonnegative(),
  recordings: z
    .array(z.object({ id: z.string(), score: z.number().optional(), title: z.string(), length: z.number().nullish(), 'first-release-date': z.string().optional(), disambiguation: z.string().optional(), 'artist-credit': Credit.optional(), releases: z.array(ReleaseRef).optional() }))
    .optional(),
  releases: z
    .array(z.object({ id: z.string(), score: z.number().optional(), title: z.string(), date: z.string().optional(), country: z.string().optional(), status: z.string().optional(), barcode: z.string().optional(), 'track-count': z.number().optional(), 'artist-credit': Credit.optional() }))
    .optional(),
  artists: z
    .array(z.object({ id: z.string(), score: z.number().optional(), name: z.string(), 'sort-name': z.string().optional(), type: z.string().optional(), country: z.string().optional(), disambiguation: z.string().optional(), 'life-span': z.object({ begin: z.string().nullish(), end: z.string().nullish(), ended: z.boolean().nullish() }).optional() }))
    .optional(),
});

const Type = z.enum(['recording', 'release', 'artist']);
type Type = z.infer<typeof Type>;

const Hit = z.object({
  type: Type,
  mbid: z.string(),
  title: z.string(),
  /** Credited artists, as MusicBrainz joins them. */
  artist: z.string().optional(),
  artistMbids: z.array(z.string()).default([]),
  details: z.array(z.string()).default([]),
  releases: z.array(z.object({ mbid: z.string(), title: z.string(), date: z.string().optional(), url: z.url() })).default([]),
  /** Search score, 0 to 100, as MusicBrainz gives it. */
  score: z.number().optional(),
  url: z.url(),
});
type Hit = z.infer<typeof Hit>;

const Args = z.object({
  query: z.string().trim().min(1).max(200).describe('A recording title, release title or artist name'),
  type: Type.default('recording'),
  artist: z.string().trim().min(1).max(120).optional().describe('Narrow a recording or release search to this artist'),
  limit: z.number().int().min(1).max(5).default(3),
});

const Content = z.object({
  query: z.string(),
  type: Type,
  total: z.number().int().nonnegative(),
  items: z.array(Hit),
  execution: z.enum(['live', 'cache']),
  note: z.string().optional(),
});
type Content = z.infer<typeof Content>;

/** A quoted Lucene phrase: quotes and backslashes escaped, so the text cannot add operators. */
const phrase = (s: string) => `"${s.replace(/["\\]/g, '\\$&')}"`;

export function buildQuery(type: Type, query: string, artist?: string): string {
  const main = `${type}:${phrase(query)}`;
  return artist && type !== 'artist' ? `${main} AND artist:${phrase(artist)}` : main;
}

export const searchUrl = (type: Type, query: string, artist: string | undefined, limit: number) =>
  `${BASE}/${type}?query=${encodeURIComponent(buildQuery(type, query, artist))}&fmt=json&limit=${limit}`;

const creditText = (c?: z.infer<typeof Credit>) => (c?.length ? c.map((x) => `${x.name}${x.joinphrase ?? ''}`).join('').trim() : undefined);
const minutes = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.round((ms % 60000) / 1000)).padStart(2, '0')}`;
const link = (type: Type, mbid: string) => `${SITE}/${type}/${mbid}`;

export function toHits(type: Type, body: z.infer<typeof Upstream>): Hit[] {
  if (type === 'recording') {
    return (body.recordings ?? []).map((r) => ({
      type, mbid: r.id, title: r.title, artist: creditText(r['artist-credit']), artistMbids: (r['artist-credit'] ?? []).map((c) => c.artist.id),
      details: [r.length ? `length ${minutes(r.length)}` : '', r['first-release-date'] ? `first released ${r['first-release-date']}` : '', r.disambiguation ?? ''].filter(Boolean),
      releases: (r.releases ?? []).map((x) => ({ mbid: x.id, title: x.title, date: x.date, url: link('release', x.id) })),
      score: r.score, url: link(type, r.id),
    }));
  }
  if (type === 'release') {
    return (body.releases ?? []).map((r) => ({
      type, mbid: r.id, title: r.title, artist: creditText(r['artist-credit']), artistMbids: (r['artist-credit'] ?? []).map((c) => c.artist.id),
      details: [r.date ? `released ${r.date}` : '', r.country ?? '', r.status ?? '', r['track-count'] ? `${r['track-count']} tracks` : ''].filter(Boolean),
      releases: [], score: r.score, url: link(type, r.id),
    }));
  }
  return (body.artists ?? []).map((a) => {
    const span = a['life-span'];
    return {
      type, mbid: a.id, title: a.name, artistMbids: [],
      details: [a.type ?? '', a.country ?? '', a.disambiguation ?? '', span?.begin ? `${span.begin} to ${span.end ?? (span.ended ? 'unknown' : 'present')}` : ''].filter(Boolean),
      releases: [], score: a.score, url: link(type, a.id),
    };
  });
}

async function live(url: string, type: Type, ctx: OrganContext): Promise<{ total: number; items: Hit[] }> {
  await throttle();
  const res = await ctx.fetch(url, { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(LIVE_TIMEOUT_MS)]), headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
  if (res.status === 429 || res.status === 503) {
    const wait = Number(res.headers.get('retry-after'));
    throw new OrganFailure({ state: 'quota', message: `MusicBrainz is busy or limiting this server (HTTP ${res.status}).`, retryAfterMs: Number.isFinite(wait) && wait > 0 ? wait * 1000 : 2000, nextStep: 'Search again in a few seconds.' });
  }
  if (!res.ok) throw new OrganFailure({ state: 'unavailable', message: `MusicBrainz answered HTTP ${res.status}.` });
  const body = Upstream.safeParse(await res.json());
  if (!body.success) throw new OrganFailure({ state: 'invalid_result', message: 'MusicBrainz sent a reply in a shape this organ does not know.' });
  return { total: body.data.count, items: toHits(type, body.data) };
}

const music: Organ<z.infer<typeof Args>, Content> = {
  name: 'music.find',
  title: 'Music search',
  description: 'Find recordings, releases or artists in MusicBrainz, with their MBIDs and MusicBrainz links. Metadata only: it does not play music.',
  effect: 'read',
  args: Args,
  result: Content,
  allowedTargets: [BASE],
  requiredGrants: [],
  dataClasses: ['public_query'],
  timeoutMs: 15_000,
  artifactKinds: ['text'],
  connection: () => ({ state: 'ready', service: SITE }),

  async run({ query, type, artist, limit }, ctx) {
    const url = searchUrl(type, query, artist, limit);
    const key = url;
    const base = { source: { name: 'MusicBrainz', url: SITE }, rights: { status: 'public_domain' as const, license: 'CC0-1.0', licenseUrl: CC0, credit: CREDIT }, sensitivity: 'public' as const, dataOrigin: 'public' as const };
    let got: { total: number; items: Hit[] };
    let provenance: Provenance;
    let note: string | undefined;
    try {
      if (process.env.FRANKENSTEIN_OFFLINE === '1') throw new Error('offline mode is on');
      got = await live(url, type, ctx);
      const at = ctx.now().toISOString();
      provenance = { ...base, retrievedAt: at, asOf: at, execution: 'live' };
      if (got.items.length > 0) ctx.publicCache.put(key, got, `${query} ${artist ?? ''} ${got.items.map((h) => h.title).join(' ')}`, provenance);
    } catch (err) {
      const why = err instanceof OrganFailure ? err.failure.message : (err as Error).message;
      const hit = ctx.publicCache.get<{ total: number; items: Hit[] }>(key);
      if (!hit) {
        if (err instanceof OrganFailure) throw err;
        throw new OrganFailure({ state: 'unavailable', message: `MusicBrainz could not be reached (${why}) and this search is not cached.`, nextStep: 'Try again in a moment.' });
      }
      got = { total: hit.value.total, items: z.array(Hit).parse(hit.value.items) };
      note = `MusicBrainz is unavailable (${why}). Showing the same search as cached on ${hit.storedAt.slice(0, 10)}.`;
      provenance = { ...base, retrievedAt: ctx.now().toISOString(), asOf: hit.storedAt, execution: 'cache', note };
    }

    const lines = got.items.map((h, i) => {
      const head = `${i + 1}. ${h.title}${h.artist ? ` by ${h.artist}` : ''}${h.details.length ? ` (${h.details.join(', ')})` : ''}`;
      const rel = h.releases.length ? `\n   On: ${h.releases.map((r) => `${r.title}${r.date ? ` ${r.date}` : ''}`).join('; ')}` : '';
      return `${head}${rel}\n   MBID ${h.mbid}\n   ${h.url}`;
    });
    const body = got.items.length
      ? `MusicBrainz ${type} search for "${query}"${artist ? ` by ${artist}` : ''}: ${got.total} found, showing ${got.items.length}.\n\n${lines.join('\n\n')}\n\n${CREDIT}`
      : `MusicBrainz has no ${type} matching "${query}"${artist ? ` by ${artist}` : ''}.\n\n${CREDIT}`;
    return {
      content: { query, type, total: got.total, items: got.items, execution: provenance.execution as 'live' | 'cache', note },
      artifacts: [{ id: `music-${type}-${got.items[0]?.mbid ?? 'none'}`, kind: 'text' as const, title: `MusicBrainz ${type}: ${query}`, payload: { format: 'plain' as const, body }, provenance }],
      provenance,
    };
  },
};

export default music;
