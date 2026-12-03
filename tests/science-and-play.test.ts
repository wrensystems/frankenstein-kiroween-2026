import { describe, expect, it } from 'vitest';
import type { HostContext } from '../src/shared/contracts';
import { execute } from '../src/server/executor';
import { discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';
import { deriveMotif } from '../src/server/organs/sound/motif';
import { moonLitPath, polarPoint } from '../src/client/artifacts/sky/chart';
import { loopBeats, notesDue } from '../src/client/artifacts/sound/schedule';

const NOW = new Date('2026-12-03T06:00:00.000Z');
const host: HostContext = { habitatId: 'hab_test', actor: { kind: 'person', id: 'ses_test' }, deadline: new Date(NOW.getTime() + 30_000).toISOString(), budget: {} };
const deps = { registry: discoverOrgans(), store: openStore(':memory:'), now: () => NOW };

async function call(capability: string, args: unknown) {
  const out = await execute(deps, { capability, args }, host);
  if (!out.ok) throw new Error(`${capability} failed: ${out.failure.state} ${out.failure.message}`);
  return out.result;
}

const greenwich = { name: 'Greenwich', latitudeDeg: 51.4769, longitudeDeg: 0 };
const tromso = { name: 'Tromso', latitudeDeg: 69.6492, longitudeDeg: 18.9553 };
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

describe('sky organs', () => {
  it('registers the three sky capabilities and sound.motif', () => {
    expect(deps.registry.names()).toEqual(expect.arrayContaining(['sky.position', 'sky.moon', 'sky.events', 'sound.motif']));
  });

  it('names the Moon phase at a known full moon and new moon (UTC)', async () => {
    // Full Moon 2025-01-13 22:27 UTC and New Moon 2025-01-29 12:36 UTC (NASA/USNO tables).
    const full = (await call('sky.moon', { place: greenwich, zone: 'UTC', date: '2025-01-13', time: '22:27' })).content as any;
    expect(full.phase.name).toBe('Full Moon');
    expect(full.phase.illuminationPct).toBeGreaterThan(99);
    const fresh = (await call('sky.moon', { place: greenwich, zone: 'UTC', date: '2025-01-29', time: '12:36' })).content as any;
    expect(fresh.phase.name).toBe('New Moon');
    expect(fresh.phase.illuminationPct).toBeLessThan(1);
    expect(full.next.map((n: any) => n.phase)).toEqual(['Full Moon', 'Last Quarter', 'New Moon', 'First Quarter']);
  });

  it('gives sunrise and sunset in local time with the zone offset (Greenwich, 2024-06-21, BST)', async () => {
    const r = await call('sky.events', { place: greenwich, zone: 'Europe/London', date: '2024-06-21' });
    const ev = (r.content as any).events as { body: string; kind: string; at: string | null; localTime: string | null }[];
    const rise = ev.find((e) => e.body === 'Sun' && e.kind === 'rise')!;
    const set = ev.find((e) => e.body === 'Sun' && e.kind === 'set')!;
    // Published tables: sunrise 04:43, sunset 21:21 BST. Allow two minutes of rounding.
    expect(Math.abs(minutes(rise.localTime!) - minutes('04:43'))).toBeLessThanOrEqual(2);
    expect(Math.abs(minutes(set.localTime!) - minutes('21:21'))).toBeLessThanOrEqual(2);
    expect(rise.at).toMatch(/\+01:00$/);
    expect(r.provenance.execution).toBe('local');
    expect(r.artifacts[0]!.kind).toBe('sky');
  });

  it('explains a polar day with no sunset instead of failing', async () => {
    const r = await call('sky.events', { place: tromso, zone: 'Europe/Oslo', date: '2026-06-21' });
    const c = r.content as any;
    expect(c.sunCondition).toBe('midnight_sun');
    const sunset = c.events.find((e: any) => e.body === 'Sun' && e.kind === 'set');
    expect(sunset.at).toBeNull();
    expect(sunset.note).toMatch(/above the horizon all day/);
    expect(c.summary).toMatch(/Midnight sun/);
    const payloadSunset = (r.artifacts[0] as any).payload.events.find((e: any) => e.body === 'Sun' && e.kind === 'set');
    expect(payloadSunset.at).toBeNull();
  });

  it('explains a polar night with no sunrise', async () => {
    const c = (await call('sky.events', { place: tromso, zone: 'Europe/Oslo', date: '2026-12-21' })).content as any;
    expect(c.sunCondition).toBe('polar_night');
    expect(c.events.find((e: any) => e.body === 'Sun' && e.kind === 'rise').at).toBeNull();
  });

  it('reports altitude, azimuth and ecliptic longitude with units, and rejects a time inside a DST gap', async () => {
    const r = await call('sky.position', { place: greenwich, zone: 'Europe/London', date: '2024-06-21', time: '13:00' });
    const sun = (r.content as any).bodies.find((b: any) => b.body === 'Sun');
    expect(sun.altitudeDeg).toBeGreaterThan(55);
    expect(sun.eclipticLongitudeDeg).toBeGreaterThan(89); // near the June solstice, 90 degrees
    expect(sun.eclipticLongitudeDeg).toBeLessThan(92);
    expect((r.content as any).summary).toMatch(/Altitude is degrees above the horizon/);
    const gap = await execute(deps, { capability: 'sky.position', args: { place: greenwich, zone: 'Europe/London', date: '2024-03-31', time: '01:30' } }, host);
    expect(gap.ok).toBe(false);
    const badZone = await execute(deps, { capability: 'sky.moon', args: { place: greenwich, zone: 'Mars/Olympus', date: '2024-03-31', time: '01:30' } }, host);
    expect(badZone.ok).toBe(false);
  });

  it('calls a Sun that peaks just below the horizon polar night, not "the day before or after" (Tromso 2024-11-27)', async () => {
    const c = (await call('sky.events', { place: tromso, zone: 'Europe/Oslo', date: '2024-11-27', bodies: ['Sun'] })).content as any;
    expect(c.sunCondition).toBe('polar_night');
    const rise = c.events.find((e: any) => e.kind === 'rise');
    expect(rise.at).toBeNull();
    expect(rise.note).toMatch(/below the horizon all day/);
    expect(c.summary).toMatch(/Polar night/);
    expect(JSON.stringify(c.events)).not.toContain('day before or after');
  });

  it('keeps "day before or after" when only one crossing is missing', async () => {
    // The Moon rises about 50 minutes later each day, so on 2024-06-25 at Greenwich it sets but does not rise.
    const c = (await call('sky.events', { place: greenwich, zone: 'Europe/London', date: '2024-06-25', bodies: ['Moon'] })).content as any;
    const rise = c.events.find((e: any) => e.kind === 'rise');
    const set = c.events.find((e: any) => e.kind === 'set');
    expect(set.at).not.toBeNull();
    expect(rise.at).toBeNull();
    expect(rise.note).toMatch(/day before or after/);
    expect(c.sunCondition).toBe('normal');
  });

  it('sky.position changes with the chosen place, date and time', async () => {
    const at = async (place: typeof greenwich, date: string, time: string) =>
      (await call('sky.position', { place, zone: 'UTC', date, time })).content as any;
    const base = await at(greenwich, '2024-06-21', '12:00');
    const later = await at(greenwich, '2024-06-21', '15:00');
    const otherDay = await at(greenwich, '2024-12-21', '12:00');
    const otherPlace = await at({ name: 'Sydney', latitudeDeg: -33.87, longitudeDeg: 151.21 }, '2024-06-21', '12:00');
    const sunAlt = (c: any) => c.bodies.find((b: any) => b.body === 'Sun').altitudeDeg as number;
    expect(new Set([sunAlt(base), sunAlt(later), sunAlt(otherDay), sunAlt(otherPlace)]).size).toBe(4);
    expect(otherDay.summary).not.toEqual(base.summary);
  });

  it('says when a local time falls in the repeated hour at a DST fall-back, and only then', async () => {
    const edmonton = { name: 'Edmonton', latitudeDeg: 53.55, longitudeDeg: -113.49 };
    const repeated = (await call('sky.position', { place: edmonton, zone: 'America/Edmonton', date: '2024-11-03', time: '01:30' })).content as any;
    expect(repeated.summary).toMatch(/happens twice/);
    const normal = (await call('sky.position', { place: edmonton, zone: 'America/Edmonton', date: '2024-11-03', time: '03:30' })).content as any;
    expect(normal.summary).not.toMatch(/happens twice/);
  });

  it('chart geometry puts overhead at the centre, north up and east left', () => {
    const overhead = polarPoint(90, 123, 100);
    expect(overhead.x).toBeCloseTo(0);
    expect(overhead.y).toBeCloseTo(0);
    const north = polarPoint(0, 0, 100);
    const east = polarPoint(0, 90, 100);
    expect(north.y).toBeCloseTo(-100);
    expect(east.x).toBeCloseTo(-100);
    expect(moonLitPath(180, 40)).toContain('A 40.000 40 0 0 1 0 -40');
  });
});

describe('sound.motif', () => {
  it('is deterministic and changes with the input', () => {
    const a = deriveMotif('Lantern Study');
    expect(deriveMotif('Lantern Study')).toEqual(a);
    expect(deriveMotif('  Lantern   Study ')).toEqual(a); // whitespace is not input
    const others = ['lantern study', 'Sky over Edmonton', 'The Bedroom', 'Moon'].map((s) => deriveMotif(s));
    const variants = new Set([a, ...others].map((m) => JSON.stringify(m.notes)));
    expect(variants.size).toBe(others.length + 1);
  });

  it('makes valid original notes and honours an explicit tempo and timbre', async () => {
    const r = await call('sound.motif', { seed: 'Lantern Study', seedOrigin: 'public', seedLabel: 'artwork: Lantern Study', tempoBpm: 90, timbre: 'triangle' });
    const art = r.artifacts[0] as any;
    expect(art.kind).toBe('sound');
    expect(art.payload.motif.tempoBpm).toBe(90);
    expect(art.payload.motif.timbre).toBe('triangle');
    expect(art.payload.motif.notes.length).toBeGreaterThanOrEqual(6);
    expect(art.payload.editable).toEqual(['tempoBpm', 'timbre']);
    expect(r.provenance.rights.status).toBe('original');
    expect(r.provenance.dataOrigin).toBe('public');
    // Same seed, different explicit tempo: same notes.
    const again = (await call('sound.motif', { seed: 'Lantern Study', seedOrigin: 'public', tempoBpm: 140 })).artifacts[0] as any;
    expect(again.payload.motif.notes).toEqual(art.payload.motif.notes);
  });
});

describe('sound scheduler maths', () => {
  it('loops notes and changes spacing only through the tempo the renderer applies', () => {
    const notes = deriveMotif('loop test').notes;
    const loop = loopBeats(notes);
    const first = notesDue(notes, loop, 0, loop);
    expect(first).toHaveLength(notes.length);
    const second = notesDue(notes, loop, loop, loop * 2);
    expect(second.map((d) => d.atBeat - loop)).toEqual(first.map((d) => d.atBeat));
    expect(notesDue(notes, loop, 0, 0)).toEqual([]);
  });
});

describe('renderers (server-side render smoke)', () => {
  it('sky renders chart, tables and the text summary; sound renders play without playing', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { createElement } = await import('react');
    const Sky = (await import('../src/client/artifacts/sky/index')).default;
    const Sound = (await import('../src/client/artifacts/sound/index')).default;
    const render = async (capability: string, args: unknown, Component: any) => {
      const a = (await call(capability, args)).artifacts[0]!;
      return renderToStaticMarkup(createElement(Component, { artifact: a, stored: {} as any }));
    };
    const pos = await render('sky.position', { place: greenwich, zone: 'Europe/London', date: '2024-06-21', time: '13:00' }, Sky);
    expect(pos).toContain('<svg');
    expect(pos).toContain('Altitude (');
    expect(pos).toContain('Text summary');
    const moon = await render('sky.moon', { place: greenwich, zone: 'UTC', date: '2025-01-13', time: '22:27' }, Sky);
    expect(moon).toContain('Full Moon');
    const ev = await render('sky.events', { place: tromso, zone: 'Europe/Oslo', date: '2026-06-21' }, Sky);
    expect(ev).toContain('Does not happen this day');
    const snd = await render('sound.motif', { seed: 'Lantern Study' }, Sound);
    expect(snd).toContain('>Play<');
    expect(snd).toContain('Timbre');
    expect(snd).toContain('Nothing plays by itself');
  });
});
