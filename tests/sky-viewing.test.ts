import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { HostContext } from '../src/shared/contracts';
import { execute } from '../src/server/executor';
import { discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';

/**
 * sky.viewing against dated recordings of Open-Meteo made 2026-12-03T21:01Z
 * (tests/recorded/open-meteo, made by scripts/record-world.mjs). No request leaves the machine.
 */
const RECORDED_AT = new Date('2026-12-03T21:05:00.000Z');
const recordings = new Map<string, unknown>();
for (const f of readdirSync('tests/recorded/open-meteo')) {
  const r = JSON.parse(readFileSync(`tests/recorded/open-meteo/${f}`, 'utf8'));
  recordings.set(r.request, r.response);
}

function transport() {
  const urls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    if (!new URL(url).host.endsWith('open-meteo.com')) throw new TypeError(`no recording for ${url}`);
    const body = recordings.get(url);
    if (!body) throw new TypeError(`no recording for ${url}`);
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { urls, fetch: fetchImpl };
}
const offline = (async () => {
  throw new TypeError('fetch failed');
}) as unknown as typeof fetch;

const host = (at: Date): HostContext => ({ habitatId: 'hab_test', actor: { kind: 'person', id: 'ses_test' }, deadline: new Date(at.getTime() + 30_000).toISOString(), budget: {} });
const registry = discoverOrgans();
/** The store stamps cache entries with its own clock; pin it to the recording time. */
const newStore = () => openStore(':memory:', () => RECORDED_AT);

async function viewing(args: unknown, opts: { fetch: typeof fetch; now?: Date; store?: ReturnType<typeof openStore> }) {
  const now = opts.now ?? RECORDED_AT;
  const out = await execute({ registry, store: opts.store ?? newStore(), now: () => now, fetch: opts.fetch }, { capability: 'sky.viewing', args }, host(now));
  if (!out.ok) throw new Error(`failed: ${out.failure.state} ${out.failure.message}`);
  return { ...out.result, content: out.result.content as any };
}

const phoenix = { name: 'Phoenix', latitudeDeg: 33.4484, longitudeDeg: -112.074 };
const calgary = { name: 'Calgary', latitudeDeg: 51.0447, longitudeDeg: -114.0719 };
const tromso = { name: 'Tromso', latitudeDeg: 69.6492, longitudeDeg: 18.9553 };
const PHX = { place: phoenix, zone: 'America/Phoenix' };

describe('sky.viewing', () => {
  it('is registered as a read organ that sends only coarse coordinates', () => {
    const o = registry.get('sky.viewing')!;
    expect(o.effect).toBe('read');
    expect(o.dataClasses).toEqual(['location_coarse']);
  });

  it('finds a window on a clear stretch of the night and sends coordinates rounded to 0.1 degree', async () => {
    const t = transport();
    const r = await viewing({ ...PHX, date: '2026-12-04' }, { fetch: t.fetch });
    expect(t.urls).toHaveLength(1);
    expect(t.urls[0]).toContain('latitude=33.4&longitude=-112.1');
    expect(t.urls[0]).not.toContain('33.4484');
    const c = r.content;
    expect(c.conditions).toBe('known');
    expect(c.forecast).toMatchObject({ status: 'live', retrievedAt: RECORDED_AT.toISOString() });
    // Recorded cloud cover is 100% until midnight, then 1-18% until 05:00, then 100% at 06:00.
    expect(c.windows).toHaveLength(1);
    expect(c.windows[0].start).toBe('2026-12-05T00:00:00-07:00');
    expect(c.windows[0].end).toBe('2026-12-05T06:00:00-07:00');
    expect(c.windows[0].hours).toBe(6);
    expect(c.windows[0].meanCloudCoverPct).toBeLessThanOrEqual(10);
    expect(c.coarseLatitudeDeg).toBe(33.4);
    expect(c.coarseLongitudeDeg).toBe(-112.1);
    expect(r.provenance).toMatchObject({ execution: 'live', dataOrigin: 'public' });
    expect(r.provenance.rights.credit).toMatch(/Open-Meteo/);
    expect(r.artifacts[0]!.kind).toBe('sky');
    expect((r.artifacts[0]!.payload as any).summary).toMatch(/Possible windows/);
  });

  it('changes the window when the date changes', async () => {
    const t = transport();
    const first = (await viewing({ ...PHX, date: '2026-12-04' }, { fetch: t.fetch })).content;
    const second = (await viewing({ ...PHX, date: '2026-12-05' }, { fetch: t.fetch })).content;
    // Dec 5 is clear all evening, so its window starts earlier and is longer.
    expect(second.windows[0].start).not.toBe(first.windows[0].start);
    expect(second.windows[0].hours).toBeGreaterThan(first.windows[0].hours);
    expect(second.windows[0].start.slice(0, 10)).toBe('2026-12-05');
  });

  it('changes the answer when the place changes', async () => {
    const t = transport();
    const sunny = (await viewing({ ...PHX, date: '2026-12-04' }, { fetch: t.fetch })).content;
    const grey = (await viewing({ place: calgary, zone: 'America/Edmonton', date: '2026-12-03' }, { fetch: t.fetch })).content;
    expect(sunny.windows.length).toBeGreaterThan(0);
    expect(grey.windows).toEqual([]);
    expect(grey.dark.from).not.toBe(sunny.dark.from);
  });

  it('gives no window for a cloudy night, and says so', async () => {
    const r = await viewing({ place: calgary, zone: 'America/Edmonton', date: '2026-12-03' }, { fetch: transport().fetch });
    const c = r.content;
    expect(c.conditions).toBe('known');
    expect(c.windows).toEqual([]);
    expect(c.hours.length).toBeGreaterThan(8);
    expect(c.hours.every((h: any) => h.observable === false)).toBe(true);
    expect(c.summary).toMatch(/No possible window/);
    expect(c.summary).toMatch(/lowest cloud cover in the dark hours \d+%/);
  });

  it('with no forecast, says conditions are unknown and still gives the calculated sky', async () => {
    const r = await viewing({ ...PHX, date: '2026-12-04' }, { fetch: offline });
    const c = r.content;
    expect(c.conditions).toBe('unknown');
    expect(c.forecast.status).toBe('unknown');
    expect(c.windows).toEqual([]);
    expect(c.dark).not.toBeNull();
    expect(c.hours.length).toBeGreaterThan(8);
    expect(c.hours.every((h: any) => h.cloudCoverPct === null && h.observable === null)).toBe(true);
    expect(c.moon.name).toBeTruthy();
    expect(c.summary).toMatch(/unknown/);
    expect(r.provenance.execution).toBe('local');
    expect(r.provenance.note).toMatch(/Calculated sky only/);
    expect(r.artifacts[0]!.kind).toBe('sky');
  });

  it('falls back to a dated cached forecast for six hours, then to unknown', async () => {
    const store = newStore();
    await viewing({ ...PHX, date: '2026-12-04' }, { fetch: transport().fetch, store });
    const soon = new Date(RECORDED_AT.getTime() + 3_600_000);
    const cached = await viewing({ ...PHX, date: '2026-12-04' }, { fetch: offline, now: soon, store });
    expect(cached.content.forecast.status).toBe('cache');
    expect(cached.content.forecast.note).toContain(RECORDED_AT.toISOString());
    expect(cached.content.windows).toHaveLength(1);
    expect(cached.provenance).toMatchObject({ execution: 'cache', asOf: RECORDED_AT.toISOString() });
    const late = await viewing({ ...PHX, date: '2026-12-04' }, { fetch: offline, now: new Date(RECORDED_AT.getTime() + 7 * 3_600_000), store });
    expect(late.content.conditions).toBe('unknown');
  });

  describe('hand-made forecasts built from a recording', () => {
    const delhi = { name: 'Delhi', latitudeDeg: 28.6139, longitudeDeg: 77.209 };
    const DELHI = { place: delhi, zone: 'Asia/Kolkata', date: '2026-12-04' };
    const phoenixRecording = () => structuredClone(recordings.get([...recordings.keys()].find((k) => k.includes('latitude=33.4') && k.includes('start_date=2026-12-04'))!) as any);
    const serving = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;
    const dropStep = (f: any, i: number) => Object.values(f.hourly).forEach((a: any) => (Array.isArray(a) ? a.splice(i, 1) : undefined));

    it('reads the forecast in a +05:30 zone, where samples are not on UTC hour marks', async () => {
      const c = (await viewing(DELHI, { fetch: transport().fetch })).content;
      expect(c.conditions).toBe('known');
      expect(c.forecast.darkHoursWithoutForecast).toBe(0);
      expect(c.hours.length).toBeGreaterThan(8);
      expect(c.hours.every((h: any) => h.cloudCoverPct !== null && h.visibilityKm !== null)).toBe(true);
      expect(c.hours[0].at).toMatch(/T\d\d:00:00\+05:30$/);
      // Recorded visibility never reaches 10 km (haze), so the honest answer is "no window", from real values.
      expect(c.windows).toEqual([]);
      expect(c.summary).toMatch(/No possible window/);
    });

    it('finds a window in a +05:30 zone when the recorded values are clear', async () => {
      const f = structuredClone(recordings.get([...recordings.keys()].find((k) => k.includes('latitude=28.6'))!) as any);
      f.hourly.cloud_cover = f.hourly.cloud_cover.map(() => 0);
      f.hourly.visibility = f.hourly.visibility.map(() => 20_000);
      const c = (await viewing(DELHI, { fetch: serving(f) })).content;
      expect(c.windows).toHaveLength(1);
      expect(c.windows[0].hours).toBe(c.hours.length);
      expect(c.windows[0].start).toMatch(/T\d\d:00:00\+05:30$/);
    });

    it('treats a forecast with no samples as unknown, not as a bad night', async () => {
      const empty = { hourly: { time: [], cloud_cover: [], visibility: [] } };
      const r = await viewing({ ...PHX, date: '2026-12-04' }, { fetch: serving(empty) });
      expect(r.content.conditions).toBe('unknown');
      expect(r.content.forecast.status).toBe('unknown');
      expect(r.content.windows).toEqual([]);
      expect(r.content.summary).not.toMatch(/No possible window/);
      expect(r.content.summary).toMatch(/unknown/);
      expect(r.provenance.execution).toBe('local');
    });

    it('says how many dark hours had no forecast when only some do', async () => {
      const f = phoenixRecording();
      // Drop 01:00 and 02:00 local on Dec 5 and blank the cloud value at 03:00 (indexes 25-27 of the two days).
      f.hourly.cloud_cover[27] = null;
      dropStep(f, 26);
      dropStep(f, 25);
      const c = (await viewing({ ...PHX, date: '2026-12-04' }, { fetch: serving(f) })).content;
      expect(c.conditions).toBe('known');
      expect(c.forecast.darkHoursWithoutForecast).toBe(3);
      expect(c.summary).toMatch(/3 of \d+ dark hours had no forecast/);
      expect(c.windows.map((w: any) => w.hours)).toEqual([1, 2]);
    });

    it('keeps the live forecast when writing it to the cache fails', async () => {
      const store = newStore();
      const real = store.publicCache.bind(store);
      store.publicCache = (organ: string) => ({
        ...real(organ),
        put() {
          throw new Error('disk full');
        },
      });
      const r = await viewing({ ...PHX, date: '2026-12-04' }, { fetch: transport().fetch, store });
      expect(r.content.forecast.status).toBe('live');
      expect(r.content.windows).toHaveLength(1);
    });

    it('ignores a cache entry that does not parse', async () => {
      const store = newStore();
      const t = transport();
      await viewing({ ...PHX, date: '2026-12-04' }, { fetch: t.fetch, store });
      // Overwrite the entry the first call saved with the wrong shape.
      store.publicCache('sky.viewing').put('viewing|33.4|-112.1|America/Phoenix|2026-12-04', { steps: 'not a list' }, 'viewing', {
        source: { name: 'Open-Meteo' },
        retrievedAt: RECORDED_AT.toISOString(),
        rights: { status: 'licensed', credit: 'Open-Meteo' },
        sensitivity: 'public',
        dataOrigin: 'public',
        execution: 'live',
      });
      const r = await viewing({ ...PHX, date: '2026-12-04' }, { fetch: offline, store });
      expect(r.content.conditions).toBe('unknown');
    });
  });

  it('does not call the service for a night beyond the forecast range', async () => {
    const t = transport();
    const r = await viewing({ ...PHX, date: '2027-03-01' }, { fetch: t.fetch });
    expect(t.urls).toEqual([]);
    expect(r.content.conditions).toBe('unknown');
    expect(r.content.forecast.note).toMatch(/further out/);
    expect(r.content.dark).not.toBeNull();
  });

  it('says so when the Sun never gets dark enough (Tromso, midsummer)', async () => {
    const r = await viewing({ place: tromso, zone: 'Europe/Oslo', date: '2027-06-21' }, { fetch: offline });
    expect(r.content.dark).toBeNull();
    expect(r.content.hours).toEqual([]);
    expect(r.content.summary).toMatch(/does not drop below -12°/);
  });
});
