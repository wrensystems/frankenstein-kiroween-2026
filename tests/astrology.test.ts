import * as Astronomy from 'astronomy-engine';
import { describe, expect, it } from 'vitest';
import type { HostContext } from '../src/shared/contracts';
import { execute } from '../src/server/executor';
import { discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';
import { ascendantLongitude, signOf } from '../src/server/organs/astrology/lib';

const NOW = new Date('2026-12-03T06:00:00.000Z');
const host: HostContext = { habitatId: 'hab_test', actor: { kind: 'person', id: 'ses_test' }, deadline: new Date(NOW.getTime() + 30_000).toISOString(), budget: {} };
const deps = { registry: discoverOrgans(), store: openStore(':memory:'), now: () => NOW };

async function run(args: unknown) {
  return execute(deps, { capability: 'astrology.signs', args }, host);
}
async function call(args: unknown) {
  const out = await run(args);
  if (!out.ok) throw new Error(`astrology.signs failed: ${out.failure.state} ${out.failure.message}`);
  return out.result;
}

const greenwich = { name: 'Greenwich', latitudeDeg: 51.4769, longitudeDeg: 0 };
const tromso = { name: 'Tromso', latitudeDeg: 69.6492, longitudeDeg: 18.9553 };
const byBody = (placements: any[], body: string) => placements.find((p) => p.body === body);
const utcParts = (d: Date) => ({ date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16) });

describe('astrology.signs', () => {
  it('puts the Sun at 0 degrees Aries at the March 2026 equinox', async () => {
    const equinox = Astronomy.Seasons(2026).mar_equinox.date;
    const r = await call({ place: greenwich, zone: 'UTC', ...utcParts(equinox) });
    const sun = byBody((r.content as any).natal.placements, 'Sun');
    expect(sun.sign).toBe('Aries');
    expect(sun.longitudeDeg).toBeLessThan(0.02);
    expect(sun.degreeInSign).toBeLessThan(0.02);
  });

  it('matches Astronomy Engine longitudes (apparent, ecliptic of date) and 30-degree signs', async () => {
    const r = await call({ place: greenwich, zone: 'UTC', date: '2026-12-03', time: '12:00' });
    const placements = (r.content as any).natal.placements;
    const t = new Astronomy.AstroTime(new Date('2026-12-03T12:00:00Z'));
    const sunLon = Astronomy.SunPosition(t).elon;
    expect(Math.abs(byBody(placements, 'Sun').longitudeDeg - sunLon)).toBeLessThan(0.011);
    const moonLon = Astronomy.Ecliptic(Astronomy.GeoVector(Astronomy.Body.Moon, t, true)).elon;
    expect(Math.abs(byBody(placements, 'Moon').longitudeDeg - moonLon)).toBeLessThan(0.011);
    expect(byBody(placements, 'Sun').sign).toBe('Sagittarius');
    expect(byBody(placements, 'Pluto').sign).toBe('Aquarius');
    for (const p of placements) expect(p.sign).toBe(signOf(p.longitudeDeg).sign);
    expect(signOf(359.999)).toMatchObject({ sign: 'Aries', degreeInSign: 0 });
  });

  it('keeps planet longitudes the same at 69.6 N in midnight sun, and says why the ascendant is missing', async () => {
    const when = { zone: 'UTC', date: '2026-06-20', time: '22:30' };
    const north = (await call({ place: tromso, ...when })).content as any;
    const mid = (await call({ place: greenwich, ...when })).content as any;
    const planets = (c: any) => c.natal.placements.filter((p: any) => p.body !== 'Ascendant').map((p: any) => [p.body, p.longitudeDeg]);
    expect(planets(north)).toEqual(planets(mid));
    expect(byBody(north.natal.placements, 'Ascendant')).toBeUndefined();
    expect(north.natal.omitted[0].body).toBe('Ascendant');
    expect(north.natal.omitted[0].reason).toMatch(/beyond 66\.5/);
    expect(byBody(mid.natal.placements, 'Ascendant').sign).toBeTruthy();
  });

  it('puts the ascendant on the eastern horizon (checked with the engine\'s own coordinate rotation)', () => {
    const cases = [
      { lat: 51.4769, lon: 0, at: '2026-03-20T06:00:00Z' },
      { lat: -33.87, lon: 151.21, at: '2026-12-03T19:30:00Z' },
      { lat: 64.84, lon: -147.72, at: '2026-12-21T04:10:00Z' },
    ];
    for (const c of cases) {
      const t = new Astronomy.AstroTime(new Date(c.at));
      const asc = ascendantLongitude(t.date.getTime(), c.lat, c.lon);
      const eqd = Astronomy.RotateVector(Astronomy.Rotation_ECT_EQD(t), Astronomy.VectorFromSphere(new Astronomy.Spherical(0, asc, 1), t));
      const eq = Astronomy.EquatorFromVector(eqd);
      const hor = Astronomy.Horizon(t, new Astronomy.Observer(c.lat, c.lon, 0), eq.ra, eq.dec, undefined);
      expect(Math.abs(hor.altitude)).toBeLessThan(0.05);
      expect(hor.azimuth).toBeLessThan(180); // rising in the east, not setting in the west
    }
  });

  it('says the birth time is unknown, omits the Moon and ascendant, and flags a day the sign changes', async () => {
    const plain = (await call({ place: greenwich, zone: 'UTC', date: '2026-12-03' })).content as any;
    expect(plain.natal.timeKnown).toBe(false);
    expect(plain.natal.omitted.map((o: any) => o.body)).toEqual(['Moon', 'Ascendant']);
    expect(byBody(plain.natal.placements, 'Moon')).toBeUndefined();
    expect(byBody(plain.natal.placements, 'Sun')).toMatchObject({ status: 'sign_only', sign: 'Sagittarius', longitudeDeg: null });
    expect(plain.summary).toMatch(/Birth time is unknown/);

    // The Sun enters Capricorn on 2026-12-21 (solstice), so that date has no single Sun sign.
    const cusp = (await call({ place: greenwich, zone: 'UTC', date: '2026-12-21' })).content as any;
    expect(byBody(cusp.natal.placements, 'Sun')).toMatchObject({ status: 'cusp_day', sign: null });
  });

  it('adds a transit sky for a second date and labels the result symbolic, local and from the input', async () => {
    const r = await call({ place: greenwich, zone: 'Europe/London', date: '1990-05-15', time: '08:30', transitDate: '2026-12-03', dataOrigin: 'fictional' });
    const c = r.content as any;
    expect(c.symbolic).toBe(true);
    expect(c.natal.timeKnown).toBe(true);
    expect(c.transit.date).toBe('2026-12-03');
    expect(c.transit.timeKnown).toBe(false);
    expect(r.provenance).toMatchObject({ execution: 'local', dataOrigin: 'fictional' });
    expect(r.provenance.note).toMatch(/not scientific evidence/);
    expect(r.artifacts.map((a) => a.kind)).toEqual(['chart', 'text']);
    expect(byBody(c.natal.placements, 'Sun').sign).toBe('Taurus');
  });

  it('returns a chart of exact positions, and only the text when the birth time is unknown', async () => {
    const r = await call({ place: greenwich, zone: 'UTC', date: '2026-12-03', time: '12:00', transitDate: '2026-12-21', transitTime: '12:00' });
    const chart = r.artifacts[0] as any;
    expect(chart.kind).toBe('chart');
    expect(chart.payload.xAxis.unit).toBe('°');
    const names = chart.payload.series.map((s: any) => s.name);
    expect(names).toContain('Sun (birth)');
    expect(names).toContain('Sun (transit)');
    const natal = (r.content as any).natal.placements;
    const sun = chart.payload.series.find((s: any) => s.name === 'Sun (birth)').points[0];
    expect(sun).toEqual({ x: byBody(natal, 'Sun').longitudeDeg, y: byBody(natal, 'Sun').latitudeDeg });
    expect(sun.y).toBeCloseTo(0, 1); // the Sun stays on the ecliptic
    expect(chart.payload.summary).toMatch(/not scientific evidence/);

    const unknown = await call({ place: greenwich, zone: 'UTC', date: '2026-12-03' });
    expect(unknown.artifacts.map((a) => a.kind)).toEqual(['text']);
  });

  it('names the repeated local hour when clocks go back', async () => {
    const r = await call({ place: greenwich, zone: 'Europe/London', date: '2024-10-27', time: '01:30' });
    const c = r.content as any;
    expect(c.natal.note).toMatch(/01:30 happens twice on 2024-10-27/);
    expect(c.summary).toContain(c.natal.note);
    expect((r.artifacts[1] as any).payload.body).toContain(c.natal.note);
    expect(((await call({ place: greenwich, zone: 'Europe/London', date: '2024-10-27', time: '03:30' })).content as any).natal.note).toBeUndefined();
  });

  it('refuses a transit time with no transit date and a time that does not exist', async () => {
    const a = await run({ place: greenwich, zone: 'UTC', date: '2026-12-03', transitTime: '10:00' });
    expect(a.ok).toBe(false);
    const b = await run({ place: greenwich, zone: 'Europe/London', date: '2026-03-29', time: '01:30' });
    expect(b.ok).toBe(false);
    if (!b.ok) expect(b.failure.state).toBe('invalid_arguments');
  });
});
