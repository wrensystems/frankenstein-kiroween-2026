import { z } from 'zod';
import { OrganFailure, type Artifact, type Organ, type Provenance } from '../../../shared/contracts';
import { getJson, withLinkOut } from '../_http/http';

/**
 * books.find: Open Library (Internet Archive), no key. Two modes:
 *  - query: search works, each with author, first publication year, edition
 *    count and one matching edition.
 *  - work: one work ID (OL...W) with a page of its editions (publisher, date, ISBN).
 * Every item links back to its Open Library page. Only bibliographic facts are
 * shown: no cover images (their reuse terms are not stated by the API) and no
 * descriptions. No cache: Open Library's reuse terms for stored copies are not
 * stated either, so when it is down the answer is "unavailable" plus a link.
 */

const BASE = 'https://openlibrary.org';
const SITE = 'Open Library';

const Args = z
  .object({
    query: z.string().trim().min(1).max(200).optional().describe('Words from a title, author or subject'),
    work: z.string().regex(/^OL\d+W$/, 'a work ID looks like OL450063W').optional().describe('Open Library work ID, to list its editions'),
    limit: z.number().int().min(1).max(8).default(4).describe('How many works (query) or editions (work) to return'),
  })
  .refine((a) => (a.query === undefined) !== (a.work === undefined), 'give either a query or a work, not both');
type Args = z.infer<typeof Args>;

const Edition = z.object({
  editionId: z.string(),
  title: z.string(),
  publishers: z.array(z.string()),
  publishDate: z.string().optional(),
  year: z.number().int().optional(),
  pages: z.number().int().optional(),
  isbn: z.string().optional(),
  language: z.string().optional(),
  url: z.url(),
});
const Work = z.object({
  workId: z.string(),
  title: z.string(),
  authors: z.array(z.string()),
  firstPublishYear: z.number().int().optional(),
  editionCount: z.number().int().nonnegative(),
  /** The edition Open Library matched to the query (search mode only). */
  matchingEdition: Edition.optional(),
  url: z.url(),
});
const Content = z.object({
  mode: z.enum(['search', 'work']),
  query: z.string().optional(),
  total: z.number().int().nonnegative(),
  works: z.array(Work),
  /** Editions of the one work (work mode only). */
  editions: z.array(Edition),
  openLibraryUrl: z.url(),
  summary: z.string(),
});
type Content = z.infer<typeof Content>;

// What Open Library answers. Unknown fields are ignored.
const SearchDoc = z.object({
  key: z.string(),
  title: z.string(),
  author_name: z.array(z.string()).optional(),
  first_publish_year: z.number().int().optional(),
  edition_count: z.number().int().optional(),
  editions: z
    .object({ docs: z.array(z.object({ key: z.string(), title: z.string().optional(), publisher: z.array(z.string()).optional(), publish_year: z.array(z.number()).optional() })) })
    .optional(),
});
const Search = z.object({ numFound: z.number().int().nonnegative(), docs: z.array(SearchDoc) });
const EditionRaw = z.object({
  key: z.string(),
  title: z.string().optional(),
  publishers: z.array(z.string()).optional(),
  publish_date: z.string().optional(),
  number_of_pages: z.number().int().optional(),
  isbn_13: z.array(z.string()).optional(),
  isbn_10: z.array(z.string()).optional(),
  languages: z.array(z.object({ key: z.string() })).optional(),
});
const Editions = z.object({ size: z.number().int().nonnegative(), entries: z.array(EditionRaw) });

const FIELDS = 'key,title,author_name,first_publish_year,edition_count,editions,editions.key,editions.title,editions.publisher,editions.publish_year';
const yearOf = (s: string | undefined) => {
  const m = s?.match(/\b(1\d{3}|20\d{2})\b/);
  return m ? Number(m[1]) : undefined;
};
const editionId = (key: string) => key.split('/').pop()!;
const editionUrl = (key: string) => `${BASE}/books/${editionId(key)}`;
const workUrl = (key: string) => `${BASE}/works/${key.split('/').pop()}`;

function mapWork(d: z.infer<typeof SearchDoc>): z.infer<typeof Work> {
  const e = d.editions?.docs[0];
  return {
    workId: d.key.split('/').pop()!,
    title: d.title,
    authors: d.author_name ?? [],
    firstPublishYear: d.first_publish_year,
    editionCount: d.edition_count ?? 0,
    matchingEdition: e
      ? { editionId: editionId(e.key), title: e.title ?? d.title, publishers: e.publisher ?? [], year: e.publish_year?.[0], url: editionUrl(e.key) }
      : undefined,
    url: workUrl(d.key),
  };
}

function mapEdition(e: z.infer<typeof EditionRaw>, fallbackTitle: string): z.infer<typeof Edition> {
  return {
    editionId: editionId(e.key),
    title: e.title ?? fallbackTitle,
    publishers: e.publishers ?? [],
    publishDate: e.publish_date,
    year: yearOf(e.publish_date),
    pages: e.number_of_pages,
    isbn: e.isbn_13?.[0] ?? e.isbn_10?.[0],
    language: e.languages?.[0]?.key.split('/').pop(),
    url: editionUrl(e.key),
  };
}

const by = (authors: string[]) => (authors.length ? ` by ${authors.join(', ')}` : '');
const editionLine = (e: z.infer<typeof Edition>) =>
  `${e.title}${e.publishers.length ? `, ${e.publishers.join(', ')}` : ''}${e.publishDate ? `, ${e.publishDate}` : e.year ? `, ${e.year}` : ''}${e.pages ? `, ${e.pages} pages` : ''}${e.isbn ? `, ISBN ${e.isbn}` : ''}${e.language ? `, language ${e.language}` : ''}`;

function provenance(url: string, upstreamId: string | undefined, at: string): Provenance {
  return {
    source: { name: SITE, url, ...(upstreamId ? { upstreamId } : {}) },
    retrievedAt: at,
    asOf: at,
    rights: {
      status: 'unknown',
      credit: 'Bibliographic record from Open Library (Internet Archive). Only facts are shown; the page linked is the authority.',
    },
    sensitivity: 'public',
    dataOrigin: 'public',
    execution: 'live',
  };
}

const textArtifact = (id: string, title: string, body: string, prov: Provenance): Artifact => ({
  id,
  kind: 'text',
  title,
  payload: { format: 'markdown', body },
  provenance: prov,
});

const books: Organ<Args, Content> = {
  name: 'books.find',
  title: 'Book search',
  description: 'Find books in Open Library: search works by title, author or subject, or list the editions of one work (publisher, year, ISBN), with links back to Open Library.',
  effect: 'read',
  args: Args,
  result: Content,
  allowedTargets: [BASE],
  requiredGrants: [],
  dataClasses: ['public_query'],
  timeoutMs: 12_000,
  artifactKinds: ['text'],
  connection: () => ({ state: 'ready', service: BASE }),

  async run({ query, work, limit }, ctx) {
    const at = ctx.now().toISOString();
    if (query !== undefined) {
      const page = `${BASE}/search?q=${encodeURIComponent(query)}`;
      const s = await getJson(ctx, `${BASE}/search.json?q=${encodeURIComponent(query)}&limit=${limit}&fields=${FIELDS}`, Search, SITE).catch((e) => withLinkOut(e, page));
      const works = s.docs.slice(0, limit).map(mapWork);
      const summary = works.length
        ? `Open Library found ${s.numFound} works for "${query}"; showing ${works.length}. ` +
          works
            .map((w) => `${w.title}${by(w.authors)}${w.firstPublishYear ? `, first published ${w.firstPublishYear}` : ''}, ${w.editionCount} editions (${w.url})`)
            .join('; ') +
          '.'
        : `Open Library has no work matching "${query}". Try other words, or search it yourself at ${page}.`;
      return {
        content: { mode: 'search', query, total: s.numFound, works, editions: [], openLibraryUrl: page, summary },
        artifacts: works.map((w) =>
          textArtifact(
            w.workId,
            w.title,
            `**${w.title}**${by(w.authors)}\n\n` +
              `${w.firstPublishYear ? `First published ${w.firstPublishYear}. ` : ''}${w.editionCount} editions on Open Library.` +
              `${w.matchingEdition ? `\n\nEdition matching your words: ${editionLine(w.matchingEdition)}.` : ''}` +
              `\n\n[Work page on Open Library](${w.url})`,
            provenance(w.url, w.workId, at),
          ),
        ),
        provenance: provenance(page, undefined, at),
      };
    }

    const id = work!;
    const page = `${BASE}/works/${id}`;
    const [head, eds] = await Promise.all([
      getJson(ctx, `${BASE}/search.json?q=${encodeURIComponent(`key:/works/${id}`)}&limit=1&fields=key,title,author_name,first_publish_year,edition_count`, Search, SITE),
      getJson(ctx, `${BASE}/works/${id}/editions.json?limit=${limit}`, Editions, SITE),
    ]).catch((e) => withLinkOut(e, page));
    const doc = head.docs[0];
    if (!doc) throw new OrganFailure({ state: 'not_found', message: `Open Library has no work ${id}.`, nextStep: `Search by title instead, or check the ID at ${page}.` });
    const w = mapWork(doc);
    const editions = eds.entries.map((e) => mapEdition(e, w.title));
    const summary =
      `${w.title}${by(w.authors)}${w.firstPublishYear ? `, first published ${w.firstPublishYear}` : ''}. ${eds.size} editions on Open Library; showing ${editions.length}: ` +
      editions.map((e) => `${editionLine(e)} (${e.url})`).join('; ') +
      '.';
    const prov = provenance(w.url, id, at);
    return {
      content: { mode: 'work', total: eds.size, works: [w], editions, openLibraryUrl: w.url, summary },
      artifacts: [
        textArtifact(
          id,
          w.title,
          `**${w.title}**${by(w.authors)}\n\n${w.firstPublishYear ? `First published ${w.firstPublishYear}. ` : ''}${eds.size} editions on Open Library; ${editions.length} shown.\n\n` +
            editions.map((e) => `- [${editionLine(e)}](${e.url})`).join('\n') +
            `\n\n[Work page on Open Library](${w.url})`,
          prov,
        ),
      ],
      provenance: prov,
    };
  },
};

export default books;
