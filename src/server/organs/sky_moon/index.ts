import { z } from 'zod';
import type { Organ } from '../../../shared/contracts';
import { LocalTime, WhereWhen, bodyState, compass, isoLocal, moonState, observer, placeLabel, repeatedHourNote, resolveLocal, skyProvenance, zoneLabel, type SkyArtifact } from '../sky/lib';

/**
 * sky.moon: Moon phase and illuminated fraction at a chosen place, date, local
 * time and IANA zone, with where the Moon is and the next four quarter phases.
 * Pure local computation (Astronomy Engine).
 */

const Args = z.object({ ...WhereWhen, time: LocalTime });

const Content = z.object({
  place: z.string(),
  zone: z.string(),
  at: z.string(),
  phase: z.object({
    name: z.string(),
    /** 0 new, 90 first quarter, 180 full, 270 last quarter. */
    angleDeg: z.number(),
    illuminationPct: z.number(),
    waxing: z.boolean(),
  }),
  moon: z.object({ altitudeDeg: z.number(), azimuthDeg: z.number(), compass: z.string(), aboveHorizon: z.boolean() }),
  next: z.array(z.object({ phase: z.string(), at: z.string(), localTime: z.string() })),
  summary: z.string(),
});

const moon: Organ<z.infer<typeof Args>, z.infer<typeof Content>> = {
  name: 'sky.moon',
  title: 'Moon phase',
  description: 'Moon phase name, illuminated percentage and next quarter phases for a chosen place, date, local time and IANA zone.',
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
    const phase = moonState(ms, args.zone);
    const pos = bodyState('Moon', ms, obs);
    const at = isoLocal(ms, args.zone);
    const label = placeLabel(args.place);
    const repeat = repeatedHourNote(args.date, args.time, args.zone, ms);

    const summary =
      `Moon over ${label} on ${args.date} at ${args.time} local time (${args.zone}, ${zoneLabel(ms, args.zone)}): ${phase.name}, ` +
      `${phase.illuminationPct}% of the disc lit (${phase.waxing ? 'waxing' : 'waning'}; phase angle ${phase.angleDeg}° where 0° is new and 180° is full). ` +
      `It is ${pos.aboveHorizon ? 'above' : 'below'} the horizon at altitude ${pos.altitudeDeg}°, azimuth ${pos.azimuthDeg}° (${pos.compass}). ` +
      `Next phases in local time: ${phase.next.map((n) => `${n.phase} ${n.localTime}`).join('; ')}.` +
      (repeat ? ` ${repeat}` : '');

    const artifact: SkyArtifact = {
      id: 'sky-moon',
      kind: 'sky',
      title: `Moon over ${label}, ${args.date}: ${phase.name}`,
      payload: {
        place: { name: args.place.name, latitudeDeg: args.place.latitudeDeg, longitudeDeg: args.place.longitudeDeg },
        zone: args.zone,
        at,
        bodies: [{ body: 'Moon', altitudeDeg: pos.altitudeDeg, azimuthDeg: pos.azimuthDeg, magnitude: pos.magnitude }],
        events: [],
        moonPhase: { name: phase.name, illuminationPct: phase.illuminationPct, angleDeg: phase.angleDeg },
        summary,
      },
      provenance: skyProvenance(ctx, ms),
    };
    return {
      content: {
        place: label,
        zone: args.zone,
        at,
        phase: { name: phase.name, angleDeg: phase.angleDeg, illuminationPct: phase.illuminationPct, waxing: phase.waxing },
        moon: { altitudeDeg: pos.altitudeDeg, azimuthDeg: pos.azimuthDeg, compass: compass(pos.azimuthDeg), aboveHorizon: pos.aboveHorizon },
        next: phase.next,
        summary,
      },
      artifacts: [artifact],
      provenance: artifact.provenance,
    };
  },
};

export default moon;
