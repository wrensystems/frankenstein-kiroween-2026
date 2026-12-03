import { z } from 'zod';
import type { Artifact, Organ } from '../../../shared/contracts';
import { LocalTime, Place, WhereWhen, placeLabel, zoneLabel } from '../sky/lib';
import { SIGNS, formatPosition, placementsAt, type Moment, type Placement } from './lib';
import { SYMBOLIC_LABEL, dataOriginArg, symbolicProvenance } from './symbolic';

/**
 * astrology.signs: geocentric tropical ecliptic longitudes of date (Astronomy
 * Engine) for the Sun, Moon and planets at a stated place, date, local time and
 * IANA zone, with signs in 30-degree steps. When the birth time is unknown it
 * says so and leaves out the Moon and ascendant. An optional second date shows
 * the sky then (transits). Houses and aspects are not computed.
 */

const Args = z
  .object({
    place: Place.describe('Birth place. Planet signs do not depend on it; the ascendant does.'),
    zone: WhereWhen.zone,
    date: WhereWhen.date.describe('Birth date in the local zone, YYYY-MM-DD'),
    time: LocalTime.optional().describe('Local birth time HH:MM. Leave out if unknown: the Moon and ascendant are then omitted.'),
    transitDate: WhereWhen.date.optional().describe('Optional second date (YYYY-MM-DD, same zone) to show where the planets are then'),
    transitTime: LocalTime.optional().describe('Local time on the transit date. Leave out if not needed: the Moon is then omitted.'),
    dataOrigin: dataOriginArg,
  })
  .refine((a) => !a.transitTime || a.transitDate, { message: 'transitTime needs transitDate', path: ['transitDate'] });

const PlacementShape = z.object({
  body: z.string(),
  status: z.enum(['exact', 'sign_only', 'cusp_day']),
  sign: z.string().nullable(),
  longitudeDeg: z.number().nullable(),
  latitudeDeg: z.number().nullable(),
  degreeInSign: z.number().nullable(),
  note: z.string().optional(),
});
const MomentShape = z.object({
  date: z.string(),
  at: z.string().nullable(),
  timeKnown: z.boolean(),
  note: z.string().optional(),
  placements: z.array(PlacementShape),
  omitted: z.array(z.object({ body: z.string(), reason: z.string() })),
});

const Content = z.object({
  symbolic: z.literal(true),
  label: z.string(),
  convention: z.string(),
  place: z.string(),
  zone: z.string(),
  natal: MomentShape,
  transit: MomentShape.optional(),
  invitation: z.string(),
  summary: z.string(),
});

const CONVENTION =
  `Geocentric (seen from Earth), apparent, tropical: longitude along the ecliptic of date, 0° at the March equinox, ${SIGNS.length} signs of 30° from Aries. ` +
  'Computed with Astronomy Engine. No houses, no aspects.';

function describe(p: Placement): string {
  if (p.status === 'exact') return `${p.body} ${formatPosition(p.longitudeDeg!)}`;
  if (p.status === 'sign_only') return `${p.body} in ${p.sign}`;
  return `${p.body}: ${p.note}`;
}

function momentSummary(title: string, date: string, m: Moment, zone: string): string {
  const when = m.timeKnown ? `${date} ${m.at!.slice(11, 16)} (${zoneLabel(m.asOfMs, zone)})` : `${date}, time unknown`;
  const omitted = m.omitted.map((o) => `${o.body} left out: ${o.reason}`).join(' ');
  return `${title} ${when}: ${m.placements.map(describe).join('; ')}.${omitted ? ` ${omitted}` : ''}${m.note ? ` ${m.note}` : ''}`;
}

function markdownFor(title: string, date: string, m: Moment, zone: string): string {
  const rows = m.placements.map((p) => `| ${p.body} | ${p.sign ?? 'changes sign that day'} | ${p.status === 'exact' ? `${p.degreeInSign!.toFixed(2)}°` : 'unknown'} | ${p.longitudeDeg === null ? 'unknown' : `${p.longitudeDeg}°`} |`);
  const head = `### ${title}: ${date}${m.timeKnown ? ` ${m.at!.slice(11, 16)} (${zoneLabel(m.asOfMs, zone)})` : ', time unknown'}`;
  const left = m.omitted.length ? `\n\nLeft out: ${m.omitted.map((o) => `**${o.body}:** ${o.reason}`).join(' ')}` : '';
  return `${head}${m.note ? `\n\n${m.note}` : ''}\n\n| Body | Sign | Degree in sign | Ecliptic longitude |\n| --- | --- | --- | --- |\n${rows.join('\n')}${left}`;
}

const astrology: Organ<z.infer<typeof Args>, z.infer<typeof Content>> = {
  name: 'astrology.signs',
  title: 'Zodiac signs of the planets',
  description:
    'Symbolic: the tropical zodiac sign of the Sun, Moon and planets for a stated place, date, local time and IANA zone, from Astronomy Engine. States clearly when birth time is unknown and then omits the Moon and ascendant. Optional second date for transits. A tradition for reflection, not scientific evidence.',
  effect: 'compute',
  args: Args,
  result: Content,
  allowedTargets: [],
  requiredGrants: [],
  dataClasses: [],
  timeoutMs: 5000,
  artifactKinds: ['chart', 'text'],
  connection: () => ({ state: 'ready' }),

  async run(args, ctx) {
    const natal = placementsAt(args.date, args.time, args.zone, args.place);
    const transit = args.transitDate ? placementsAt(args.transitDate, args.transitTime, args.zone, undefined) : undefined;
    const label = placeLabel(args.place);

    const invitation = 'These are symbols to look at, not a forecast. Which of them, if any, sounds like you, and which would you rather set aside?';
    const parts = [
      `${SYMBOLIC_LABEL} ${CONVENTION}`,
      args.time ? '' : 'Birth time is unknown, so the Moon and ascendant are left out and a planet gets a sign only if it stays in one sign all day.',
      momentSummary('Birth sky,', args.date, natal, args.zone),
      transit ? momentSummary('Transit sky,', args.transitDate!, transit, args.zone) : '',
      invitation,
    ];
    const summary = parts.filter(Boolean).join(' ');

    const body = [
      `_${SYMBOLIC_LABEL}_`,
      `${CONVENTION}`,
      `Place: ${label}. Zone: ${args.zone}.`,
      args.time ? '' : '**Birth time unknown.** The Moon and ascendant are left out, and a planet gets a sign only if it stays in one sign all day.',
      markdownFor('Birth sky', args.date, natal, args.zone),
      transit ? markdownFor('Transit sky', args.transitDate!, transit, args.zone) : '',
      invitation,
    ]
      .filter(Boolean)
      .join('\n\n');

    const provenance = symbolicProvenance(ctx, {
      source: { name: 'Frankenstein astrology.signs on Astronomy Engine', url: 'https://github.com/cosinekitty/astronomy', upstreamId: 'astronomy-engine' },
      asOf: new Date(natal.asOfMs).toISOString(),
      dataOrigin: args.dataOrigin,
      rights: { status: 'licensed', license: 'MIT', licenseUrl: 'https://opensource.org/license/mit', credit: 'Positions computed here with Astronomy Engine by Don Cross (MIT license).' },
      note: natal.timeKnown ? 'Positions are for the stated local time.' : 'Birth time unknown: time-sensitive placements omitted.',
    });

    const artifact: Artifact = {
      id: 'astrology-signs',
      kind: 'text',
      title: `Zodiac signs, ${args.date}${args.time ? ` ${args.time}` : ', time unknown'} (symbolic)`,
      payload: { format: 'markdown', body },
      provenance,
    };
    // The chart plots longitude against latitude on the ecliptic, so only placements with a known time can be drawn.
    // With an unknown birth time there is nothing exact to plot and only the text artifact is returned.
    const transitSeries = transit ? chartSeries(transit, (n) => `${n} (transit)`) : [];
    const series = [...chartSeries(natal, (n) => (transitSeries.length ? `${n} (birth)` : n)), ...transitSeries];
    const chart: Artifact | undefined = series.length
      ? {
          id: 'astrology-chart',
          kind: 'chart',
          title: `Zodiac positions, ${args.date}${args.time ? ` ${args.time}` : ''}${transit ? ` and ${args.transitDate}` : ''} (symbolic)`,
          payload: {
            xAxis: { label: 'Ecliptic longitude: Aries starts at 0, a new sign every 30', unit: '°' },
            yAxis: { label: 'Ecliptic latitude: above (+) or below (\u2212) the Sun\u2019s path', unit: '°' },
            series,
            summary,
          },
          provenance,
        }
      : undefined;
    const shape = (date: string, m: Moment) => ({ date, at: m.at, timeKnown: m.timeKnown, ...(m.note ? { note: m.note } : {}), placements: m.placements, omitted: m.omitted });
    return {
      content: {
        symbolic: true as const,
        label: SYMBOLIC_LABEL,
        convention: CONVENTION,
        place: label,
        zone: args.zone,
        natal: shape(args.date, natal),
        ...(transit ? { transit: shape(args.transitDate!, transit) } : {}),
        invitation,
        summary,
      },
      artifacts: chart ? [chart, artifact] : [artifact],
      provenance,
    };
  },
};

/** One single-point series per body that has an exact position. */
function chartSeries(m: Moment, name: (body: string) => string) {
  return m.placements
    .filter((p) => p.longitudeDeg !== null && p.latitudeDeg !== null)
    .map((p) => ({ name: name(p.body), points: [{ x: p.longitudeDeg!, y: p.latitudeDeg }] }));
}

export default astrology;
