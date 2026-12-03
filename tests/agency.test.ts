import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClaimInput, HostContext, IntentionInput } from '../src/shared/contracts';
import { buildApp } from '../src/server/app';
import { configureConnectors } from '../src/server/connectors';
import type { FixtureRemote } from '../src/server/connectors/fixture-transport';
import { execute, resolveTarget } from '../src/server/executor';
import { payloadFingerprint } from '../src/server/fingerprint';
import { fixtureProvider } from '../src/server/inference/fixture';
import { loadRecall, type ServiceHost } from '../src/server/lifecycle';
import { reconcileUnknownEffects } from '../src/server/reconcile';
import { discoverOrgans } from '../src/server/registry';
import { openStore, type Store } from '../src/server/store';
import { visibleInvitations } from '../src/server/work/invite';
import { WorkService } from '../src/server/work/service';
import { recordedFetch } from './helpers/recorded';

/**
 * Agency lane, offline. Sky forecasts are the dated Open-Meteo recordings (2026-12-03T21:01Z),
 * museum answers the dated Met recording for q=owl, nature answers the dated iNaturalist
 * recording for "barn owl" (served here for q=owl too, labelled as a stand-in), and Todoist is
 * the fixture transport (simulated, fictional). No request leaves the machine.
 */
const registry = discoverOrgans();
const H = 'hab_test';
const silent = { info() {}, warn() {}, error() {} };

const meteo = new Map<string, unknown>();
for (const f of readdirSync('tests/recorded/open-meteo')) {
  const r = JSON.parse(readFileSync(`tests/recorded/open-meteo/${f}`, 'utf8'));
  meteo.set(r.request, r.response);
}
const barnOwl = JSON.parse(readFileSync('tests/recorded/inaturalist/taxa-barn-owl.json', 'utf8')).response;
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

function world(opts: { gate?: Promise<void> } = {}) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    calls.push(url.host);
    if (url.host.endsWith('open-meteo.com')) {
      const body = meteo.get(String(input));
      if (!body) throw new TypeError(`no recording for ${input}`);
      return json(body);
    }
    if (url.host === 'api.inaturalist.org') {
      await opts.gate;
      return json(barnOwl); // stand-in: the barn-owl recording answers q=owl
    }
    return recordedFetch(input);
  }) as typeof fetch;
  return { calls, fetch: fetchImpl };
}

function setup(file = ':memory:', clock = { now: new Date('2026-12-04T20:00:00.000Z') }, fetchImpl: typeof fetch = world().fetch) {
  const store = openStore(file, () => clock.now);
  store.upsertHabitat({ id: H, name: 'Test (fictional)', dataOrigin: 'fictional', city: 'Phoenix', zone: 'America/Phoenix', description: 't' });
  const now = () => clock.now;
  const host: ServiceHost = {
    store,
    registry,
    provider: fixtureProvider,
    recall: loadRecall(store, now),
    now,
    fetch: fetchImpl,
    log: silent,
    execute: (r, h, s, p) => execute({ store, registry, now, fetch: fetchImpl }, r, h, s, p),
  };
  return { store, host, clock };
}

async function started(host: ServiceHost, owner: string) {
  const svc = new WorkService({ tickMs: 0, owner, leaseMs: 60_000 });
  svc.start(host);
  return svc;
}

const PHX = { place: { name: 'Phoenix', latitudeDeg: 33.4484, longitudeDeg: -112.074 }, zone: 'America/Phoenix' };
const skyIntention = (over: Partial<IntentionInput> = {}): IntentionInput => ({
  outcome: 'Tell me when the sky over Phoenix is clear enough to look for Orion',
  trigger: { kind: 'time', everyMinutes: 60, description: 'hourly' },
  nextCheckAt: '2026-12-04T19:00:00.000Z',
  expiresAt: '2026-12-10T00:00:00.000Z',
  allowedCapabilities: ['sky.viewing'],
  bound: { maxCostUsd: 0, maxDurationMs: 30_000, maxCalls: 2 },
  watch: { capability: 'sky.viewing', args: PHX, localDate: true },
  ...over,
});

const claim = (text: string, at: string, over: Partial<ClaimInput> = {}): ClaimInput => ({
  text,
  source: { kind: 'import', id: `entry-${at}` },
  author: { kind: 'person', id: 'ses_test' },
  observationClass: 'user_report',
  domain: 'dreams',
  effective: { at },
  dataOrigin: 'fictional',
  consentFutureUse: true,
  ...over,
});

afterEach(() => configureConnectors());

describe('standing intention: clear viewing window from sky.viewing', () => {
  it('checks with the foreground executor, offers once per night with a reason, and never offers an ended window', async () => {
    const { store, host, clock } = setup();
    const svc = await started(host, 'w1');
    const i = store.work(H).addIntention('ses_test', skyIntention());

    const first = await svc.tick();
    expect(first).toMatchObject({ enqueued: 1, ran: [{ kind: 'intention.check', outcome: 'succeeded' }] });
    const [inv] = store.work(H).listInvitations();
    expect(inv).toMatchObject({ intentionId: i.id, subject: `intention:${i.id}`, changeKey: 'clear-window|2026-12-04@00:00-06:00', expiresAt: '2026-12-05T13:00:00.000Z' });
    expect(inv!.question).toMatch(/Phoenix looks clear from 00:00 to 06:00 tonight/);
    expect(inv!.reason).toMatch(/You asked: "Tell me when the sky over Phoenix.*Open-Meteo.*\(live, retrieved/);

    // Same night again: no second invitation.
    clock.now = new Date('2026-12-04T21:30:00.000Z');
    await svc.tick();
    expect(store.work(H).listInvitations()).toHaveLength(1);

    // The server was down overnight: many hourly checks were missed. One check runs, for the current night,
    // and last night's invitation is past its window, so it is not shown.
    await svc.stop();
    clock.now = new Date('2026-12-05T15:00:00.000Z');
    const svc2 = await started(host, 'w2');
    const after = await svc2.tick();
    expect(after.enqueued).toBe(1);
    const due = store.work(H).dueInvitations(clock.now.toISOString());
    expect(due.map((v) => v.changeKey)).toEqual(['clear-window|2026-12-05@19:00-07:00']);
    await svc2.stop();
  });

  it('a dismissed subject stays quiet on later nights until reopened; quiet hours hold it', async () => {
    const { store, host, clock } = setup();
    const svc = await started(host, 'w1');
    const i = store.work(H).addIntention('ses_test', skyIntention());
    await svc.tick();
    const [inv] = store.work(H).listInvitations();
    store.work(H).setInvitationStatus(inv!.id, 'dismissed');
    clock.now = new Date('2026-12-05T15:00:00.000Z');
    store.work(H).setNextCheck(i.id, clock.now.toISOString());
    const r = await svc.tick();
    expect(store.work(H).listInvitations()).toHaveLength(1);
    expect(store.work(H).listJobs(['succeeded']).at(-1)?.result).toMatchObject({ offered: false, why: expect.stringMatching(/dismissed "clear-window"/) });

    store.work(H).setInvitationStatus(inv!.id, 'pending'); // reopen
    clock.now = new Date('2026-12-05T16:00:00.000Z');
    store.work(H).setNextCheck(i.id, clock.now.toISOString());
    await svc.tick();
    const fresh = store.work(H).listInvitations().find((v) => v.changeKey === 'clear-window|2026-12-05@19:00-07:00')!;
    expect(fresh).toBeDefined();
    expect(r.ran).toHaveLength(1);

    // 23:00 in Phoenix, inside 22:00-07:00 quiet hours: held for respect_quiet_hours.
    store.work(H).setQuietHours({ start: '22:00', end: '07:00' });
    expect(visibleInvitations(store, H, new Date('2026-12-06T06:00:00.000Z'), false)).toMatchObject({ invitations: [], held: 1 });
    expect(visibleInvitations(store, H, new Date('2026-12-05T20:00:00.000Z'), false).invitations.map((v) => v.id)).toEqual([fresh.id]);
    await svc.stop();
  });

  it('refuses a write capability for background work, and pauses when its evidence is withdrawn', async () => {
    const { store, host } = setup();
    const svc = await started(host, 'w1');
    const curiosity = store.memory(H).add(claim('I want to see Orion from the desert this winter', '2026-12-01T00:00:00.000Z', { domain: 'interests' }));
    const i = store.work(H).addIntention('ses_test', skyIntention({ evidenceRefs: [curiosity.id] }));
    store.memory(H).setStatus(curiosity.id, 'withdrawn', 'not any more');
    await svc.tick();
    expect(store.work(H).getIntention(i.id)?.status).toBe('paused');
    expect(store.work(H).listInvitations()).toEqual([]);

    store.work(H).addIntention('ses_test', skyIntention({ allowedCapabilities: ['task.create'], watch: { capability: 'task.create', args: { content: 'x' }, localDate: false } }));
    const r = await svc.tick();
    expect(r.ran[0]!.outcome).toBe('failed');
    expect(store.work(H).listJobs(['failed'])[0]?.lastError).toMatch(/task.create is a write; background checks only read/);
    expect(store.effects(H).list()).toEqual([]);
    await svc.stop();
  });
});

describe('standing intention: a returning dream motif from memory claims', () => {
  it('offers when a word returns in the person\'s own entries on different days, citing them', async () => {
    const { store, host, clock } = setup();
    const svc = await started(host, 'w1');
    const m = store.memory(H);
    const a = m.add(claim('A heron stood in the ferry office and read the tide table aloud.', '2026-11-20T07:00:00.000Z'));
    m.add(claim('Copper pans hanging over a frozen river.', '2026-11-25T07:00:00.000Z'));
    m.add(claim('Guess: the ferry means a choice.', '2026-11-26T07:00:00.000Z', { author: { kind: 'creature', id: 'frankenstein' }, observationClass: 'model_inference' }));
    store.work(H).addIntention('ses_test', { ...skyIntention(), watch: null, allowedCapabilities: [], trigger: { kind: 'change', domain: 'dreams', description: 'new dream entries' }, outcome: 'Tell me if something keeps coming back in my dreams' });
    await svc.tick();
    expect(store.work(H).listInvitations()).toEqual([]); // "ferry" twice, but one is a model guess

    const b = m.add(claim('The ferry again, this time with no one aboard.', '2026-12-02T07:00:00.000Z'));
    clock.now = new Date('2026-12-04T20:10:00.000Z');
    for (const i of store.work(H).listIntentions()) store.work(H).setNextCheck(i.id, clock.now.toISOString());
    await svc.tick();
    const [inv] = store.work(H).listInvitations();
    expect(inv).toMatchObject({ changeKey: `motif:ferry|${b.id}`, evidenceRefs: [a.id, b.id] });
    expect(inv!.question).toMatch(/"ferry" is back: 2 of your entries since 2026-11-20, the latest on 2026-12-02/);
    expect(inv!.reason).toMatch(/your own entries; I have not interpreted them/);
    await svc.stop();
  });
});

describe('standing intention: the motif follows the intention\'s own words', () => {
  it('names the short word the person asked about, not the most recent repeated word', async () => {
    const { store, host, clock } = setup();
    const svc = await started(host, 'w1');
    const m = store.memory(H);
    m.add(claim('An owl on the mantel and a blue door.', '2026-11-20T07:00:00.000Z'));
    const b = m.add(claim('The owl again, and the blue door open.', '2026-11-25T07:00:00.000Z'));
    m.add(claim('A blue door once more at the end of the street.', '2026-12-02T07:00:00.000Z'));
    store.work(H).addIntention('ses_test', { ...skyIntention(), watch: null, allowedCapabilities: [], trigger: { kind: 'change', domain: 'dreams', description: 'new dream entries' }, outcome: 'Tell me if the owl keeps coming back' });
    clock.now = new Date('2026-12-04T20:10:00.000Z');
    for (const i of store.work(H).listIntentions()) store.work(H).setNextCheck(i.id, clock.now.toISOString());
    await svc.tick();
    const [inv] = store.work(H).listInvitations();
    expect(inv).toMatchObject({ changeKey: `motif:owl|${b.id}` });
    expect(inv!.question).toMatch(/"owl" is back: 2 of your entries/);
    await svc.stop();
  });
});

describe('research delegation: a resumable child job with its own budget', () => {
  const researchIntention = (): IntentionInput => ({
    outcome: 'Find out what owls look like in art and in the field',
    trigger: { kind: 'time', description: 'once' },
    nextCheckAt: null,
    expiresAt: '2026-12-10T00:00:00.000Z',
    allowedCapabilities: ['museum.find', 'nature.find', 'books.find'],
    bound: { maxCostUsd: 0, maxDurationMs: 300_000, maxCalls: 4 },
  });

  it('refuses a wider scope or budget than its parent intention', async () => {
    const { store } = setup();
    const { assignResearch } = await import('../src/server/work/research');
    const i = store.work(H).addIntention('ses_test', researchIntention());
    expect(assignResearch(store, registry, H, { intentionId: i.id, question: 'owl', capabilities: ['museum.find', 'music.find'] })).toMatchObject({ ok: false, message: expect.stringMatching(/outside this intention/) });
    expect(assignResearch(store, registry, H, { intentionId: i.id, question: 'owl', capabilities: ['museum.find', 'nature.find'], maxCalls: 9 })).toMatchObject({ ok: false, message: expect.stringMatching(/At most 4 calls/) });
    expect(assignResearch(store, registry, H, { intentionId: i.id, question: 'owl', capabilities: ['museum.find', 'museum.find'] })).toMatchObject({ ok: false, message: expect.stringMatching(/at least two/) });
  });

  it('survives a crash mid-run: resumes from its checkpoint, never repeats a finished source, and offers the result later', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fk-research-'));
    const file = join(dir, 'h.db');
    const opened: Store[] = [];
    try {
      let open!: () => void;
      const gate = new Promise<void>((r) => (open = r));
      const w = world({ gate });
      const clock = { now: new Date('2026-12-04T20:00:00.000Z') };
      const one = setup(file, clock, w.fetch);
      opened.push(one.store);
      const { assignResearch } = await import('../src/server/work/research');
      const i = one.store.work(H).addIntention('ses_test', researchIntention());
      const assigned = assignResearch(one.store, registry, H, { intentionId: i.id, question: 'owl', capabilities: ['museum.find', 'nature.find'] });
      if (!assigned.ok) throw new Error(assigned.message);
      expect(assigned.job).toMatchObject({ kind: 'research.assignment', intentionId: i.id, status: 'queued' });

      const svcA = await started(one.host, 'worker-A');
      const ticking = svcA.tick();
      await vi.waitFor(() => expect(w.calls).toContain('api.inaturalist.org'));
      const mid = one.store.work(H).getJob(assigned.job.id)!;
      expect(mid).toMatchObject({ status: 'leased', leaseOwner: 'worker-A' });
      expect((mid.checkpoint as { done: unknown[] }).done).toHaveLength(1); // the museum answer is checkpointed
      await svcA.stop(); // the process dies mid-call: nothing more is written
      expect((await ticking).ran[0]!.outcome).toBe('abandoned');
      one.store.close();

      // Restart stand-in: a second store connection and a fresh service incarnation in this test process (not a child process); no provider conversation exists.
      open();
      clock.now = new Date(clock.now.getTime() + 61_000); // the dead lease expires
      const two = setup(file, clock, w.fetch);
      opened.push(two.store);
      const svcB = await started(two.host, 'worker-B');
      const r = await svcB.tick();
      expect(r.ran).toEqual([{ jobId: assigned.job.id, kind: 'research.assignment', outcome: 'succeeded' }]);
      const job = two.store.work(H).getJob(assigned.job.id)!;
      expect(job).toMatchObject({ status: 'succeeded', attempts: 2 });
      const metSearches = w.calls.filter((h) => h === 'collectionapi.metmuseum.org').length;
      // The museum step ran once (search + objects), before the crash only.
      expect(metSearches).toBe(w.calls.slice(0, w.calls.indexOf('api.inaturalist.org')).filter((h) => h === 'collectionapi.metmuseum.org').length);

      const artifact = two.store.getArtifact(H, (job.result as { artifactId: string }).artifactId)!;
      expect(artifact.artifact.kind).toBe('research');
      const p = artifact.artifact.payload as { status: string; findings: { citations: { name: string; url?: string }[] }[]; summary: string };
      expect(p.status).toBe('done');
      expect(p.findings).toHaveLength(2);
      expect(p.findings.every((f) => f.citations.length > 0)).toBe(true);
      expect(artifact.artifact.provenance.note).toMatch(/background work lane, as its own job through the same executor, with no separate model or runtime/);

      const [inv] = two.store.work(H).listInvitations();
      expect(inv).toMatchObject({ subject: `research:${job.id}`, evidenceRefs: [artifact.artifact.id] });
      expect(inv!.question).toMatch(/research on "owl" is back/);
      await svcB.stop();
      two.store.close();
    } finally {
      for (const s of opened) if (s.db.open) s.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Todoist reconcile: crash after dispatch, restart, exactly one remote create', () => {
  const NOW = new Date('2026-12-03T12:00:00.000Z');
  const host = (): HostContext => ({ habitatId: H, actor: { kind: 'person', id: 'ses_test' }, turnId: 'turn_1', deadline: new Date(NOW.getTime() + 600_000).toISOString(), budget: {} });
  const args = { content: 'Fixture: return the library book', description: 'Synthetic task for the crash test.' };
  function approve(store: Store) {
    const organ = registry.get('task.create')!;
    const parsed = organ.args.parse(args);
    const t = resolveTarget(organ, parsed);
    if (!t.ok) throw new Error(t.message);
    const a = store.createApproval({ habitatId: H, actorId: 'ses_test', capability: 'task.create', effect: 'write', target: t.target, payload: parsed, payloadFingerprint: payloadFingerprint('task.create', t.target, parsed), ttlMs: 600_000 });
    store.approve(H, 'ses_test', a.id);
  }
  const fresh = (file: string) => {
    const s = openStore(file, () => NOW);
    s.upsertHabitat({ id: H, name: 'Test (fictional)', dataOrigin: 'fictional', city: 'Chicago', zone: 'America/Chicago', description: 't' });
    return s;
  };

  it('adopts the one matching task by an independent read; a retry replays without a second add-tasks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fk-crash-'));
    try {
      const remote: FixtureRemote = { tasks: new Map() };
      const log: string[] = [];
      let answer!: () => void;
      const held = new Promise<void>((r) => (answer = r));
      await configureConnectors({ mode: 'fixture', now: () => NOW, scripts: { todoist: { log, remote, hold: { 'add-tasks': held } } } });
      const before = fresh(join(dir, 'live.db'));
      approve(before);
      const inflight = execute({ registry, store: before, now: () => NOW }, { capability: 'task.create', args }, host());
      await vi.waitFor(() => expect(log).toContain('add-tasks'));
      expect(remote.tasks.size).toBe(1); // applied upstream; the answer never arrives
      expect(before.effects(H).list()[0]?.status).toBe('dispatched');
      // The process dies now: this is the disk it leaves behind.
      const crashed = join(dir, 'crashed.db');
      before.db.exec(`VACUUM INTO '${crashed.replace(/'/g, "''")}'`);
      answer();
      await inflight; // the dead process's own copy is discarded
      before.close();

      // Restart against the same (fake) Todoist account.
      await configureConnectors({ mode: 'fixture', now: () => NOW, scripts: { todoist: { log, remote } } });
      const after = openStore(crashed, () => NOW);
      expect(after.markInterruptedDispatches()).toBe(1);
      const report = await reconcileUnknownEffects({ store: after, registry, now: () => NOW });
      expect(report).toMatchObject({ checked: 1, confirmed: 1 });
      const [taskId] = [...remote.tasks.keys()];
      const effect = after.effects(H).list()[0]!;
      expect(effect).toMatchObject({ status: 'confirmed', remoteId: taskId, detail: { reconciled: { read: 'find-tasks', matches: 1 } } });
      expect(log).toContain('find-tasks');

      // The person asks again with the same approval in the same turn: it is replayed from a read.
      approve(after);
      const again = await execute({ registry, store: after, now: () => NOW }, { capability: 'task.create', args }, host());
      if (!again.ok) throw new Error(again.failure.message);
      expect(again.result.content).toMatchObject({ status: 'verified', externalId: taskId });
      expect(log.filter((t) => t === 'add-tasks')).toHaveLength(1);
      expect(remote.tasks.size).toBe(1);
      after.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('needs a person for two identical tasks, or for none (a completed task is not listed)', async () => {
    const remote: FixtureRemote = { tasks: new Map() };
    await configureConnectors({ mode: 'fixture', now: () => NOW, scripts: { todoist: { remote } } });
    const store = fresh(':memory:');
    const fp = payloadFingerprint('task.create', 'todoist:project/FIXTUREproj00001', args);
    const ledger = store.effects(H);
    ledger.claim({ effectKey: 'task.create:turn_1:aaaabbbbcccc', capability: 'task.create', destination: 'todoist:project/FIXTUREproj00001', payloadFingerprint: fp });
    ledger.update('task.create:turn_1:aaaabbbbcccc', { status: 'unknown' });
    expect(await reconcileUnknownEffects({ store, registry, now: () => NOW })).toMatchObject({ needsReview: 1 });
    expect(ledger.list()[0]).toMatchObject({ status: 'needs_review', detail: { reconciled: { matches: 0 } } });

    const two = fresh(':memory:');
    for (const id of ['FIXTUREtask00007', 'FIXTUREtask00008']) remote.tasks.set(id, { ...args, projectId: 'FIXTUREproj00001', addedAt: NOW.toISOString() });
    two.effects(H).claim({ effectKey: 'task.create:turn_1:ddddeeeeffff', capability: 'task.create', destination: 'todoist:project/FIXTUREproj00001', payloadFingerprint: fp });
    two.effects(H).update('task.create:turn_1:ddddeeeeffff', { status: 'dispatched' });
    two.effects(H).update('task.create:turn_1:ddddeeeeffff', { status: 'unknown' });
    expect(await reconcileUnknownEffects({ store: two, registry, now: () => NOW })).toMatchObject({ needsReview: 1 });
    expect(two.effects(H).list()[0]).toMatchObject({ detail: { reconciled: { matches: 2, inDispatchWindow: 2, reason: 'several identical tasks were added in the dispatch window' } } });
  });

  it('never adopts an identical task that existed before the attempt (the create may not have happened)', async () => {
    const remote: FixtureRemote = { tasks: new Map([['FIXTUREtask00009', { ...args, projectId: 'FIXTUREproj00001', addedAt: '2026-12-02T09:00:00.000Z' }]]) };
    await configureConnectors({ mode: 'fixture', now: () => NOW, scripts: { todoist: { remote } } });
    const store = fresh(':memory:');
    const fp = payloadFingerprint('task.create', 'todoist:project/FIXTUREproj00001', args);
    const ledger = store.effects(H);
    ledger.claim({ effectKey: 'task.create:turn_1:111122223333', capability: 'task.create', destination: 'todoist:project/FIXTUREproj00001', payloadFingerprint: fp });
    ledger.update('task.create:turn_1:111122223333', { status: 'dispatched' });
    store.markInterruptedDispatches();
    expect(await reconcileUnknownEffects({ store, registry, now: () => NOW })).toMatchObject({ confirmed: 0, needsReview: 1 });
    expect(ledger.list()[0]).toMatchObject({ status: 'needs_review', remoteId: null, detail: { reconciled: { matches: 1, inDispatchWindow: 0 } } });
  });
});

describe('work routes', () => {
  it('creates intentions, refuses background writes, assigns research, lists invitations and quiet hours', async () => {
    const { store } = setup();
    const app = await buildApp({ services: { store, registry, provider: fixtureProvider, defaultHabitatId: H, now: () => new Date('2026-12-04T20:00:00.000Z'), fetch: world().fetch } });
    const cookie = (await app.inject({ method: 'GET', url: '/api/session' })).headers['set-cookie'] as string;
    const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as object, headers: { cookie: cookie.split(';')[0]! } });

    expect((await call('POST', '/api/work/intentions', skyIntention({ allowedCapabilities: ['task.create'], watch: null }))).statusCode).toBe(400);
    const created = await call('POST', '/api/work/intentions', { ...skyIntention(), allowedCapabilities: ['sky.viewing', 'museum.find', 'nature.find'] });
    expect(created.statusCode).toBe(201);
    const i = created.json();
    expect((await call('GET', '/api/work/intentions')).json().intentions).toHaveLength(1);

    const job = await call('POST', '/api/work/jobs', { intentionId: i.id, question: 'owl', capabilities: ['museum.find', 'nature.find'] });
    expect(job.statusCode).toBe(201);
    expect((await call('GET', '/api/work/jobs?status=queued')).json().jobs.map((j: { id: string }) => j.id)).toEqual([job.json().id]);

    const inv = store.work(H).offerInvitation({ intentionId: i.id, subject: `intention:${i.id}`, changeKey: 'clear-window|2026-12-04', question: 'Look up tonight?', reason: 'Clear sky.' }).invitation;
    expect((await call('GET', '/api/invitations')).json()).toMatchObject({ invitations: [{ id: inv.id }], held: 0 });
    expect((await call('POST', `/api/invitations/${inv.id}`, { action: 'snooze', until: '2026-12-04T22:00:00.000Z' })).json()).toMatchObject({ status: 'snoozed' });
    expect((await call('PUT', '/api/invitations/quiet-hours', { start: '22:00', end: '07:00' })).json()).toEqual({ start: '22:00', end: '07:00' });
    expect((await call('GET', '/api/invitations/quiet-hours')).json()).toEqual({ start: '22:00', end: '07:00' });

    expect((await call('POST', `/api/work/intentions/${i.id}`, { action: 'cancel' })).json()).toMatchObject({ status: 'cancelled' });
    expect(store.work(H).getJob(job.json().id)?.status).toBe('cancelled');
    await app.close();
  });
});
