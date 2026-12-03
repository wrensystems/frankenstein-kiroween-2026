import { z } from 'zod';
import type { Artifact, Organ, Provenance, Rights } from '../../../shared/contracts';
import { getJson, withLinkOut } from '../_http/http';

/**
 * nature.find: iNaturalist taxa search (public API, no key). Each result keeps
 * its taxon page and the licence of its default photo. A photo is shown only when
 * its licence allows display with credit and cropping (CC0, CC BY, CC BY-SA,
 * CC BY-NC, CC BY-NC-SA); all rights reserved, no licence, and the no-derivatives
 * licences are linked out instead. No cache: photo licences differ per photo and
 * can change, so when iNaturalist is down the answer is "unavailable" plus a link.
 * shortcut: the non-commercial licences are fine for this non-commercial
 * prototype; drop CC BY-NC and CC BY-NC-SA from SHOWN if it ever earns money.
 */

const API = 'https://api.inaturalist.org/v1';
const SITE = 'https://www.inaturalist.org';
const NAME = 'iNaturalist';

/** iNaturalist licence_code -> display name. Anything not listed is linked out. */
const SHOWN: Record<string, string> = {
  cc0: 'CC0',
  'cc-by': 'CC BY',
  'cc-by-sa': 'CC BY-SA',
  'cc-by-nc': 'CC BY-NC',
  'cc-by-nc-sa': 'CC BY-NC-SA',
};

const Args = z.object({
  query: z.string().trim().min(1).max(200).describe('A common or scientific name, e.g. barn owl'),
  limit: z.number().int().min(1).max(6).default(3).describe('How many taxa to return'),
});
type Args = z.infer<typeof Args>;

const Photo = z.object({
  shown: z.boolean(),
  /** iNaturalist licence code, null when all rights are reserved. */
  licenseCode: z.string().nullable(),
  /** Why the photo is not shown, when it is not. */
  reason: z.string().optional(),
  credit: z.string().optional(),
  /** The photo's own page on iNaturalist, where the licence is stated. */
  pageUrl: z.url().optional(),
  imageUrl: z.url().optional(),
});
const Taxon = z.object({
  taxonId: z.number().int(),
  scientificName: z.string(),
  commonName: z.string().optional(),
  rank: z.string(),
  group: z.string().optional(),
  observationsCount: z.number().int().optional(),
  extinct: z.boolean().optional(),
  url: z.url(),
  wikipediaUrl: z.url().optional(),
  photo: Photo,
});
const Content = z.object({
  query: z.string(),
  total: z.number().int().nonnegative(),
  taxa: z.array(Taxon),
  iNaturalistUrl: z.url(),
  summary: z.string(),
});
type Content = z.infer<typeof Content>;

const Raw = z.object({
  total_results: z.number().int().nonnegative(),
  results: z.array(
    z.object({
      id: z.number().int(),
      name: z.string(),
      rank: z.string(),
      preferred_common_name: z.string().optional(),
      iconic_taxon_name: z.string().optional(),
      observations_count: z.number().int().optional(),
      extinct: z.boolean().optional(),
      wikipedia_url: z.string().nullish(),
      default_photo: z
        .object({
          id: z.number().int(),
          license_code: z.string().nullable(),
          attribution: z.string().optional(),
          attribution_name: z.string().nullish(),
          medium_url: z.string().optional(),
        })
        .nullish(),
    }),
  ),
});

const IMAGE_HOSTS = ['static.inaturalist.org', 'inaturalist-open-data.s3.amazonaws.com'];
const onImageHost = (url: string) => URL.canParse(url) && new URL(url).protocol === 'https:' && IMAGE_HOSTS.includes(new URL(url).hostname);

function mapTaxon(r: z.infer<typeof Raw>['results'][number]): z.infer<typeof Taxon> {
  const p = r.default_photo;
  const licence = p ? p.license_code : null;
  const wiki = r.wikipedia_url?.replace(/^http:/, 'https:');
  let photo: z.infer<typeof Photo>;
  if (!p?.medium_url) {
    photo = { shown: false, licenseCode: null, reason: 'iNaturalist lists no photo for this taxon' };
  } else if (!onImageHost(p.medium_url)) {
    // The browser loads the image straight from this URL, so it must be https on a host this organ declares.
    photo = { shown: false, licenseCode: licence, reason: 'The photo is not on an image host this app loads from', pageUrl: `${SITE}/photos/${p.id}` };
  } else if (licence && SHOWN[licence]) {
    photo = {
      shown: true,
      licenseCode: licence,
      credit: p.attribution ?? `Photo by ${p.attribution_name ?? 'an iNaturalist observer'} (${SHOWN[licence]}) via iNaturalist`,
      pageUrl: `${SITE}/photos/${p.id}`,
      imageUrl: p.medium_url,
    };
  } else {
    photo = {
      shown: false,
      licenseCode: licence,
      reason: licence ? `The photo's licence (${licence.toUpperCase()}) does not allow showing it here` : 'The photographer reserves all rights, so the photo is not shown',
      pageUrl: `${SITE}/photos/${p.id}`,
    };
  }
  return {
    taxonId: r.id,
    scientificName: r.name,
    commonName: r.preferred_common_name,
    rank: r.rank,
    group: r.iconic_taxon_name,
    observationsCount: r.observations_count,
    extinct: r.extinct,
    url: `${SITE}/taxa/${r.id}`,
    wikipediaUrl: wiki && URL.canParse(wiki) ? wiki : undefined,
    photo,
  };
}

const label = (t: z.infer<typeof Taxon>) => `${t.commonName ? `${t.commonName} (${t.scientificName})` : t.scientificName}, ${t.rank}`;

function rightsFor(t: z.infer<typeof Taxon>): Rights {
  const p = t.photo;
  if (p.shown) {
    return {
      status: p.licenseCode === 'cc0' ? 'public_domain' : 'licensed',
      license: SHOWN[p.licenseCode!],
      licenseUrl: p.pageUrl,
      credit: p.credit!,
    };
  }
  return { status: 'unknown', credit: 'Taxon record from iNaturalist. The linked page is the authority; no photo is shown.' };
}

function artifactFor(t: z.infer<typeof Taxon>, base: Omit<Provenance, 'source' | 'rights'>): Artifact {
  const provenance: Provenance = {
    ...base,
    source: { name: NAME, url: t.url, upstreamId: String(t.taxonId) },
    rights: rightsFor(t),
    // The browser fetches the photo straight from iNaturalist's image host, as the museum organs do for the Met.
    ...(t.photo.shown ? { note: 'The photo loads directly from the iNaturalist image host in your browser.' } : {}),
  };
  if (t.photo.shown) {
    return {
      id: `inat-${t.taxonId}`,
      kind: 'image',
      title: t.commonName ?? t.scientificName,
      payload: {
        image: { url: t.photo.imageUrl!, alt: `${label(t)}, photo from iNaturalist` },
        embed: 'direct',
        maker: t.photo.credit,
        link: t.url,
      },
      provenance,
    };
  }
  return {
    id: `inat-${t.taxonId}`,
    kind: 'text',
    title: t.commonName ?? t.scientificName,
    payload: {
      format: 'markdown',
      body: `**${label(t)}**\n\n${t.photo.reason}.\n\n[Open the taxon page on iNaturalist](${t.url})${t.photo.pageUrl ? ` · [photo page](${t.photo.pageUrl})` : ''}`,
    },
    provenance,
  };
}

const nature: Organ<Args, Content> = {
  name: 'nature.find',
  title: 'Nature search',
  description: 'Find species and other taxa on iNaturalist by common or scientific name, with taxon links and the licence of each photo. A photo is shown only when its licence allows it.',
  effect: 'read',
  args: Args,
  result: Content,
  allowedTargets: [API, SITE, ...IMAGE_HOSTS.map((h) => `https://${h}`)],
  requiredGrants: [],
  dataClasses: ['public_query'],
  timeoutMs: 12_000,
  artifactKinds: ['image', 'text'],
  connection: () => ({ state: 'ready', service: API }),

  async run({ query, limit }, ctx) {
    const page = `${SITE}/taxa/search?q=${encodeURIComponent(query)}`;
    const raw = await getJson(ctx, `${API}/taxa?q=${encodeURIComponent(query)}&per_page=${limit}&is_active=true&locale=en`, Raw, NAME).catch((e) => withLinkOut(e, page));
    const taxa = raw.results.slice(0, limit).map(mapTaxon);
    const at = ctx.now().toISOString();
    const base = { retrievedAt: at, asOf: at, sensitivity: 'public', dataOrigin: 'public', execution: 'live' } as const;
    const shown = taxa.filter((t) => t.photo.shown).length;
    const summary = taxa.length
      ? `iNaturalist found ${raw.total_results} taxa for "${query}"; showing ${taxa.length}, ${shown} with a photo whose licence allows showing it. ` +
        taxa.map((t) => `${label(t)} (${t.url})${t.photo.shown ? `, photo ${SHOWN[t.photo.licenseCode!]}` : `, photo not shown: ${t.photo.reason}`}`).join('; ') +
        '.'
      : `iNaturalist has no active taxon matching "${query}". Try another name, or search it yourself at ${page}.`;
    return {
      content: { query, total: raw.total_results, taxa, iNaturalistUrl: page, summary },
      artifacts: taxa.map((t) => artifactFor(t, base)),
      provenance: {
        ...base,
        source: { name: NAME, url: page },
        rights: {
          status: 'unknown',
          credit: 'Taxon data from iNaturalist. Each photo keeps its own licence and credit, shown beside it; photos without a licence that allows it are linked, not shown.',
        },
      },
    };
  },
};

export default nature;
