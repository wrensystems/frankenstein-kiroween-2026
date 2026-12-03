import * as Astronomy from 'astronomy-engine';
import { z } from 'zod';
import { OrganFailure, type Artifact, type OrganContext, type Provenance } from '../../../shared/contracts';

/**
 * Shared sky helpers. The registry only loads `organs/<name>/index.ts` and each
 * folder default-exports one Organ, so the three sky capabilities live in
 * `sky/` (sky.position), `sky_moon/` and `sky_events/` and share this file.
 * Everything here is local computation with Astronomy Engine. No network.
 */

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

export function isValidZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

const DateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD')
  .refine((s) => {
    const [y, m, d] = s.split('-').map(Number) as [number, number, number];
    const t = new Date(Date.UTC(y, m - 1, d));
    // Astronomy Engine is accurate to about an arcminute for 1700-2200; stay well inside.
    return y >= 1900 && y <= 2100 && t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
  }, 'not a real calendar date between 1900 and 2100');

export const Place = z.object({
  name: z.string().trim().min(1).max(120).optional().describe('A label for the place, e.g. a city'),
  latitudeDeg: z.number().min(-90).max(90).describe('Degrees north (negative is south)'),
  longitudeDeg: z.number().min(-180).max(180).describe('Degrees east (negative is west)'),
  elevationM: z.number().min(-500).max(9000).default(0).describe('Metres above sea level'),
});

/** Place, IANA zone and local calendar date: the three things the person must choose. */
export const WhereWhen = {
  place: Place,
  zone: z.string().refine(isValidZone, 'not a known IANA time zone, e.g. America/Edmonton').describe('IANA time zone, e.g. America/Edmonton'),
  date: DateString.describe('Local calendar date, YYYY-MM-DD'),
};

export const LocalTime = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'use 24-hour HH:MM')
  .describe('Local clock time in the chosen zone, HH:MM (24-hour)');

export type PlaceArg = z.infer<typeof Place>;

// ---------------------------------------------------------------------------
// Time zones (no dependency: Intl is enough)
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function zoneParts(ms: number, zone: string): Record<'y' | 'mo' | 'd' | 'h' | 'mi' | 's', number> {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(zone, f);
  }
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(new Date(ms))) if (part.type !== 'literal') p[part.type] = Number(part.value);
  return { y: p.year!, mo: p.month!, d: p.day!, h: p.hour!, mi: p.minute!, s: p.second! };
}

/** Offset of the zone from UTC at an instant, in minutes. */
export function offsetMinutes(ms: number, zone: string): number {
  const p = zoneParts(ms, zone);
  return Math.round((Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000) / 60_000);
}

/** Convert a local wall-clock time to an instant. `exact` is false inside a DST gap. */
export function localToUtc(date: string, time: string, zone: string): { ms: number; exact: boolean } {
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  const [h, mi] = time.split(':').map(Number) as [number, number];
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const first = guess - offsetMinutes(guess, zone) * 60_000;
  const ms = guess - offsetMinutes(first, zone) * 60_000;
  const p = zoneParts(ms, zone);
  return { ms, exact: p.d === d && p.h === h && p.mi === mi };
}

/** Sentence for the summary when a wall-clock time occurs twice (clocks go back); empty otherwise. */
export function repeatedHourNote(date: string, time: string, zone: string, usedMs: number): string {
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  const [h, mi] = time.split(':').map(Number) as [number, number];
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const offsets = new Set([offsetMinutes(guess - DAY_MS, zone), offsetMinutes(guess, zone), offsetMinutes(guess + DAY_MS, zone)]);
  const matches = [...offsets]
    .map((o) => guess - o * 60_000)
    .filter((ms) => {
      const p = zoneParts(ms, zone);
      return p.d === d && p.h === h && p.mi === mi;
    });
  if (new Set(matches).size < 2) return '';
  const which = usedMs === Math.min(...matches) ? 'first' : 'second';
  return `Note: ${time} happens twice on ${date} in ${zone} (clocks go back). The ${which} one, offset ${isoLocal(usedMs, zone).slice(19)} from UTC, was used.`;
}

const pad = (n: number, w = 2) => String(Math.abs(n)).padStart(w, '0');

/** ISO-8601 with the zone's own offset, e.g. 2024-06-21T04:43:09+01:00. */
export function isoLocal(ms: number, zone: string): string {
  const whole = Math.round(ms / 1000) * 1000;
  const p = zoneParts(whole, zone);
  const off = offsetMinutes(whole, zone);
  const sign = off < 0 ? '-' : '+';
  return `${pad(p.y, 4)}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}:${pad(p.s)}${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

export const hhmm = (iso: string) => iso.slice(11, 16);

/** "BST, UTC+01:00" for the header of a local-time summary. */
export function zoneLabel(ms: number, zone: string): string {
  const abbr = new Intl.DateTimeFormat('en-GB', { timeZone: zone, timeZoneName: 'short' }).formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value;
  const off = offsetMinutes(ms, zone);
  const utc = `UTC${off < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
  return abbr && abbr !== 'UTC' && !abbr.startsWith('GMT+') && !abbr.startsWith('GMT-') ? `${abbr}, ${utc}` : utc;
}

/** The local day [start, end) as instants. Lenient at a DST gap at midnight. */
export function dayWindow(date: string, zone: string): { startMs: number; endMs: number } {
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  const next = new Date(Date.UTC(y, mo - 1, d + 1)).toISOString().slice(0, 10);
  return { startMs: localToUtc(date, '00:00', zone).ms, endMs: localToUtc(next, '00:00', zone).ms };
}

/** Resolve a chosen local date and time, refusing a time that does not exist in the zone. */
export function resolveLocal(date: string, time: string, zone: string): number {
  const { ms, exact } = localToUtc(date, time, zone);
  if (!exact) {
    throw new OrganFailure({
      state: 'invalid_arguments',
      message: `${date} ${time} does not exist in ${zone} (clocks skip forward then).`,
      nextStep: 'Pick a time a little earlier or later.',
    });
  }
  return ms;
}

// ---------------------------------------------------------------------------
// Bodies and geometry
// ---------------------------------------------------------------------------

export const BODIES = ['Sun', 'Moon', 'Mercury', 'Venus', 'Mars', 'Jupiter', 'Saturn', 'Uranus', 'Neptune'] as const;
export type BodyName = (typeof BODIES)[number];

export const observer = (p: PlaceArg) => new Astronomy.Observer(p.latitudeDeg, p.longitudeDeg, p.elevationM);
export const placeLabel = (p: PlaceArg) => p.name ?? `${p.latitudeDeg.toFixed(2)}°, ${p.longitudeDeg.toFixed(2)}°`;
export const round = (x: number, places = 2) => Math.round(x * 10 ** places) / 10 ** places;

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = (azimuthDeg: number) => COMPASS[Math.round(azimuthDeg / 22.5) % 16]!;

export function altitudeOf(name: BodyName, ms: number, obs: Astronomy.Observer): number {
  const body = Astronomy.Body[name];
  const t = new Astronomy.AstroTime(new Date(ms));
  const eq = Astronomy.Equator(body, t, obs, true, true);
  return Astronomy.Horizon(t, obs, eq.ra, eq.dec, 'normal').altitude;
}

export interface BodyState {
  body: BodyName;
  altitudeDeg: number;
  azimuthDeg: number;
  compass: string;
  aboveHorizon: boolean;
  /** Geocentric, tropical, true equinox of date, degrees 0-360. */
  eclipticLongitudeDeg: number;
  magnitude: number;
}

export function bodyState(name: BodyName, ms: number, obs: Astronomy.Observer): BodyState {
  const body = Astronomy.Body[name];
  const t = new Astronomy.AstroTime(new Date(ms));
  const eq = Astronomy.Equator(body, t, obs, true, true);
  const hor = Astronomy.Horizon(t, obs, eq.ra, eq.dec, 'normal');
  const ecl = Astronomy.SphereFromVector(Astronomy.RotateVector(Astronomy.Rotation_EQJ_ECT(t), Astronomy.GeoVector(body, t, true)));
  return {
    body: name,
    altitudeDeg: round(hor.altitude),
    azimuthDeg: round(hor.azimuth),
    compass: compass(hor.azimuth),
    aboveHorizon: hor.altitude > 0,
    eclipticLongitudeDeg: round(ecl.lon),
    magnitude: round(Astronomy.Illumination(body, t).mag, 1),
  };
}

export function sunCondition(altitudeDeg: number): 'daylight' | 'civil twilight' | 'nautical twilight' | 'astronomical twilight' | 'night' {
  // Altitudes already include refraction, so the Sun's centre is at about -0.27 degrees when its
  // upper edge meets the horizon (sunrise and sunset). Use that so "daylight" matches sky.events.
  if (altitudeDeg >= -0.27) return 'daylight';
  if (altitudeDeg >= -6) return 'civil twilight';
  if (altitudeDeg >= -12) return 'nautical twilight';
  if (altitudeDeg >= -18) return 'astronomical twilight';
  return 'night';
}

// ---------------------------------------------------------------------------
// Moon phase
// ---------------------------------------------------------------------------

/** Angle 0-360 degrees: 0 new, 90 first quarter, 180 full, 270 last quarter. */
export function phaseName(angleDeg: number): string {
  const principal: [number, string][] = [
    [0, 'New Moon'],
    [90, 'First Quarter'],
    [180, 'Full Moon'],
    [270, 'Last Quarter'],
    [360, 'New Moon'],
  ];
  // Within 6 degrees (about 12 hours) of an exact phase, call it by that phase.
  for (const [a, n] of principal) if (Math.abs(angleDeg - a) <= 6) return n;
  if (angleDeg < 90) return 'Waxing Crescent';
  if (angleDeg < 180) return 'Waxing Gibbous';
  if (angleDeg < 270) return 'Waning Gibbous';
  return 'Waning Crescent';
}

export interface MoonState {
  name: string;
  angleDeg: number;
  illuminationPct: number;
  waxing: boolean;
  next: { phase: string; at: string; localTime: string }[];
}

const QUARTER_NAMES = ['New Moon', 'First Quarter', 'Full Moon', 'Last Quarter'];

export function moonState(ms: number, zone: string): MoonState {
  const t = new Astronomy.AstroTime(new Date(ms));
  const angle = Astronomy.MoonPhase(t);
  const next: MoonState['next'] = [];
  let q = Astronomy.SearchMoonQuarter(t);
  for (let i = 0; i < 4; i++) {
    const at = isoLocal(q.time.date.getTime(), zone);
    next.push({ phase: QUARTER_NAMES[q.quarter]!, at, localTime: `${at.slice(0, 10)} ${hhmm(at)}` });
    q = Astronomy.NextMoonQuarter(q);
  }
  return {
    name: phaseName(angle),
    angleDeg: round(angle),
    illuminationPct: round(Astronomy.Illumination(Astronomy.Body.Moon, t).phase_fraction * 100, 1),
    waxing: angle < 180,
    next,
  };
}

// ---------------------------------------------------------------------------
// Rise, set, twilight for one local day
// ---------------------------------------------------------------------------

export type EventKind =
  | 'rise'
  | 'set'
  | 'culmination'
  | 'civil_dawn'
  | 'nautical_dawn'
  | 'astronomical_dawn'
  | 'civil_dusk'
  | 'nautical_dusk'
  | 'astronomical_dusk';

export interface DayEvent {
  body: BodyName;
  kind: EventKind;
  /** Local ISO time with offset, or null when the event does not occur this local day. */
  at: string | null;
  localTime: string | null;
  altitudeDeg?: number;
  /** Why there is no event, in plain words. */
  note?: string;
}

const TWILIGHT: { kind: EventKind; altitude: number; label: string; rising: boolean }[] = [
  { kind: 'astronomical_dawn', altitude: -18, label: 'astronomical dawn', rising: true },
  { kind: 'nautical_dawn', altitude: -12, label: 'nautical dawn', rising: true },
  { kind: 'civil_dawn', altitude: -6, label: 'civil dawn', rising: true },
  { kind: 'civil_dusk', altitude: -6, label: 'civil dusk', rising: false },
  { kind: 'nautical_dusk', altitude: -12, label: 'nautical dusk', rising: false },
  { kind: 'astronomical_dusk', altitude: -18, label: 'astronomical dusk', rising: false },
];

function eventsBetween(search: (from: Date, limitDays: number) => Astronomy.AstroTime | null, startMs: number, endMs: number): number[] {
  const out: number[] = [];
  let from = startMs - 1000;
  for (let i = 0; i < 4; i++) {
    const t = search(new Date(from), (endMs - from) / DAY_MS);
    if (!t) break;
    const ms = t.date.getTime();
    if (ms >= endMs) break;
    out.push(ms);
    from = ms + 1000;
  }
  return out;
}

/** Altitude range over the window, sampled every 10 minutes. Only used to explain a missing event. */
function altitudeRange(name: BodyName, obs: Astronomy.Observer, startMs: number, endMs: number): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (let ms = startMs; ms <= endMs; ms += 600_000) {
    const a = altitudeOf(name, ms, obs);
    min = Math.min(min, a);
    max = Math.max(max, a);
  }
  return { min: round(min, 1), max: round(max, 1) };
}

export interface DayResult {
  events: DayEvent[];
  /** Plain statement about the Sun when it never sets or never rises on this local day. */
  sunCondition: 'normal' | 'midnight_sun' | 'polar_night';
  /** Sun altitude range over the local day in degrees, when the Sun was asked for. */
  sunRange?: { min: number; max: number };
}

export function dayEvents(names: BodyName[], obs: Astronomy.Observer, zone: string, startMs: number, endMs: number): DayResult {
  const events: DayEvent[] = [];
  const range = new Map<BodyName, { min: number; max: number }>();
  const rangeOf = (n: BodyName) => {
    let r = range.get(n);
    if (!r) range.set(n, (r = altitudeRange(n, obs, startMs, endMs)));
    return r;
  };
  const stamp = (ms: number) => {
    const at = isoLocal(ms, zone);
    return { at, localTime: hhmm(at) };
  };
  let sunCondition: DayResult['sunCondition'] = 'normal';

  for (const name of names) {
    const body = Astronomy.Body[name];
    const sides = ([['rise', 1], ['set', -1]] as const).map(([kind, dir]) => ({
      kind,
      found: eventsBetween((from, limit) => Astronomy.SearchRiseSet(body, obs, dir, from, limit), startMs, endMs),
    }));
    // No rise and no set at all means the body stays on one side of the horizon the whole day.
    // The engine found no crossing, so the side is whichever the altitude samples sit on (no cutoff
    // guess: refraction and the Sun's radius put the engine's crossing near -0.27 degrees).
    const allDay = sides.every((s) => s.found.length === 0);
    for (const { kind, found } of sides) {
      for (const ms of found) events.push({ body: name, kind, ...stamp(ms) });
      if (found.length > 0) continue;
      const r = rangeOf(name);
      let note: string;
      if (allDay && r.min + r.max < 0) {
        note = `${name} stays below the horizon all day (highest ${r.max}°), so it does not ${kind}.`;
        if (name === 'Sun') sunCondition = 'polar_night';
      } else if (allDay) {
        note = `${name} stays above the horizon all day (lowest ${r.min}°), so it does not ${kind}.`;
        if (name === 'Sun') sunCondition = 'midnight_sun';
      } else {
        // The other crossing happens today, so this one falls on the day before or after.
        note = `No ${name} ${kind} falls inside this local day (altitude runs ${r.min}° to ${r.max}°); it happens on the day before or after.`;
      }
      events.push({ body: name, kind, at: null, localTime: null, note });
    }
    const transits = eventsBetween((from, limit) => {
      const h = Astronomy.SearchHourAngle(body, obs, 0, from);
      return h.time.date.getTime() - from.getTime() <= limit * DAY_MS ? h.time : null;
    }, startMs, endMs);
    for (const ms of transits) events.push({ body: name, kind: 'culmination', altitudeDeg: round(altitudeOf(name, ms, obs), 1), ...stamp(ms) });
  }

  if (names.includes('Sun')) {
    const sunRange = rangeOf('Sun');
    for (const tw of TWILIGHT) {
      const found = eventsBetween(
        (from, limit) => Astronomy.SearchAltitude(Astronomy.Body.Sun, obs, tw.rising ? 1 : -1, from, limit, tw.altitude),
        startMs,
        endMs,
      );
      for (const ms of found) events.push({ body: 'Sun', kind: tw.kind, ...stamp(ms) });
      if (found.length === 0) {
        let note: string;
        if (sunRange.max < tw.altitude) note = `The Sun never climbs above ${tw.altitude}° today (highest ${sunRange.max}°), so there is no ${tw.label}.`;
        else if (sunRange.min > tw.altitude) note = `The Sun never drops below ${tw.altitude}° today (lowest ${sunRange.min}°), so there is no ${tw.label}.`;
        else note = `No ${tw.label} falls inside this local day; it happens on the day before or after.`;
        events.push({ body: 'Sun', kind: tw.kind, at: null, localTime: null, note });
      }
    }
  }

  events.sort((a, b) => (a.at ?? '9').localeCompare(b.at ?? '9') || a.body.localeCompare(b.body));
  return { events, sunCondition, sunRange: names.includes('Sun') ? rangeOf('Sun') : undefined };
}

// ---------------------------------------------------------------------------
// Provenance and artifacts
// ---------------------------------------------------------------------------

export function skyProvenance(ctx: OrganContext, asOfMs: number): Provenance {
  return {
    source: { name: 'Astronomy Engine', url: 'https://github.com/cosinekitty/astronomy', upstreamId: 'astronomy-engine' },
    retrievedAt: ctx.now().toISOString(),
    asOf: new Date(asOfMs).toISOString(),
    rights: {
      status: 'licensed',
      license: 'MIT',
      licenseUrl: 'https://opensource.org/license/mit',
      credit: 'Computed here with Astronomy Engine by Don Cross (MIT license).',
    },
    sensitivity: 'public',
    dataOrigin: 'public',
    execution: 'local',
    note: 'Calculated sky only. Weather and cloud are not considered.',
  };
}

export type SkyArtifact = Extract<Artifact, { kind: 'sky' }>;
