import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Artifact, InferenceItem, InferenceStep, TurnEvent, TurnRequest, type ClaimInput, type Organ, type OrganContext, type OrganResult } from '../src/shared/contracts';
import { discoverServices, loadRecall, startServices, type HostService } from '../src/server/lifecycle';
import { migrations } from '../src/server/migrations';
import { execute } from '../src/server/executor';
import { payloadFingerprint } from '../src/server/fingerprint';
import { reconcileUnknownEffects } from '../src/server/reconcile';
import { seedHabitat } from '../src/server/seed';
import { openSpendLedger, type SpendLedger } from '../src/server/spend-ledger';
import { leaseOf } from '../src/server/store-work';
import { Registry } from '../src/server/registry';
import { migrate, openStore } from '../src/server/store';

const T0 = '2026-12-03T12:00:00.000Z';

function clockedStore(file = ':memory:', spend?: SpendLedger) {
  let now = new Date(T0);
  const store = openStore(file, () => now, { spend });
  for (const id of ['hab_a', 'hab_b']) store.upsertHabitat({ id, name: `${id} (fictional)`, dataOrigin: 'fictional', city: 'Halifax', zone: 'America/Halifax', description: id });
  return { store, advance: (ms: number) => (now = new Date(now.getTime() + ms)) };
}

const claim = (text: string, over: Partial<ClaimInput> = {}): ClaimInput => ({
  text,
  source: { kind: 'turn_message', id: 'msg_1', quote: text },
  author: { kind: 'person', id: 'ses_1' },
  observationClass: 'user_report',
  domain: 'interests',
  dataOrigin: 'fictional',
  consentFutureUse: true,
  ...over,
});

describe('memory seam: claims, links, FTS5', () => {
  it('stores every claim field, searches within one habitat and round-trips effective time', () => {
    const { store } = clockedStore();
    const a = store.memory('hab_a');
    const tea = a.add(claim('I prefer smoky lapsang tea in the morning', { effective: { from: '2026-11-01T00:00:00.000Z', to: null }, uncertainty: 'medium', uncertaintyNote: 'said half asleep' }));
    a.add(claim('The dream had a copper lantern', { domain: 'dreams', observationClass: 'symbolic', effective: { at: '2026-11-20T07:00:00.000Z' } }));
    store.memory('hab_b').add(claim('Tea is for visitors only'));

    expect(tea).toMatchObject({ status: 'active', observationClass: 'user_report', uncertainty: 'medium', sensitivity: 'personal', excludedFromModel: false, effective: { from: '2026-11-01T00:00:00.000Z', to: null } });
    expect(a.search('tea').map((h) => h.claim.id)).toEqual([tea.id]); // hab_b's tea claim is not visible
    expect(a.list({ domain: 'dreams' })[0]?.effective).toEqual({ at: '2026-11-20T07:00:00.000Z' });
    expect(store.memory('hab_b').get(tea.id)).toBeUndefined();
  });

  it('supersedes atomically, keeps the old claim searchable only on request, and forbids illegal moves', () => {
    const { store } = clockedStore();
    const a = store.memory('hab_a');
    const old = a.add(claim('I like black coffee'));
    const { claim: fixed, link, superseded } = a.supersede(old.id, claim('Actually I stopped drinking coffee; I like rooibos now'), 'person corrected it');
    expect(superseded.status).toBe('superseded');
    expect(link).toMatchObject({ fromClaimId: fixed.id, toClaimId: old.id, kind: 'supersedes' });
    expect(a.search('coffee').map((h) => h.claim.id)).toEqual([fixed.id]);
    expect(a.search('coffee', { status: ['active', 'superseded'] })).toHaveLength(2);
    expect(a.links([old.id]).map((l) => l.kind)).toEqual(['supersedes']);
    a.setStatus(old.id, 'forgotten');
    expect(() => a.setStatus(old.id, 'active')).toThrow(/not allowed/);
    expect(() => a.supersede('clm_missing', claim('x'))).toThrow(/No claim/);
  });

  it('forget purges text, quote and the FTS entry but keeps non-content metadata', () => {
    const { store } = clockedStore();
    const a = store.memory('hab_a');
    const old = a.add(claim('My neighbour Ottoline borrowed the ladder', { uncertaintyNote: 'Ottoline or Ottilie?' }));
    const { claim: c } = a.supersede(old.id, claim('Ottoline borrowed the ladder and the saw'), 'Ottoline also took the saw');
    a.link({ fromClaimId: old.id, toClaimId: c.id, kind: 'supports', note: 'Ottoline again' });
    const gone = a.setStatus(c.id, 'forgotten', 'forget what I said about Ottoline');
    expect(gone).toMatchObject({ text: '', status: 'forgotten', statusReason: null, domain: 'interests', source: { kind: 'turn_message', id: 'msg_1' } });
    expect(gone.source.quote).toBeUndefined();
    expect(gone.uncertaintyNote).toBeUndefined();
    expect(a.links([c.id, old.id])).toEqual([]);
    const row = store.db.prepare(`SELECT * FROM claims WHERE id = ?`).get(c.id);
    expect(JSON.stringify(row)).not.toContain('Ottoline');
    expect(JSON.stringify(store.db.prepare(`SELECT * FROM claim_links`).all())).not.toContain('Ottoline');
    expect(a.search('saw', { status: ['active', 'superseded', 'withdrawn', 'forgotten'] })).toHaveLength(0);
    expect(() => a.setFlags(c.id, { consentFutureUse: true })).toThrow(/No changeable claim/);
  });

  it('refuses a creature or service user_report at the write boundary, in add and in supersede', () => {
    const { store } = clockedStore();
    const a = store.memory('hab_a');
    for (const kind of ['creature', 'service'] as const) {
      expect(() => a.add(claim('You prefer rye', { author: { kind, id: 'frankenstein' } }))).toThrow(/cannot write a user_report/);
    }
    const old = a.add(claim('I like black coffee'));
    expect(() => a.supersede(old.id, claim('They switched to tea', { author: { kind: 'creature', id: 'frankenstein' } }))).toThrow(/cannot write a user_report/);
    expect(a.get(old.id)?.status).toBe('active'); // the failed correction changed nothing
    expect(a.add(claim('You may prefer tea', { author: { kind: 'creature', id: 'frankenstein' }, observationClass: 'model_inference' })).observationClass).toBe('model_inference');
    expect(a.add(claim('Imported diary line', { author: { kind: 'import', id: 'history' } })).observationClass).toBe('user_report');
    // No stored row, so no list or detail can show one.
    const rows = store.db.prepare(`SELECT author_kind FROM claims WHERE observation_class = 'user_report'`).all() as { author_kind: string }[];
    expect(rows.every((r) => r.author_kind === 'person' || r.author_kind === 'import')).toBe(true);
    expect(a.list().filter((c) => c.observationClass === 'user_report').every((c) => c.author.kind === 'person' || c.author.kind === 'import')).toBe(true);
  });

  it('sets consent and model-exclusion flags and refuses links across habitats', () => {
    const { store } = clockedStore();
    const a = store.memory('hab_a');
    const x = a.add(claim('I sleep badly before exams'));
    expect(a.setFlags(x.id, { excludedFromModel: true })).toMatchObject({ excludedFromModel: true, consentFutureUse: true });
    const other = store.memory('hab_b').add(claim('unrelated'));
    expect(() => a.link({ fromClaimId: x.id, toClaimId: other.id, kind: 'supports' })).toThrow(/FOREIGN KEY/);
    const y = a.add(claim('Exams are in May', { observationClass: 'model_inference' }));
    a.link({ fromClaimId: y.id, toClaimId: x.id, kind: 'inspired' });
    a.link({ fromClaimId: y.id, toClaimId: x.id, kind: 'inspired' }); // idempotent
    expect(a.links([x.id])).toHaveLength(1);
  });

  it('loads the memory lane recall (ready) and finds nothing in a habitat with no claims', async () => {
    const { store } = clockedStore();
    const recall = loadRecall(store, () => new Date(T0));
    expect(recall.ready).toBe(true);
    expect(await recall.retrieve('hab_a', { text: 'tea' })).toMatchObject({ habitatId: 'hab_a', claims: [], query: { forProvider: false } });
  });
});

describe('work seam: intentions, leased jobs, invitations', () => {
  const intention = {
    outcome: 'Tell me when the aurora is likely over Halifax',
    trigger: { kind: 'time' as const, everyMinutes: 60, description: 'hourly' },
    nextCheckAt: T0,
    expiresAt: '2026-12-05T00:00:00.000Z',
    allowedCapabilities: ['sky.events'],
    bound: { maxCostUsd: 0, maxDurationMs: 30_000, maxCalls: 3 },
  };

  it('leases a job to one owner at a time; an expired lease moves to the next owner and fences the old one', () => {
    const { store, advance } = clockedStore();
    const w = store.work('hab_a');
    const i = w.addIntention('ses_1', intention);
    const { job } = w.enqueue({ kind: 'intention.check', intentionId: i.id, dedupeKey: `intention:${i.id}:t0`, maxAttempts: 2 });
    expect(w.enqueue({ kind: 'intention.check', dedupeKey: `intention:${i.id}:t0` })).toMatchObject({ created: false, job: { id: job.id } });

    const first = store.leaseJobs('worker-1', { leaseMs: 1000 });
    expect(first.map((j) => [j.id, j.attempts, j.leaseOwner])).toEqual([[job.id, 1, 'worker-1']]);
    expect(store.leaseJobs('worker-2', { leaseMs: 1000 })).toEqual([]);
    const lease1 = leaseOf(first[0]!);
    expect(w.checkpoint(job.id, { owner: 'worker-2', attempt: 1 }, { step: 1 })).toBe(false);
    expect(w.checkpoint(job.id, lease1, { step: 1 })).toBe(true);
    expect(w.heartbeat(job.id, lease1, 1000)).toBe(true);

    advance(1500); // worker-1 died
    const second = store.leaseJobs('worker-2', { leaseMs: 1000 });
    expect(second[0]).toMatchObject({ id: job.id, attempts: 2, leaseOwner: 'worker-2', checkpoint: { step: 1 } });
    expect(w.finish(job.id, lease1, { status: 'succeeded' })).toBe(false);
    expect(w.finish(job.id, leaseOf(second[0]!), { status: 'succeeded', result: { seen: 'clear' } })).toBe(true);
    expect(w.getJob(job.id)).toMatchObject({ status: 'succeeded', leaseOwner: null, result: { seen: 'clear' } });
  });

  it('fences a stale worker that re-leases under the same owner name (attempt is the generation token)', () => {
    const { store, advance } = clockedStore();
    const w = store.work('hab_a');
    const { job } = w.enqueue({ kind: 'intention.check', maxAttempts: 3 });
    const stale = leaseOf(store.leaseJobs('stable-worker-name', { leaseMs: 1000 })[0]!);
    advance(1500);
    const fresh = leaseOf(store.leaseJobs('stable-worker-name', { leaseMs: 1000 })[0]!);
    expect([stale.attempt, fresh.attempt]).toEqual([1, 2]);
    for (const move of [
      () => w.heartbeat(job.id, stale, 1000),
      () => w.checkpoint(job.id, stale, { from: 'stale' }),
      () => w.release(job.id, stale, T0),
      () => w.finish(job.id, stale, { status: 'succeeded' }),
    ]) expect(move()).toBe(false);
    expect(w.getJob(job.id)).toMatchObject({ status: 'leased', attempts: 2, checkpoint: null });
    expect(w.finish(job.id, fresh, { status: 'failed', error: 'no forecast' })).toBe(true);
  });

  it('fails a job whose attempts are spent, releases and cancels, and finds due and expired intentions', () => {
    const { store, advance } = clockedStore();
    const w = store.work('hab_a');
    const { job } = w.enqueue({ kind: 'research.assignment', maxAttempts: 1 });
    store.leaseJobs('w1', { leaseMs: 100 });
    advance(200);
    expect(store.leaseJobs('w2', { leaseMs: 100 })).toEqual([]);
    expect(w.getJob(job.id)).toMatchObject({ status: 'failed', lastError: expect.stringMatching(/attempts exhausted/) });

    const { job: later } = w.enqueue({ kind: 'research.assignment' });
    const leased = store.leaseJobs('w1', { leaseMs: 1000, kinds: ['research.assignment'] });
    expect(w.release(later.id, leaseOf(leased[0]!), '2026-12-04T00:00:00.000Z', 'waiting for a grant')).toBe(true);
    expect(store.leaseJobs('w1', { leaseMs: 1000 })).toEqual([]); // not due yet
    expect(w.cancel(later.id)).toBe(true);
    expect(w.listJobs(['cancelled'])).toHaveLength(1);

    const i = w.addIntention('ses_1', intention);
    expect(store.dueIntentions().map((x) => x.id)).toEqual([i.id]);
    advance(2 * 86_400_000);
    expect(store.expireIntentions()).toBe(1);
    expect(w.getIntention(i.id)?.status).toBe('expired');
  });

  it('offers an invitation once per material change, honours snooze and stores quiet hours', () => {
    const { store, advance } = clockedStore();
    const w = store.work('hab_a');
    const offer = { subject: 'aurora', changeKey: 'kp:6', question: 'The sky may glow green tonight. Shall I watch for it?', reason: 'Forecast Kp rose to 6.' };
    const first = w.offerInvitation(offer);
    expect(first.created).toBe(true);
    expect(w.offerInvitation(offer)).toMatchObject({ created: false, invitation: { id: first.invitation.id } });
    expect(w.offerInvitation({ ...offer, changeKey: 'kp:7' }).created).toBe(true);
    w.setInvitationStatus(first.invitation.id, 'snoozed', '2026-12-03T13:00:00.000Z');
    expect(w.dueInvitations(T0).map((v) => v.changeKey)).toEqual(['kp:7']);
    advance(3_600_000);
    expect(w.dueInvitations(new Date(Date.parse(T0) + 3_600_000).toISOString())).toHaveLength(2);
    const shown = w.setInvitationStatus(first.invitation.id, 'shown');
    expect(shown.shownAt).not.toBeNull();
    // A shown invitation stays listed until the person answers it.
    expect(w.dueInvitations(new Date(Date.parse(T0) + 3_600_000).toISOString())).toHaveLength(2);
    expect(w.lastInvitationFor('aurora')?.id).toBe(first.invitation.id);
    expect(() => w.setInvitationStatus(first.invitation.id, 'snoozed')).toThrow(/until/);

    w.setQuietHours({ start: '22:00', end: '07:00' });
    expect(w.getQuietHours()).toEqual({ start: '22:00', end: '07:00' });
    expect(store.work('hab_b').getQuietHours()).toBeUndefined();
  });

  it('a habitat reset clears memory and work but keeps effects', () => {
    const { store } = clockedStore();
    store.memory('hab_a').add(claim('kept until reset'));
    store.work('hab_a').enqueue({ kind: 'intention.check' });
    store.effects('hab_a').claim({ effectKey: 'task.create:reset0001', capability: 'task.create', destination: 'todoist:project/1', payloadFingerprint: 'sha256:eeee5555' });
    store.clearHabitat('hab_a');
    expect(store.memory('hab_a').list()).toEqual([]);
    expect(store.work('hab_a').listJobs()).toEqual([]);
    expect(store.effects('hab_a').list()).toHaveLength(1);
  });
});

describe('global provider budget (one machine-wide ledger)', () => {
  const P = 'openai-responses';

  it("two habitat database files cannot together reserve more than the account's US$10.00; unknown cost stays reserved", () => {
    const dir = mkdtempSync(join(tmpdir(), 'fk-budget-'));
    const ledgerFile = join(dir, 'provider-budget.sqlite');
    try {
      // Two different databases (two checkouts or qualification DBs), each with its own connection to the one ledger.
      const one = clockedStore(join(dir, 'a.db'), openSpendLedger(ledgerFile)).store;
      const two = clockedStore(join(dir, 'b.db'), openSpendLedger(ledgerFile)).store;
      const g2 = two.createInferenceGrant({ habitatId: 'hab_b', actorId: 's2', providerId: P, maxCostUsd: 20, hours: 1 });
      one.createInferenceGrant({ habitatId: 'hab_a', actorId: 's1', providerId: P, maxCostUsd: 20, hours: 1 });
      expect(one.providerBudget('openai')).toMatchObject({ maxUsd: 10, reservedUsd: 0, spentUsd: 0, exhausted: false });

      const first = one.reserveInference('hab_a', P, 'openai', 1, null);
      expect(first).toBeDefined();
      expect(two.reserveInference('hab_b', P, 'openai', 10, null)).toBeUndefined(); // Sol's probe: refused now
      expect(two.listInferenceGrants('hab_b').find((g) => g.id === g2.id)).toMatchObject({ reservedUsd: 0 }); // refusal touched nothing
      expect(two.reserveInference('hab_b', P, 'openai', 9, null)).toBeDefined(); // exactly to the cap
      expect(one.reserveInference('hab_a', P, 'openai', 0.01, null)).toBeUndefined();
      expect(two.providerBudget('openai')).toMatchObject({ reservedUsd: 10 });
      expect(one.reserveInference('hab_a', P, 'no-such-account', 0.01, null)).toBeUndefined();

      // No reported cost: ambiguous, stays reserved in the ledger, durably.
      one.settleInference('hab_a', first!.usageId, { inputTokens: 10 });
      one.spend!.close();
      two.spend!.close();
      const reopened = openSpendLedger(ledgerFile);
      expect(reopened.get('openai')).toMatchObject({ reservedUsd: 10, spentUsd: 0 });
      reopened.close();
      one.close();
      two.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a store without the ledger never reserves', () => {
    const { store } = clockedStore();
    store.createInferenceGrant({ habitatId: 'hab_a', actorId: 's1', providerId: P, maxCostUsd: 5, hours: 1 });
    expect(store.reserveInference('hab_a', P, 'openai', 0.01, null)).toBeUndefined();
  });

  it('a charge above its reservation exhausts the account before another call, and keeps the observed cost', () => {
    const { store } = clockedStore(':memory:', openSpendLedger(':memory:'));
    const grant = store.createInferenceGrant({ habitatId: 'hab_a', actorId: 's1', providerId: P, maxCostUsd: 5, hours: 1 });
    store.createInferenceGrant({ habitatId: 'hab_b', actorId: 's2', providerId: P, maxCostUsd: 5, hours: 1 });
    const a = store.reserveInference('hab_a', P, 'openai', 1, null)!;
    const b = store.reserveInference('hab_b', P, 'openai', 1, null)!;
    expect(store.settleInference('hab_a', a.usageId, { costUsd: 2 })).toEqual({ breach: true });
    expect(store.providerBudget('openai')).toMatchObject({ exhausted: true, spentUsd: 2, reservedUsd: 1 });
    expect(store.db.prepare(`SELECT cost_micros FROM inference_usage WHERE id = ?`).get(a.usageId)).toEqual({ cost_micros: 2_000_000 });
    expect(store.listInferenceGrants('hab_a').find((g) => g.id === grant.id)).toMatchObject({ status: 'revoked', reservedUsd: 0 });
    // Headroom remains (10 - 3) but nothing more is reserved until a person reviews the breach.
    expect(store.reserveInference('hab_b', P, 'openai', 0.01, null)).toBeUndefined();
    // The call already in flight still settles.
    expect(store.settleInference('hab_b', b.usageId, { costUsd: 0.5 })).toEqual({ breach: false });
    expect(store.providerBudget('openai')).toMatchObject({ spentUsd: 2.5, reservedUsd: 0, exhausted: true });
  });
});

describe('startup reconciliation runner', () => {
  it('asks reconcile() for every unknown effect, adopts, records absence, flags review, and never passes an approval', async () => {
    const { store } = clockedStore();
    const seen: OrganContext['host'][] = [];
    const verdicts: Record<string, Awaited<ReturnType<NonNullable<Organ['reconcile']>>>> = {
      'task.create:k-confirm': { status: 'confirmed', remoteId: 'task_42', detail: { compared: ['content', 'project'] } },
      'task.create:k-absent0': { status: 'absent', proof: { kind: 'readback_absent', observedAt: T0, detail: { read: 'GET /tasks' } } },
      'task.create:k-review0': { status: 'needs_review', detail: { matches: 2 } },
    };
    const organ: Organ = {
      name: 'task.create', title: 'Task', description: 'fake', effect: 'write', args: z.object({}), result: z.object({}),
      allowedTargets: ['todoist:project'], requiredGrants: [], dataClasses: [], timeoutMs: 1000, artifactKinds: [],
      connection: () => ({ state: 'ready' }), target: () => 'todoist:project/1',
      run: async () => { throw new Error('reconcile must never write'); },
      reconcile: async (effect, ctx) => { seen.push(ctx.host); return verdicts[effect.effectKey]!; },
    };
    const ledger = store.effects('hab_a');
    for (const key of [...Object.keys(verdicts), 'note.write:k-nohook0']) {
      ledger.claim({ effectKey: key, capability: key.split(':')[0]!, destination: 'todoist:project/1', payloadFingerprint: 'sha256:ffff6666', jobId: 'job_1' });
      ledger.update(key, { status: 'dispatched' });
    }
    store.markInterruptedDispatches();

    const report = await reconcileUnknownEffects({ store, registry: new Registry([organ]), now: () => new Date(T0) });
    expect(report).toEqual({ checked: 4, confirmed: 1, absent: 1, needsReview: 1, stillUnknown: 0, unsupported: 1 });
    expect(ledger.get('task.create:k-confirm')).toMatchObject({ status: 'confirmed', remoteId: 'task_42' });
    expect(ledger.get('task.create:k-absent0')).toMatchObject({ status: 'claimed', detail: { nonApplication: { kind: 'readback_absent' } } });
    expect(ledger.get('task.create:k-review0')?.status).toBe('needs_review');
    expect(ledger.get('note.write:k-nohook0')?.status).toBe('unknown');
    expect(seen.every((h) => h.approval === undefined && h.habitatId === 'hab_a' && h.jobId === 'job_1')).toBe(true);
  });
});

describe('host settles confirmed effects only after the result is stored', () => {
  const NOW = () => new Date(T0);
  function setup(result: (fx: OrganContext) => unknown = () => ({ content: {}, artifacts: [], provenance: { source: { name: 'Fake' }, retrievedAt: T0, rights: { status: 'owner', credit: 'x' }, sensitivity: 'personal', dataOrigin: 'fictional', execution: 'simulated' } })) {
    const { store } = clockedStore();
    const a = store.createApproval({ habitatId: 'hab_a', actorId: 'ses_1', capability: 'task.create', effect: 'write', target: 'tasks:test/inbox', payload: {}, payloadFingerprint: payloadFingerprint('task.create', 'tasks:test/inbox', {}), ttlMs: 60_000 });
    store.approve('hab_a', 'ses_1', a.id);
    const seen: (string | undefined)[] = [];
    const organ: Organ = {
      name: 'task.create', title: 'Task', description: 'fake', effect: 'write', args: z.object({}), result: z.object({}),
      allowedTargets: ['tasks:test'], requiredGrants: [], dataClasses: [], timeoutMs: 1000, artifactKinds: [],
      connection: () => ({ state: 'ready' }), target: () => 'tasks:test/inbox',
      async run(_args, ctx) {
        ctx.effects.claim({ effectKey: 'task.create:settle01', capability: 'task.create', destination: 'tasks:test/inbox', payloadFingerprint: 'sha256:abcd1234' });
        ctx.effects.update('task.create:settle01', { status: 'dispatched' });
        ctx.effects.update('task.create:settle01', { status: 'confirmed', remoteId: 'remote_1' });
        seen.push(ctx.effects.get('task.create:settle01')?.status);
        return result(ctx) as OrganResult; // the invalid-result case lies on purpose
      },
    };
    const host = { habitatId: 'hab_a', actor: { kind: 'person' as const, id: 'ses_1' }, deadline: new Date(Date.parse(T0) + 60_000).toISOString(), budget: {} };
    const run = (persist?: () => void) => execute({ store, registry: new Registry([organ]), now: NOW }, { capability: 'task.create', args: {} }, host, undefined, persist);
    return { store, run, seen, status: () => store.effects('hab_a').get('task.create:settle01') };
  }

  it('confirms in the same transaction as persist, and the organ sees its own confirmation meanwhile', async () => {
    const s = setup();
    let during: string | undefined;
    const out = await s.run(() => (during = s.status()?.status));
    expect(out.ok).toBe(true);
    expect(s.seen).toEqual(['confirmed']);
    expect(during).toBe('dispatched'); // not yet confirmed while storing
    expect(s.status()).toMatchObject({ status: 'confirmed', remoteId: 'remote_1' });
  });

  it('a failed store leaves the effect unknown with its remote ID, so it can be reconciled and replayed', async () => {
    const s = setup();
    const out = await s.run(() => {
      throw new Error('disk full');
    });
    expect(out).toMatchObject({ ok: false, failure: { state: 'uncertain_effect' } });
    expect(s.status()).toMatchObject({ status: 'unknown', remoteId: 'remote_1', detail: { reason: expect.stringMatching(/result not stored/) } });
  });

  it('an invalid result after confirming also leaves it unknown', async () => {
    const s = setup(() => ({ nope: true }));
    expect(await s.run()).toMatchObject({ ok: false, failure: { state: 'invalid_result' } });
    expect(s.status()?.status).toBe('unknown');
  });
});

describe('memory seed hook', () => {
  it('calls the memory lane seed for each habitat inside its seeding transaction', () => {
    const { store } = clockedStore();
    const calls: string[] = [];
    const fixture = { id: 'hab_a', name: 'A (fictional)', dataOrigin: 'fictional' as const, city: 'Halifax', zone: 'America/Halifax', description: 'a', history: [] };
    seedHabitat(store, fixture, (s, habitatId) => {
      calls.push(habitatId);
      s.memory(habitatId).add(claim('seeded from history'));
    });
    expect(calls).toEqual(['hab_a']);
    expect(store.memory('hab_a').list()).toHaveLength(1);
    expect(() => seedHabitat(store, fixture, () => { throw new Error('bad import'); })).toThrow(/bad import/);
  });
});

describe('lifecycle hook', () => {
  it('starts services with the shared executor and stops them in reverse order', async () => {
    const { store } = clockedStore();
    const order: string[] = [];
    const mk = (name: string): HostService => ({
      name,
      async start(host) {
        order.push(`start:${name}`);
        const out = await host.execute({ capability: 'none.here', args: {} }, { habitatId: 'hab_a', actor: { kind: 'job', id: 'ses_1' }, deadline: T0, budget: {} });
        order.push(out.ok ? 'ok' : out.failure.state);
      },
      stop: () => void order.push(`stop:${name}`),
    });
    const log = { info() {}, warn() {}, error() {} };
    const registry = new Registry([]);
    const stop = await startServices([mk('a'), mk('b')], { store, registry, provider: { info: { id: 'f', label: 'F', kind: 'fixture', modalities: ['text'], toolCalling: false, egress: false }, async *propose() {} }, recall: loadRecall(store), now: () => new Date(T0), fetch, log, deps: { store, registry } });
    await stop();
    expect(order).toEqual(['start:a', 'unknown_capability', 'start:b', 'unknown_capability', 'stop:b', 'stop:a']);
    expect(() => discoverServices({ './bad/service.ts': { default: {} as HostService } })).toThrow(/HostService/);
  });
});

describe('turn and artifact contracts', () => {
  it('accepts selected media IDs (max 4) and every new stream event', () => {
    expect(TurnRequest.parse({ text: 'look' }).mediaIds).toEqual([]);
    expect(TurnRequest.safeParse({ text: 'look', mediaIds: ['a', 'b', 'c', 'd', 'e'] }).success).toBe(false);
    const events = [
      { type: 'text.delta', delta: 'That blue' },
      { type: 'work', work: { jobId: 'job_1', kind: 'intention.check', status: 'queued', note: 'I will look again at nine.' } },
      { type: 'receipt', receipt: { effectKey: 'k', capability: 'task.create', verb: 'created', destination: 'todoist:project/1', status: 'confirmed', remoteId: 't1', remoteUrl: null, execution: 'simulated', at: T0 } },
      { type: 'turn.cancelled', turnId: 'turn_1', at: T0, reason: 'person stopped it' },
      {
        type: 'approval.required', callId: 'call_1',
        approval: { id: 'apr_1', habitatId: 'hab_a', capability: 'task.create', effect: 'write', target: 'todoist:project/1', payload: {}, payloadFingerprint: 'sha256:x', status: 'pending', createdAt: T0, expiresAt: T0, approvedAt: null, consumedAt: null },
      },
    ];
    for (const e of events) expect(TurnEvent.safeParse(e).success, e.type).toBe(true);
  });

  it('keeps providerState on tool calls inside the turn and strips it from streamed events', () => {
    const state = { encrypted: 'opaque' };
    expect(InferenceStep.parse({ type: 'tool_call', capability: 'sky.position', args: {}, providerState: state })).toMatchObject({ providerState: state });
    expect(InferenceItem.parse({ type: 'tool_call', callId: 'call_1', capability: 'sky.position', args: {}, providerState: state })).toMatchObject({ providerState: state });
    expect(TurnEvent.parse({ type: 'tool.proposed', callId: 'call_1', capability: 'sky.position', args: {}, providerState: state })).not.toHaveProperty('providerState');
  });

  it('stores and reads back each new artifact kind', () => {
    const { store } = clockedStore();
    const provenance = { source: { name: 'Frankenstein' }, retrievedAt: T0, rights: { status: 'original' as const, credit: 'Original' }, sensitivity: 'personal' as const, dataOrigin: 'fictional' as const, execution: 'local' as const };
    const payloads: Record<string, unknown> = {
      tarot: { deck: { name: 'Stitched Deck', version: '1' }, drawId: 'draw_1', spread: 'one card', tradition: 'Rider-Waite-Smith structure, original prompts', cards: [{ position: 'now', card: 'The Star', arcana: 'major', reversed: false, prompt: 'What are you quietly hoping for?' }], drawnAt: T0 },
      chart: { xAxis: { label: 'Night', unit: 'date' }, yAxis: { label: 'Sleep', unit: 'h' }, series: [{ name: 'sleep', points: [{ x: T0, y: 6.5 }, { x: '2026-12-04T12:00:00.000Z', y: null }] }], summary: 'One night of 6.5 hours, then a gap.' },
      story: { storyId: 'lantern', nodeId: 'start', text: 'Two doors.', choices: [{ id: 'left', label: 'The blue door' }] },
      nutrition: { food: { name: 'Oatcake' }, amount: { quantity: 2, unit: 'piece' }, confirmedByPerson: true, feeling: 'full and calm' },
      note: { format: 'markdown', body: '# Owls', path: 'exhibits/owls.md', root: 'Notebook' },
      research: { question: 'Who painted the owl?', status: 'done', findings: [{ text: 'Attributed to …', citations: [{ name: 'The Met', url: 'https://www.metmuseum.org/' }] }] },
      invitation: { invitationId: 'inv_1', question: 'Shall I watch the sky?', reason: 'Kp rose to 6.', status: 'pending' },
    };
    for (const [kind, payload] of Object.entries(payloads)) {
      const stored = store.insertArtifact(Artifact.parse({ id: 'x', kind, title: kind, payload, provenance }), { habitatId: 'hab_a' });
      expect(store.getArtifact('hab_a', stored.artifact.id)?.artifact.kind).toBe(kind);
    }
  });

  it('migrates a version-4 database: turns keep their rows and may now be cancelled', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = OFF');
    for (const m of migrations.filter((m) => m.version <= 4)) db.exec(m.sql);
    db.pragma('user_version = 4');
    db.exec(`INSERT INTO habitats VALUES ('hab_a','A','fictional','Chicago','America/Chicago','a','2026-12-01T00:00:00.000Z');
      INSERT INTO turns VALUES ('turn_1','hab_a',NULL,'owl','{}','completed','2026-12-01T00:00:00.000Z',NULL);
      INSERT INTO turn_messages (turn_id, habitat_id, role, text, created_at) VALUES ('turn_1','hab_a','person','owl','2026-12-01T00:00:00.000Z');`);
    migrate(db);
    db.pragma('foreign_keys = ON');
    expect(db.prepare(`SELECT count(*) c FROM turn_messages WHERE turn_id='turn_1'`).get()).toEqual({ c: 1 });
    db.prepare(`UPDATE turns SET status='cancelled' WHERE id='turn_1'`).run();
    expect(() => db.prepare(`INSERT INTO turn_messages (turn_id, habitat_id, role, text, created_at) VALUES ('turn_x','hab_a','person','x','t')`).run()).toThrow(/FOREIGN KEY/);
  });
});
