/** Pure chart geometry for the sky renderer. No DOM, so tests can run it in node. */

const rad = (deg: number) => (deg * Math.PI) / 180;

/**
 * Polar sky chart: straight overhead (altitude 90°) at the centre, the horizon
 * (altitude 0°) on the rim, north at the top, east on the left, as when you lie
 * on your back and look up. Cardinal letters on the chart say so.
 */
export function polarPoint(altitudeDeg: number, azimuthDeg: number, radius: number, cx = 0, cy = 0): { x: number; y: number } {
  const r = (radius * (90 - altitudeDeg)) / 90;
  const q = (v: number) => Math.round(v * 100) / 100 + 0; // two decimals, never -0
  return { x: q(cx - r * Math.sin(rad(azimuthDeg))), y: q(cy - r * Math.cos(rad(azimuthDeg))) };
}

export const COMPASS_POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compassOf = (azimuthDeg: number) => COMPASS_POINTS[Math.round((((azimuthDeg % 360) + 360) % 360) / 22.5) % 16]!;

/**
 * SVG path (centred on 0,0) for the lit part of the Moon. `angleDeg` is the
 * Moon phase angle: 0 new, 90 first quarter, 180 full, 270 last quarter.
 * Waxing phases are lit on the right in the northern hemisphere. Mirror the
 * path (scale(-1,1)) for waning phases or for southern observers.
 */
export function moonLitPath(angleDeg: number, r: number): string {
  const a = ((angleDeg % 360) + 360) % 360;
  const folded = a <= 180 ? a : 360 - a;
  const rx = Math.abs(Math.cos(rad(folded))) * r;
  const bulgeLeft = folded >= 90 ? 1 : 0;
  return `M 0 ${-r} A ${r} ${r} 0 0 1 0 ${r} A ${rx.toFixed(3)} ${r} 0 0 ${bulgeLeft} 0 ${-r} Z`;
}

/** Waxing is lit on the right as seen from the northern hemisphere. */
export function moonMirrored(angleDeg: number, latitudeDeg: number): boolean {
  const waxing = ((angleDeg % 360) + 360) % 360 <= 180;
  return waxing === latitudeDeg < 0;
}

/** Hours since local midnight (0-24) read straight from a local ISO string. */
export function localHours(iso: string): number {
  const h = Number(iso.slice(11, 13));
  const m = Number(iso.slice(14, 16));
  const s = Number(iso.slice(17, 19) || 0);
  return h + m / 60 + s / 3600;
}

export const localClock = (iso: string) => iso.slice(11, 16);
export const localDate = (iso: string) => iso.slice(0, 10);
/** "+01:00" becomes "UTC+01:00"; "Z" becomes "UTC". */
export const utcOffsetOf = (iso: string) => (iso.endsWith('Z') ? 'UTC' : `UTC${iso.slice(19)}`);

export const EVENT_LABEL: Record<string, string> = {
  rise: 'Rise',
  set: 'Set',
  culmination: 'Highest point',
  dawn: 'Civil dawn',
  civil_dusk: 'Civil dusk',
  nautical_dusk: 'Nautical dusk',
  astronomical_dusk: 'Astronomical dusk',
};
