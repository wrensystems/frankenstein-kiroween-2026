import { z } from 'zod';
import type { Organ } from '../../../shared/contracts';
import { BODIES, WhereWhen, dayEvents, dayWindow, isoLocal, observer, placeLabel, skyProvenance, zoneLabel, type DayEvent, type SkyArtifact } from '../sky/lib';

/**
 * sky.events: rise, set, culmination and twilight times for one local calendar
 * day at a chosen place and IANA zone. When an event does not occur (midnight
 * sun, polar night, no dusk) the result says so in words instead of failing.
 * Pure local computation (Astronomy Engine).
 */

const Args = z.object({
  ...WhereWhen,
  bodies: z.array(z.enum(BODIES)).min(1).max(9).default(['Sun', 'Moon']).describe('Which bodies to give rise and set times for'),
});

const Content = z.object({
  place: z.string(),
  zone: z.string(),
  date: z.string(),
  dayStart: z.string(),
  dayEnd: z.string(),
  sunCondition: z.enum(['normal', 'midnight_sun', 'polar_night']),
  events: z.array(
    z.object({
      body: z.string(),
      kind: z.enum(['rise', 'set', 'culmination', 'civil_dawn', 'nautical_dawn', 'astronomical_dawn', 'civil_dusk', 'nautical_dusk', 'astronomical_dusk']),
      at: z.string().nullable(),
      localTime: z.string().nullable(),
      altitudeDeg: z.number().optional(),
      note: z.string().optional(),
    }),
  ),
  summary: z.string(),
});

const WORDS: Record<DayEvent['kind'], string> = {
  rise: 'rise',
  set: 'set',
  culmination: 'highest point',
  civil_dawn: 'civil dawn',
  nautical_dawn: 'nautical dawn',
  astronomical_dawn: 'astronomical dawn',
  civil_dusk: 'civil dusk',
  nautical_dusk: 'nautical dusk',
  astronomical_dusk: 'astronomical dusk',
};

/** The sky payload has one `dawn` kind: it carries civil dawn. The other dawns stay in the content and summary. */
const PAYLOAD_KIND: Partial<Record<DayEvent['kind'], 'rise' | 'set' | 'culmination' | 'dawn' | 'civil_dusk' | 'nautical_dusk' | 'astronomical_dusk'>> = {
  rise: 'rise',
  set: 'set',
  culmination: 'culmination',
  civil_dawn: 'dawn',
  civil_dusk: 'civil_dusk',
  nautical_dusk: 'nautical_dusk',
  astronomical_dusk: 'astronomical_dusk',
};

const events: Organ<z.infer<typeof Args>, z.infer<typeof Content>> = {
  name: 'sky.events',
  title: 'Rise, set and twilight',
  description:
    'Rise, set, highest point and twilight times for one local day at a chosen place and IANA zone. Says plainly when an event does not happen (midnight sun, polar night).',
  effect: 'compute',
  args: Args,
  result: Content,
  allowedTargets: [],
  requiredGrants: [],
  dataClasses: [],
  timeoutMs: 8000,
  artifactKinds: ['sky'],
  connection: () => ({ state: 'ready' }),

  async run(args, ctx) {
    const { startMs, endMs } = dayWindow(args.date, args.zone);
    const obs = observer(args.place);
    const names = [...new Set(args.bodies)];
    const day = dayEvents(names, obs, args.zone, startMs, endMs);
    const label = placeLabel(args.place);
    const noon = (startMs + endMs) / 2;

    const lines: string[] = [];
    for (const name of names) {
      const own = day.events.filter((e) => e.body === name && e.at && e.kind !== 'culmination' && !e.kind.includes('dawn') && !e.kind.includes('dusk'));
      const times = own.map((e) => `${WORDS[e.kind]} ${e.localTime}`);
      const high = day.events.find((e) => e.body === name && e.kind === 'culmination');
      if (high) times.push(`highest ${high.altitudeDeg}° at ${high.localTime}`);
      lines.push(`${name}: ${times.length ? times.join(', ') : 'no rise, set or highest point inside this local day'}.`);
    }
    const twilight = day.events.filter((e) => e.kind.includes('dawn') || e.kind.includes('dusk')).map((e) => (e.at ? `${WORDS[e.kind]} ${e.localTime}` : null)).filter(Boolean);
    if (twilight.length) lines.push(`Sun twilight: ${twilight.join(', ')}.`);
    const range = day.sunRange ? ` (altitude ${day.sunRange.min}° to ${day.sunRange.max}°)` : '';
    // In midnight sun every Sun gap is explained by one sentence; in polar night the rise and set gaps are.
    const missing = day.events
      .filter((e) => e.at === null && e.note)
      .filter((e) => !(e.body === 'Sun' && (day.sunCondition === 'midnight_sun' || (day.sunCondition === 'polar_night' && (e.kind === 'rise' || e.kind === 'set')))))
      .map((e) => e.note!);
    const conditionText =
      day.sunCondition === 'midnight_sun'
        ? `Midnight sun: the Sun stays above the horizon all day${range}, so it neither rises nor sets and there is no dawn or dusk. `
        : day.sunCondition === 'polar_night'
          ? `Polar night: the Sun stays below the horizon all day${range}, so it neither rises nor sets. `
          : '';
    const summary =
      `Events for ${label} on ${args.date}. Times are local clock time in ${args.zone} (${zoneLabel(noon, args.zone)}), 24-hour. ` +
      conditionText +
      lines.join(' ') +
      (missing.length ? ` Not happening today: ${missing.join(' ')}` : '') +
      ' Civil, nautical and astronomical twilight start and end with the Sun 6°, 12° and 18° below the horizon. Calculated only: weather and cloud are not considered.';

    const payloadEvents = day.events.flatMap((e) => {
      const kind = PAYLOAD_KIND[e.kind];
      return kind ? [{ body: e.body, kind, at: e.at }] : [];
    });
    const dayStart = isoLocal(startMs, args.zone);
    const artifact: SkyArtifact = {
      id: 'sky-events',
      kind: 'sky',
      title: `Rise, set and twilight at ${label}, ${args.date}`,
      payload: {
        place: { name: args.place.name, latitudeDeg: args.place.latitudeDeg, longitudeDeg: args.place.longitudeDeg },
        zone: args.zone,
        at: dayStart,
        bodies: [],
        events: payloadEvents,
        summary,
      },
      provenance: skyProvenance(ctx, startMs),
    };
    return {
      content: { place: label, zone: args.zone, date: args.date, dayStart, dayEnd: isoLocal(endMs, args.zone), sunCondition: day.sunCondition, events: day.events, summary },
      artifacts: [artifact],
      provenance: artifact.provenance,
    };
  },
};

export default events;
