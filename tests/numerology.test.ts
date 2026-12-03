import { describe, expect, it } from 'vitest';
import type { HostContext } from '../src/shared/contracts';
import { execute } from '../src/server/executor';
import { discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';

const NOW = new Date('2026-12-03T06:00:00.000Z');
const host: HostContext = { habitatId: 'hab_test', actor: { kind: 'person', id: 'ses_test' }, deadline: new Date(NOW.getTime() + 30_000).toISOString(), budget: {} };
const deps = { registry: discoverOrgans(), store: openStore(':memory:'), now: () => NOW };

const run = (args: unknown) => execute(deps, { capability: 'numerology.reduce', args }, host);
async function call(args: unknown) {
  const out = await run(args);
  if (!out.ok) throw new Error(`numerology.reduce failed: ${out.failure.state} ${out.failure.message}`);
  return out.result;
}

describe('numerology.reduce', () => {
  it('adds the digits of a date and shows each step', async () => {
    const r = await call({ date: '2026-12-03' });
    const [reading] = (r.content as any).readings;
    expect(reading).toMatchObject({ convention: 'digit-sum-1-9', total: 16, reduced: 7 });
    expect(reading.steps).toEqual(['2026-12-03: 2 + 0 + 2 + 6 + 1 + 2 + 0 + 3 = 16', '1 + 6 = 7']);
  });

  it('accepts early years such as 0001-01-01 (digits sum to 3)', async () => {
    const [reading] = ((await call({ date: '0001-01-01' })).content as any).readings;
    expect(reading).toMatchObject({ total: 3, reduced: 3 });
    expect((await run({ date: '0000-01-01' })).ok).toBe(false);
  });

  it('does not keep master numbers: a total of 11 reduces to 2', async () => {
    const [reading] = ((await call({ date: '2000-01-08' })).content as any).readings;
    expect(reading).toMatchObject({ total: 11, reduced: 2 });
  });

  it('numbers the letters of a name A=1 to I=9, J=1 and so on, word by word', async () => {
    const [reading] = ((await call({ name: 'Ada Lovelace' })).content as any).readings;
    expect(reading).toMatchObject({ convention: 'pythagorean-1-9', total: 36, reduced: 9 });
    expect(reading.steps[0]).toBe('ADA: A=1 D=4 A=1 -> 1 + 4 + 1 = 6');
    expect(reading.steps[1]).toContain('LOVELACE: L=3 O=6 V=4 E=5 L=3 A=1 C=3 E=5');
    expect(reading.steps.at(-1)).toBe('3 + 6 = 9');
  });

  it('drops accents, names what it ignored, and refuses a name with no A to Z letters', async () => {
    const [reading] = ((await call({ name: 'José 3!' })).content as any).readings;
    expect(reading.steps[0]).toBe('JOSE: J=1 O=6 S=1 E=5 -> 1 + 6 + 1 + 5 = 13');
    expect(reading.ignored).toBe('Ignored: 3 !');
    const bad = await run({ name: 'Ωμέγα' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.failure.state).toBe('invalid_arguments');
    expect((await run({})).ok).toBe(false);
    expect((await run({ date: '2026-02-30' })).ok).toBe(false);
  });

  it('labels the result symbolic, local and from the input', async () => {
    const r = await call({ date: '2026-12-03', dataOrigin: 'fictional' });
    expect((r.content as any).symbolic).toBe(true);
    expect(r.provenance).toMatchObject({ execution: 'local', dataOrigin: 'fictional', sensitivity: 'public' });
    expect(r.provenance.note).toMatch(/not scientific evidence/);
    expect(r.artifacts[0]!.kind).toBe('text');
    expect((await call({ name: 'Ada' })).provenance.sensitivity).toBe('personal');
  });
});
