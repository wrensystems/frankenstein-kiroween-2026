import { z } from 'zod';
import type { Organ } from '../../../shared/contracts';
import { BODIES, LocalTime, WhereWhen, bodyState, compass, isoLocal, observer, placeLabel, repeatedHourNote, resolveLocal, skyProvenance, sunCondition, zoneLabel, type SkyArtifact } from './lib';

/**
 * sky.position: where the Sun, Moon and planets are for a chosen place, date,
 * local time and IANA zone. Altitude and azimuth in degrees (azimuth from true
 * north, clockwise), plus geocentric tropical ecliptic longitude of date.
 * Pure local computation (Astronomy Engine); weather is not considered.
 */

const Args = z.object({ ...WhereWhen, time: LocalTime });

const Content = z.object({
  place: z.string(),
  zone: z.string(),
  /** Local ISO time with the zone's offset. */
  at: z.string(),
  bodies: z.array(
    z.object({
      body: z.string(),
      altitudeDeg: z.number(),
      azimuthDeg: z.number(),
      compass: z.string(),
      aboveHorizon: z.boolean(),
      eclipticLongitudeDeg: z.number(),
      magnitude: z.number(),
    }),
  ),
  sunCondition: z.string(),
  units: z.string(),
  summary: z.string(),
});

const sky: Organ<z.infer<typeof Args>, z.infer<typeof Content>> = {
  name: 'sky.position',
  title: 'Sky position',
  description:
    'Altitude, azimuth and ecliptic longitude of the Sun, Moon and planets for a chosen place, date, local time and IANA zone. Calculated geometry only, no weather.',
  effect: 'compute',
  args: Args,
  result: Content,
  allowedTargets: [],
  requiredGrants: [],
  dataClasses: [],
  timeoutMs: 5000,
  artifactKinds: ['sky'],
  connection: () => ({ state: 'ready' }),

  async run(args, ctx) {
    const ms = resolveLocal(args.date, args.time, args.zone);
    const obs = observer(args.place);
    const bodies = BODIES.map((b) => bodyState(b, ms, obs));
    const at = isoLocal(ms, args.zone);
    const label = placeLabel(args.place);
    const repeat = repeatedHourNote(args.date, args.time, args.zone, ms);
    const sun = bodies.find((b) => b.body === 'Sun')!;
    const condition = sunCondition(sun.altitudeDeg);

    const up = bodies.filter((b) => b.aboveHorizon && b.body !== 'Sun');
    const lines = bodies.map(
      (b) =>
        `${b.body}: ${b.aboveHorizon ? 'above' : 'below'} the horizon, altitude ${b.altitudeDeg}°, azimuth ${b.azimuthDeg}° (${compass(b.azimuthDeg)}), ecliptic longitude ${b.eclipticLongitudeDeg}°.`,
    );
    const summary =
      `Sky over ${label} on ${args.date} at ${args.time} local time (${args.zone}, ${zoneLabel(ms, args.zone)}). ` +
      `The Sun is at ${sun.altitudeDeg}°: ${condition}. ` +
      (up.length ? `Above the horizon besides the Sun: ${up.map((b) => b.body).join(', ')}. ` : 'No Moon or planet is above the horizon. ') +
      `Altitude is degrees above the horizon (0° horizon, 90° straight up). Azimuth is degrees clockwise from true north (90° east, 180° south, 270° west). ` +
      `Ecliptic longitude is geocentric, tropical, of date. Calculated only: weather and cloud are not considered. ` +
      (repeat ? `${repeat} ` : '') +
      lines.join(' ');

    const artifact: SkyArtifact = {
      id: 'sky-position',
      kind: 'sky',
      title: `Sky over ${label}, ${args.date} ${args.time}`,
      payload: {
        place: { name: args.place.name, latitudeDeg: args.place.latitudeDeg, longitudeDeg: args.place.longitudeDeg },
        zone: args.zone,
        at,
        bodies: bodies.map((b) => ({ body: b.body, altitudeDeg: b.altitudeDeg, azimuthDeg: b.azimuthDeg, magnitude: b.magnitude })),
        events: [],
        summary,
      },
      provenance: skyProvenance(ctx, ms),
    };
    return {
      content: {
        place: label,
        zone: args.zone,
        at,
        bodies,
        sunCondition: condition,
        units: 'degrees; altitude above horizon, azimuth clockwise from true north, ecliptic longitude geocentric tropical of date',
        summary,
      },
      artifacts: [artifact],
      provenance: artifact.provenance,
    };
  },
};

export default sky;
