import { z } from 'zod';
import { OrganFailure, type Organ, type OrganContext, type Provenance } from '../../../shared/contracts';
import { getJson } from '../books/http';
import { WhereWhen, altitudeOf, bodyState, isoLocal, localToUtc, moonState, observer, placeLabel, round, skyProvenance, hhmm, type SkyArtifact } from '../sky/lib';

/**
 * sky.viewing: possible observing windows for one local night. Joins the
 * calculated sky (Sun below -12 degrees, Moon altitude and phase, Astronomy
 * Engine, local) with Open-Meteo hourly cloud cover and visibility (free API,
 * CC BY 4.0, non-commercial use). Only coarse coordinates (0.1 degree, about
 * 11 km) leave the server.
 *
 * Without a forecast (offline, out of range, service error, no recent cache) the
 * conditions are reported as unknown and the calculated sky is still returned.
 * The forecast endpoint does not report the model run time: retrievedAt is when
 * this server fetched it, and valid times are the hourly steps.
 */

const MAX_CLOUD_PCT = 30;
const MIN_VISIBILITY_M = 10_000;
const SUN_MAX_ALTITUDE_DEG = -12;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const CACHE_MAX_AGE_MS = 6 * HOUR_MS;
/**
 * shortcut: Open-Meteo accepts dates from 2026-09-01 style (about 93 days back) to today + 15, and this
 * request ends on the next day, so a night may start at most 14 days ahead (13 leaves a day for time zones).
 * The historical-forecast API would reach further back.
 */
const MAX_DAYS_AHEAD = 13;
const MAX_DAYS_BACK = 90;
const OPEN_METEO = 'https://api.open-meteo.com';

const Args = z.object({ ...WhereWhen });
type Args = z.infer<typeof Args>;

const Hour = z.object({
  /** Local ISO time of the hourly sample. */
  at: z.string(),
  cloudCoverPct: z.number().nullable(),
  visibilityKm: z.number().nullable(),
  sunAltitudeDeg: z.number(),
  moonAltitudeDeg: z.number(),
  /** null when the forecast is missing for this hour. */
  observable: z.boolean().nullable(),
});

const Window = z.object({
  start: z.string(),
  end: z.string(),
  hours: z.number().int().positive(),
  meanCloudCoverPct: z.number(),
  minVisibilityKm: z.number(),
  moonUpHours: z.number().int().nonnegative(),
  moonless: z.boolean(),
});

const Content = z.object({
  place: z.string(),
  /** Coordinates after rounding, the only ones sent to the weather service. */
  coarseLatitudeDeg: z.number(),
  coarseLongitudeDeg: z.number(),
  zone: z.string(),
  date: z.string(),
  conditions: z.enum(['known', 'unknown']),
  forecast: z.object({
    status: z.enum(['live', 'cache', 'unknown']),
    retrievedAt: z.string().optional(),
    /** First and last hourly step the forecast covered for this night. */
    validFrom: z.string().optional(),
    validTo: z.string().optional(),
    note: z.string(),
  }),
  rule: z.string(),
  dark: z.object({ from: z.string(), to: z.string() }).nullable(),
  moon: z.object({ name: z.string(), illuminationPct: z.number() }),
  hours: z.array(Hour),
  windows: z.array(Window),
  summary: z.string(),
});
type Content = z.infer<typeof Content>;

const Forecast = z
  .object({
    hourly: z.object({
      time: z.array(z.number()),
      cloud_cover: z.array(z.number().nullable()),
      visibility: z.array(z.number().nullable()),
    }),
  })
  .refine((f) => f.hourly.cloud_cover.length === f.hourly.time.length && f.hourly.visibility.length === f.hourly.time.length, 'hourly arrays differ in length');

/** [unix seconds, cloud cover %, visibility m] */
type Step = [number, number | null, number | null];
interface CachedForecast {
  steps: Step[];
}

interface ForecastResult {
  status: 'live' | 'cache' | 'unknown';
  steps: Map<number, { cloud: number | null; vis: number | null }>;
  retrievedAt?: string;
  note: string;
}

/** Round to 0.1 degree. Adding 0 turns -0 into 0. */
const coarse = (x: number) => Math.round(x * 10) / 10 + 0;

async function forecastFor(ctx: OrganContext, lat: number, lon: number, zone: string, date: string, nextDate: string, startMs: number, endMs: number): Promise<ForecastResult> {
  const now = ctx.now().getTime();
  const key = `viewing|${lat.toFixed(1)}|${lon.toFixed(1)}|${zone}|${date}`;
  let why: string;
  if (process.env.FRANKENSTEIN_OFFLINE === '1') why = 'offline mode is on';
  else if (startMs > now + MAX_DAYS_AHEAD * DAY_MS) why = `the forecast reaches about ${MAX_DAYS_AHEAD + 1} days ahead and ${date} is further out`;
  else if (endMs < now - MAX_DAYS_BACK * DAY_MS) why = `the forecast service holds about ${MAX_DAYS_BACK} days of past data and ${date} is older`;
  else {
    try {
      const url =
        `${OPEN_METEO}/v1/forecast?latitude=${lat.toFixed(1)}&longitude=${lon.toFixed(1)}&hourly=cloud_cover,visibility` +
        `&timeformat=unixtime&timezone=${encodeURIComponent(zone)}&start_date=${date}&end_date=${nextDate}`;
      const f = await getJson(ctx, url, Forecast, 'Open-Meteo');
      const steps: Step[] = f.hourly.time.map((t, i) => [t, f.hourly.cloud_cover[i]!, f.hourly.visibility[i]!]);
      const retrievedAt = ctx.now().toISOString();
      ctx.publicCache.put(key, { steps } satisfies CachedForecast, `viewing cloud forecast ${date} ${zone}`, {
        ...openMeteoProvenance(retrievedAt, retrievedAt),
        execution: 'live',
      });
      return { status: 'live', steps: toMap(steps), retrievedAt, note: 'Hourly cloud cover and visibility from Open-Meteo, fetched just now.' };
    } catch (err) {
      why = err instanceof OrganFailure ? err.failure.message : (err as Error).message;
    }
  }
  const cached = ctx.publicCache.get<CachedForecast>(key);
  if (cached && now - Date.parse(cached.storedAt) <= CACHE_MAX_AGE_MS && now >= Date.parse(cached.storedAt)) {
    return {
      status: 'cache',
      steps: toMap(cached.value.steps),
      retrievedAt: cached.storedAt,
      note: `Live forecast unavailable (${why}). Showing the copy of this forecast saved ${cached.storedAt}. Cloud can change faster than that.`,
    };
  }
  return { status: 'unknown', steps: new Map(), note: `Cloud and visibility are unknown: ${why}, and no forecast saved in the last ${CACHE_MAX_AGE_MS / HOUR_MS} hours.` };
}

const toMap = (steps: Step[]) => new Map(steps.map(([t, cloud, vis]) => [t * 1000, { cloud, vis }] as const));

function openMeteoProvenance(retrievedAt: string, asOf: string): Provenance {
  return {
    source: { name: 'Open-Meteo', url: 'https://open-meteo.com/', upstreamId: 'v1/forecast' },
    retrievedAt,
    asOf,
    rights: {
      status: 'licensed',
      license: 'CC-BY-4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      credit: 'Weather data by Open-Meteo.com (CC BY 4.0, free non-commercial API).',
    },
    sensitivity: 'public',
    dataOrigin: 'public',
    execution: 'live',
  };
}

const RULE = `An hour counts when the Sun is below ${SUN_MAX_ALTITUDE_DEG}°, cloud cover is at most ${MAX_CLOUD_PCT}% and visibility is at least ${MIN_VISIBILITY_M / 1000} km. Each hourly value is treated as holding for that hour.`;

const viewing: Organ<Args, Content> = {
  name: 'sky.viewing',
  title: 'Observing windows',
  description:
    'Possible stargazing windows for one local night at a place: the calculated dark hours (Sun below -12°) and Moon, joined with the Open-Meteo hourly cloud and visibility forecast. If no forecast is available the conditions are reported as unknown and the calculated sky is still given.',
  effect: 'read',
  args: Args,
  result: Content,
  allowedTargets: [OPEN_METEO],
  requiredGrants: [],
  dataClasses: ['location_coarse'],
  timeoutMs: 12_000,
  artifactKinds: ['sky'],
  connection: () => ({ state: 'ready', service: OPEN_METEO }),

  async run(args, ctx) {
    const lat = coarse(args.place.latitudeDeg);
    const lon = coarse(args.place.longitudeDeg);
    const place = { ...args.place, latitudeDeg: lat, longitudeDeg: lon };
    const label = placeLabel(place);
    const obs = observer(place);
    const [y, mo, d] = args.date.split('-').map(Number) as [number, number, number];
    const nextDate = new Date(Date.UTC(y, mo - 1, d + 1)).toISOString().slice(0, 10);
    // The night runs from local noon to local noon, so dusk and dawn are both inside it.
    const startMs = localToUtc(args.date, '12:00', args.zone).ms;
    const endMs = localToUtc(nextDate, '12:00', args.zone).ms;

    const fc = await forecastFor(ctx, lat, lon, args.zone, args.date, nextDate, startMs, endMs);
    const known = fc.status !== 'unknown';

    const hours: Content['hours'] = [];
    const stamps: number[] = [];
    for (let ms = Math.ceil(startMs / HOUR_MS) * HOUR_MS; ms < endMs; ms += HOUR_MS) {
      const sun = altitudeOf('Sun', ms, obs);
      if (sun >= SUN_MAX_ALTITUDE_DEG) continue;
      const step = fc.steps.get(ms);
      const cloud = step?.cloud ?? null;
      const vis = step?.vis ?? null;
      hours.push({
        at: isoLocal(ms, args.zone),
        cloudCoverPct: cloud,
        visibilityKm: vis === null ? null : round(vis / 1000, 1),
        sunAltitudeDeg: round(sun, 1),
        moonAltitudeDeg: round(altitudeOf('Moon', ms, obs), 1),
        observable: cloud === null || vis === null ? null : cloud <= MAX_CLOUD_PCT && vis >= MIN_VISIBILITY_M,
      });
      stamps.push(ms);
    }

    // Consecutive observable hours make one window.
    const windows: Content['windows'] = [];
    let run: number[] = [];
    const close = () => {
      if (run.length === 0) return;
      const rows = run.map((i) => hours[i]!);
      const moonUp = rows.filter((h) => h.moonAltitudeDeg > 0).length;
      windows.push({
        start: rows[0]!.at,
        end: isoLocal(stamps[run[run.length - 1]!]! + HOUR_MS, args.zone),
        hours: rows.length,
        meanCloudCoverPct: round(rows.reduce((s, h) => s + h.cloudCoverPct!, 0) / rows.length, 0),
        minVisibilityKm: Math.min(...rows.map((h) => h.visibilityKm!)),
        moonUpHours: moonUp,
        moonless: moonUp === 0,
      });
      run = [];
    };
    hours.forEach((h, i) => {
      if (h.observable && (run.length === 0 || stamps[i]! - stamps[run[run.length - 1]!]! === HOUR_MS)) run.push(i);
      else {
        close();
        if (h.observable) run.push(i);
      }
    });
    close();

    const darkFrom = hours[0]?.at;
    const darkTo = stamps.length ? isoLocal(stamps[stamps.length - 1]! + HOUR_MS, args.zone) : undefined;
    const best = [...windows].sort((a, b) => Number(b.moonless) - Number(a.moonless) || b.hours - a.hours || a.start.localeCompare(b.start))[0];
    const midMs = stamps.length ? stamps[Math.floor(stamps.length / 2)]! : startMs;
    const refMs = best ? stamps[hours.findIndex((h) => h.at === best.start)]! : (stamps[0] ?? startMs);
    const moon = moonState(midMs, args.zone);
    const moonUpDark = hours.filter((h) => h.moonAltitudeDeg > 0).length;

    const lines = [
      `Night of ${args.date} over ${label} (${args.zone}), local noon to local noon. Coordinates were rounded to ${lat.toFixed(1)}°, ${lon.toFixed(1)}° (about 11 km) before the forecast request.`,
      darkFrom
        ? `Calculated dark sky (Sun below ${SUN_MAX_ALTITUDE_DEG}°): ${hhmm(darkFrom)} to ${hhmm(darkTo!)} local, in hourly steps (${hours.length} h).`
        : `The Sun does not drop below ${SUN_MAX_ALTITUDE_DEG}° at this place on this night, so there is no dark sky to observe in.`,
      `Moon: ${moon.name}, ${moon.illuminationPct}% lit; above the horizon in ${moonUpDark} of the ${hours.length} dark hours.`,
    ];
    if (!known) {
      lines.push(fc.note, 'The calculated sky above does not depend on weather and still holds.');
    } else {
      lines.push(fc.note, RULE);
      if (windows.length) {
        lines.push(
          'Possible windows: ' +
            windows
              .map(
                (w) =>
                  `${hhmm(w.start)} to ${hhmm(w.end)} (${w.hours} h, mean cloud ${w.meanCloudCoverPct}%, visibility at least ${w.minVisibilityKm} km, ${w.moonless ? 'Moon below the horizon' : `Moon above the horizon ${w.moonUpHours} h`})`,
              )
              .join('; ') +
            '.',
        );
      } else if (hours.length) {
        const clouds = hours.map((h) => h.cloudCoverPct).filter((c): c is number => c !== null);
        lines.push(
          `No possible window: no dark hour meets the rule${clouds.length ? ` (lowest cloud cover in the dark hours ${Math.min(...clouds)}%)` : ''}.`,
        );
      }
    }
    const summary = lines.join(' ');

    const status = fc.status;
    const base = known ? openMeteoProvenance(fc.retrievedAt!, fc.retrievedAt!) : skyProvenance(ctx, startMs);
    const provenance: Provenance = known
      ? {
          ...base,
          source: { ...base.source, name: 'Open-Meteo and Astronomy Engine' },
          rights: { ...base.rights, credit: `${base.rights.credit} Sky computed here with Astronomy Engine by Don Cross (MIT license).` },
          execution: status === 'cache' ? 'cache' : 'live',
          note: status === 'cache' ? fc.note : 'Forecast model run time is not reported by Open-Meteo; asOf is when it was fetched. Sun and Moon are calculated.',
        }
      : { ...base, note: `${fc.note} Calculated sky only.` };

    const sun = bodyState('Sun', refMs, obs);
    const moonBody = bodyState('Moon', refMs, obs);
    const title = `Observing night of ${args.date} over ${label}${known ? '' : ' (conditions unknown)'}`;
    const artifact: SkyArtifact = {
      id: 'sky-viewing',
      kind: 'sky',
      title,
      payload: {
        place: { name: args.place.name, latitudeDeg: lat, longitudeDeg: lon },
        zone: args.zone,
        at: isoLocal(refMs, args.zone),
        bodies: [sun, moonBody].map((b) => ({ body: b.body, altitudeDeg: b.altitudeDeg, azimuthDeg: b.azimuthDeg, magnitude: b.magnitude })),
        events: [],
        moonPhase: { name: moon.name, illuminationPct: moon.illuminationPct, angleDeg: moon.angleDeg },
        summary,
      },
      provenance,
    };

    const valid = [...fc.steps.keys()].filter((t) => t >= startMs && t < endMs).sort((a, b) => a - b);
    return {
      content: {
        place: label,
        coarseLatitudeDeg: lat,
        coarseLongitudeDeg: lon,
        zone: args.zone,
        date: args.date,
        conditions: known ? 'known' : 'unknown',
        forecast: {
          status,
          retrievedAt: fc.retrievedAt,
          validFrom: valid.length ? isoLocal(valid[0]!, args.zone) : undefined,
          validTo: valid.length ? isoLocal(valid[valid.length - 1]!, args.zone) : undefined,
          note: fc.note,
        },
        rule: RULE,
        dark: darkFrom ? { from: darkFrom, to: darkTo! } : null,
        moon: { name: moon.name, illuminationPct: moon.illuminationPct },
        hours,
        windows,
        summary,
      },
      artifacts: [artifact],
      provenance,
    };
  },
};

export default viewing;
