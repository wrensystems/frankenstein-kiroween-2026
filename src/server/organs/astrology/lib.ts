import * as Astronomy from 'astronomy-engine';
import { dayWindow, isoLocal, repeatedHourNote, resolveLocal, round, type PlaceArg } from '../sky/lib';

/**
 * Geocentric tropical astrology from Astronomy Engine. Everything here is local
 * computation. The geometry is real; what it means is a human tradition, so
 * callers label every result symbolic.
 *
 * Convention (stated to the person in every result): apparent geocentric
 * ecliptic longitude of the true equinox of date, 0 degrees at the March
 * equinox, signs in 30-degree steps. Same formula as sky.position.
 */

export const SIGNS = ['Aries', 'Taurus', 'Gemini', 'Cancer', 'Leo', 'Virgo', 'Libra', 'Scorpio', 'Sagittarius', 'Capricorn', 'Aquarius', 'Pisces'] as const;

export const PLACEMENT_BODIES = ['Sun', 'Moon', 'Mercury', 'Venus', 'Mars', 'Jupiter', 'Saturn', 'Uranus', 'Neptune', 'Pluto'] as const;
export type PlacementBody = (typeof PLACEMENT_BODIES)[number];

/** Beyond this latitude the ecliptic can lie along the horizon, so "the rising sign" stops being a stable idea. */
export const ASCENDANT_MAX_LATITUDE_DEG = 66.5;

const RAD = Math.PI / 180;
const norm360 = (x: number) => ((x % 360) + 360) % 360;

/** Geocentric apparent position on the true ecliptic of date: longitude 0 to 360, latitude -90 to 90, degrees. */
export function eclipticPosition(body: PlacementBody, ms: number): { lon: number; lat: number } {
  const t = new Astronomy.AstroTime(new Date(ms));
  const v = Astronomy.RotateVector(Astronomy.Rotation_EQJ_ECT(t), Astronomy.GeoVector(Astronomy.Body[body], t, true));
  return Astronomy.SphereFromVector(v);
}

/** Raw geocentric ecliptic longitude of date, degrees 0 to 360. */
export const eclipticLongitude = (body: PlacementBody, ms: number): number => eclipticPosition(body, ms).lon;

/** Sign for a longitude. Rounds to 0.01 degree first so 359.999 reads 0 Aries, never "30 Pisces". */
export function signOf(longitudeDeg: number): { longitudeDeg: number; sign: (typeof SIGNS)[number]; degreeInSign: number } {
  const lon = norm360(round(longitudeDeg));
  const index = Math.floor(lon / 30);
  return { longitudeDeg: lon, sign: SIGNS[index]!, degreeInSign: round(lon - index * 30) };
}

/** Ecliptic longitude rising on the eastern horizon for a place and instant. */
export function ascendantLongitude(ms: number, latitudeDeg: number, longitudeDeg: number): number {
  const t = new Astronomy.AstroTime(new Date(ms));
  const ramc = (Astronomy.SiderealTime(t) * 15 + longitudeDeg) * RAD;
  const eps = Astronomy.e_tilt(t).tobl * RAD;
  const asc = Math.atan2(Math.cos(ramc), -(Math.sin(ramc) * Math.cos(eps) + Math.tan(latitudeDeg * RAD) * Math.sin(eps)));
  return norm360(asc / RAD);
}

export interface Placement {
  body: string;
  /** exact: time known. sign_only: time unknown but the whole local day is in one sign. cusp_day: the sign changes during the day. */
  status: 'exact' | 'sign_only' | 'cusp_day';
  sign: string | null;
  longitudeDeg: number | null;
  /** Distance above (+) or below (-) the ecliptic, degrees. Null when the time is unknown; the ascendant lies on the ecliptic (0). */
  latitudeDeg: number | null;
  degreeInSign: number | null;
  note?: string;
}

export interface Omitted {
  body: string;
  reason: string;
}

export interface Moment {
  /** Set when the local time happens twice that day (clocks go back) and which one was used. */
  note?: string;
  /** Local ISO time with offset, or null when the time is unknown. */
  at: string | null;
  /** The instant the positions refer to (local midnight when the time is unknown). */
  asOfMs: number;
  timeKnown: boolean;
  placements: Placement[];
  omitted: Omitted[];
}

const fmt = (longitudeDeg: number) => {
  const s = signOf(longitudeDeg);
  return `${Math.floor(s.degreeInSign)}°${String(Math.round((s.degreeInSign % 1) * 60)).padStart(2, '0')}′ ${s.sign}`;
};
export { fmt as formatPosition };

/**
 * Placements for a local date and an optional local time. With a time: exact
 * longitudes for every body, and the ascendant when a place is given and the
 * latitude allows it. Without: the Moon and ascendant are omitted (they move too
 * fast), and each other body gets a sign only if it stays in one sign all local day.
 * `place` undefined means no ascendant is wanted (the transit sky).
 */
export function placementsAt(date: string, time: string | undefined, zone: string, place: PlaceArg | undefined): Moment {
  if (time) {
    const ms = resolveLocal(date, time, zone);
    const placements: Placement[] = PLACEMENT_BODIES.map((body) => {
      const pos = eclipticPosition(body, ms);
      const s = signOf(pos.lon);
      return { body, status: 'exact', sign: s.sign, longitudeDeg: s.longitudeDeg, latitudeDeg: round(pos.lat), degreeInSign: s.degreeInSign };
    });
    const omitted: Omitted[] = [];
    if (!place) {
      // Not asked for (transit sky): no ascendant and nothing to explain.
    } else if (Math.abs(place.latitudeDeg) > ASCENDANT_MAX_LATITUDE_DEG)
      omitted.push({ body: 'Ascendant', reason: `Latitude ${place.latitudeDeg}° is beyond ${ASCENDANT_MAX_LATITUDE_DEG}°, where the rising sign is not stable. The planets above do not depend on place.` });
    else {
      const s = signOf(ascendantLongitude(ms, place.latitudeDeg, place.longitudeDeg));
      placements.push({ body: 'Ascendant', status: 'exact', sign: s.sign, longitudeDeg: s.longitudeDeg, latitudeDeg: 0, degreeInSign: s.degreeInSign, note: 'Depends on exact time and place.' });
    }
    const note = repeatedHourNote(date, time, zone, ms);
    return { at: isoLocal(ms, zone), asOfMs: ms, timeKnown: true, placements, omitted, ...(note ? { note } : {}) };
  }

  const { startMs, endMs } = dayWindow(date, zone);
  // shortcut: sampled every 3 hours, so a planet that crosses a sign line and returns within one gap (a station
  // right at a sign edge) reads as sign_only. Upgrade to a root search on the longitude if that ever matters.
  const samples = Array.from({ length: 9 }, (_, i) => startMs + ((endMs - startMs) * i) / 8);
  const placements: Placement[] = PLACEMENT_BODIES.filter((b) => b !== 'Moon').map((body) => {
    const signs = samples.map((ms) => signOf(eclipticLongitude(body, ms)).sign);
    const distinct = [...new Set(signs)];
    if (distinct.length === 1) return { body, status: 'sign_only', sign: distinct[0]!, longitudeDeg: null, latitudeDeg: null, degreeInSign: null };
    return {
      body,
      status: 'cusp_day',
      sign: null,
      longitudeDeg: null,
      latitudeDeg: null,
      degreeInSign: null,
      note: `Changes sign on this day (${distinct.join(' to ')}). The sign depends on the time.`,
    };
  });
  return {
    at: null,
    asOfMs: startMs,
    timeKnown: false,
    placements,
    omitted: [
      { body: 'Moon', reason: 'Time is unknown. The Moon changes sign about every two and a half days, so a date alone can leave it in either of two signs.' },
      ...(place ? [{ body: 'Ascendant', reason: 'Time is unknown. The rising sign changes about every two hours.' }] : []),
    ],
  };
}
