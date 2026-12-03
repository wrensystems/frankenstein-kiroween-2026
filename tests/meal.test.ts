import { beforeEach, describe, expect, it } from 'vitest';
import type { HostContext, Outcome } from '../src/shared/contracts';
import { execute, resolveTarget } from '../src/server/executor';
import { payloadFingerprint } from '../src/server/fingerprint';
import { fixtureProvider } from '../src/server/inference/fixture';
import { discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';

// Offline: the executor, the approvals table, the effects ledger and the artifact store are the real ones, in memory.
const NOW = new Date('2026-12-03T12:00:00.000Z');
const registry = discoverOrgans();
let store: ReturnType<typeof openStore>;
const turns = new Set<string>();

const MEAL = {
  product: { name: 'Oat No Sugars', brand: 'Danone', barcode: '5411188124689' },
  amount: 250,
  unit: 'ml',
  eatenAt: '2026-12-03T08:15:00-07:00',
  identifiedBy: 'barcode',
  confirmed: true,
};

const host = (turnId: string): HostContext => ({ habitatId: 'hab_test', actor: { kind: 'person', id: 'ses_test' }, turnId, deadline: new Date(NOW.getTime() + 60_000).toISOString(), budget: {} });

function approve(args: unknown) {
  const organ = registry.get('meal.log')!;
  const parsed = organ.args.parse(args);
  const target = resolveTarget(organ, parsed);
  if (!target.ok) throw new Error(target.message);
  const a = store.createApproval({ habitatId: 'hab_test', actorId: 'ses_test', capability: 'meal.log', effect: 'write', target: target.target, payload: parsed, payloadFingerprint: payloadFingerprint('meal.log', target.target, parsed), ttlMs: 600_000 });
  store.approve('hab_test', 'ses_test', a.id);
}

async function log(args: unknown, o: { turn?: string; approved?: boolean } = {}) {
  const turn = o.turn ?? 'turn_1';
  if (!turns.has(turn)) {
    store.startTurn({ id: turn, habitatId: 'hab_test', sessionId: null, text: 'test', provider: fixtureProvider.info });
    turns.add(turn);
  }
  if (o.approved !== false) approve(args);
  return execute({ registry, store, now: () => NOW }, { capability: 'meal.log', args }, host(turn));
}
const good = (o: Outcome) => {
  if (!o.ok) throw new Error(`${o.failure.state}: ${o.failure.message}`);
  return o.result;
};
const bad = (o: Outcome) => {
  if (o.ok) throw new Error('expected a failure');
  return o.failure;
};
const body = (a: { kind: string; payload: unknown }) => (a.payload as { body: string }).body;

beforeEach(() => {
  store = openStore(':memory:');
  store.upsertHabitat({ id: 'hab_test', name: 'Test (fictional)', dataOrigin: 'fictional', city: 'Chicago', zone: 'America/Chicago', description: 'test' });
  turns.clear();
});

describe('meal.log', () => {
  it('is a write whose target sits inside the habitat namespace', () => {
    const organ = registry.get('meal.log')!;
    expect(organ.effect).toBe('write');
    expect(resolveTarget(organ, organ.args.parse(MEAL))).toEqual({ ok: true, target: 'habitat:meals/2026-12-03' });
  });

  it('refuses without an approval and records nothing', async () => {
    const f = bad(await log(MEAL, { approved: false }));
    expect(f.state).toBe('permission_missing');
    expect(store.effects('hab_test').list()).toEqual([]);
    expect(store.listArtifacts('hab_test')).toEqual([]);
  });

  it('an approval of one meal does not cover another amount', async () => {
    approve(MEAL);
    const f = bad(await log({ ...MEAL, amount: 500 }, { approved: false }));
    expect(f.state).toBe('permission_missing');
    expect(store.effects('hab_test').list()).toEqual([]);
  });

  it('logs a confirmed meal as a labelled, sensitive artifact that survives storage unchanged', async () => {
    const r = good(await log(MEAL));
    expect(r.content).toMatchObject({ status: 'logged', product: 'Oat No Sugars', amount: 250, unit: 'ml', verified: true });
    expect(r.artifacts).toHaveLength(1);
    const meal = r.artifacts[0]!;
    expect(meal.kind).toBe('text');
    expect(body(meal)).toContain('Oat No Sugars, Danone, 250 ml');
    expect(body(meal)).toContain('confirmed the product, the amount, the unit and that they ate it');
    expect(meal.provenance).toMatchObject({ sensitivity: 'sensitive', dataOrigin: 'owner', execution: 'local' });
    const [fx] = store.effects('hab_test').list();
    expect(fx).toMatchObject({ capability: 'meal.log', status: 'confirmed', destination: 'habitat:meals/2026-12-03' });
    // the host stores what the organ returned; read it back from the real store and compare
    const stored = store.insertArtifact(meal, { habitatId: 'hab_test', turnId: 'turn_1' });
    const again = store.getArtifact('hab_test', stored.artifact.id)!;
    expect(body(again.artifact)).toBe(body(meal));
    expect(again.artifact.provenance).toEqual(meal.provenance);
  });

  it('a repeated approval of the same meal does not log twice, in the same turn or a later one', async () => {
    const first = good(await log(MEAL));
    expect(first.artifacts).toHaveLength(1);
    const again = good(await log(MEAL)); // approved again, same turn
    expect(again.content).toMatchObject({ status: 'already_logged', mealId: (first.content as any).mealId });
    expect(again.artifacts).toEqual([]);
    const later = good(await log(MEAL, { turn: 'turn_2' }));
    expect(later.content).toMatchObject({ status: 'already_logged' });
    expect(later.artifacts).toEqual([]);
    expect(store.effects('hab_test').list()).toHaveLength(1);
  });

  it('a different time or amount is a different meal and is logged', async () => {
    good(await log(MEAL));
    const second = good(await log({ ...MEAL, eatenAt: '2026-12-03T15:30:00-07:00' }));
    expect(second.content).toMatchObject({ status: 'logged' });
    expect(good(await log({ ...MEAL, amount: 100 })).content).toMatchObject({ status: 'logged' });
    expect(store.effects('hab_test').list()).toHaveLength(3);
  });

  it('writes nothing when an earlier attempt of the same meal never settled', async () => {
    const fp = payloadFingerprint('meal.log', 'habitat:meals/2026-12-03', registry.get('meal.log')!.args.parse(MEAL));
    store.startTurn({ id: 'turn_0', habitatId: 'hab_test', sessionId: null, text: 'test', provider: fixtureProvider.info });
    const ledger = store.effects('hab_test');
    ledger.claim({ effectKey: 'meal.log:turn_0:crashed1', capability: 'meal.log', destination: 'habitat:meals/2026-12-03', payloadFingerprint: fp, turnId: 'turn_0' });
    ledger.update('meal.log:turn_0:crashed1', { status: 'dispatched' });
    const f = bad(await log(MEAL));
    expect(f.state).toBe('uncertain_effect');
    expect(ledger.list()).toHaveLength(1);
  });

  it('needs the confirmation, a real amount and a known unit', async () => {
    for (const patch of [{ confirmed: false }, { confirmed: undefined }, { amount: 0 }, { amount: -3 }, { unit: 'cups' }, { eatenAt: 'yesterday' }, { identifiedBy: 'guess' }]) {
      expect(bad(await log({ ...MEAL, ...patch }, { approved: false })).state).toBe('invalid_arguments');
    }
    expect(store.effects('hab_test').list()).toEqual([]);
  });

  it('a packaging photo identifies the product only: the record says it does not show eating, and still needs the confirmation', async () => {
    expect(bad(await log({ ...MEAL, identifiedBy: 'packaging_photo', confirmed: false }, { approved: false })).state).toBe('invalid_arguments');
    const r = good(await log({ ...MEAL, identifiedBy: 'packaging_photo' }));
    expect(body(r.artifacts[0]!)).toContain('The photo shows the package, not that it was eaten');
    expect(r.artifacts[0]!.provenance.note).toContain('packaging photo identified the product only');
  });

  it('keeps how they felt as a separate user report in their own words, with no clinical claim', async () => {
    const r = good(await log({ ...MEAL, felt: 'A bit heavy afterwards, but happy.' }));
    expect(r.artifacts).toHaveLength(2);
    const [meal, felt] = r.artifacts;
    expect(body(meal!)).not.toContain('heavy');
    expect(body(felt!)).toBe('A bit heavy afterwards, but happy.');
    expect(felt!.provenance.note).toContain("person's own words");
    expect(felt!.provenance.note).toContain('not a health or medical statement');
    expect((r.content as any).userReport).toMatchObject({ source: 'person', text: 'A bit heavy afterwards, but happy.' });
    expect(store.effects('hab_test').list()).toHaveLength(1);
  });
});
