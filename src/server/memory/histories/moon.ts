import * as Astronomy from 'astronomy-engine';

/** Moon illumination from Astronomy Engine for an instant: a real local computation, so the claim is `computed`. */
export function moonLine(label: string, iso: string): string {
  const pct = Math.round(Astronomy.Illumination(Astronomy.Body.Moon, new Date(iso)).phase_fraction * 100);
  return `The Moon was about ${pct}% lit ${label} (computed with Astronomy Engine for ${iso}).`;
}
