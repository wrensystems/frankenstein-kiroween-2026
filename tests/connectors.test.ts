import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Artifact, HostContext, Outcome, StoredArtifact } from '../src/shared/contracts';
import { configureConnectors, todoist, underself } from '../src/server/connectors';
import type { FixtureScript } from '../src/server/connectors/fixture-transport';
import { compareSchema } from '../src/server/connectors/schema-compat';
import { execute, requiresApproval, resolveTarget } from '../src/server/executor';
import { payloadFingerprint } from '../src/server/fingerprint';
import { fixtureProvider } from '../src/server/inference/fixture';
import { discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';
import DreamArtifact from '../src/client/artifacts/dream';
import TaskArtifact from '../src/client/artifacts/task';

// Fixture transport only: no network, no credentials. Every service answer comes from
// fixtures/connectors (documented examples) and is simulated and fictional.
const NOW = new Date('2026-12-03T12:00:00.000Z');
const HEARD = 'In the dream I was teaching a heron to read a tide table beside a closed ferry office. The heron kept correcting my arithmetic.';
const D1 = '00000000-0000-4000-8000-00000000d001';

let store: ReturnType<typeof openStore>;
const registry = discoverOrgans();

function host(turnId = 'turn_1'): HostContext {
  return { habitatId: 'hab_test', actor: { kind: 'person', id: 'ses_test' }, turnId, deadline: new Date(NOW.getTime() + 600_000).toISOString(), budget: {} };
}
// effects.turn_id references turns, so a call made on behalf of a turn needs that turn to exist.
const started = new WeakMap<object, Set<string>>();

/** The person previews and approves one exact write, as POST /api/approvals and /approve do. */
function approve(capability: string, args: unknown) {
  const organ = registry.get(capability)!;
  const parsed = organ.args.parse(args);
  const target = resolveTarget(organ, parsed);
  if (!target.ok) throw new Error(target.message);
  const preview = store.createApproval({
    habitatId: 'hab_test',
    actorId: 'ses_test',
    capability,
    effect: organ.effect,
    target: target.target,
    payload: parsed,
    payloadFingerprint: payloadFingerprint(capability, target.target, parsed),
    ttlMs: 600_000,
  });
  store.approve('hab_test', 'ses_test', preview.id);
}

/** Runs a capability through the executor. A write gets its own approval unless `approved` is false. */
const run = (capability: string, args: unknown, turnId = 'turn_1', approved = true) => {
  const seen = started.get(store) ?? started.set(store, new Set()).get(store)!;
  if (!seen.has(turnId)) {
    store.startTurn({ id: turnId, habitatId: 'hab_test', sessionId: null, text: 'test', provider: fixtureProvider.info });
    seen.add(turnId);
  }
  if (approved && requiresApproval(registry.get(capability)!.effect)) approve(capability, args);
  return execute({ registry, store, now: () => NOW }, { capability, args }, host(turnId));
};

async function configure(scripts: { underself?: FixtureScript; todoist?: FixtureScript } = {}) {
  await configureConnectors({ mode: 'fixture', now: () => NOW, scripts });
}

function ok(o: Outcome) {
  if (!o.ok) throw new Error(`expected success, got ${o.failure.state}: ${o.failure.message}`);
  return o.result;
}
function failure(o: Outcome) {
  if (o.ok) throw new Error('expected a failure');
  return o.failure;
}

function freshStore() {
  const s = openStore(':memory:');
  s.upsertHabitat({ id: 'hab_test', name: 'Test (fictional)', dataOrigin: 'fictional', city: 'Chicago', zone: 'America/Chicago', description: 'test' });
  return s;
}

beforeEach(async () => {
  store = freshStore();
  await configure();
});
afterEach(() => configureConnectors());

describe('discovery and the adapter allowlist', () => {
  it('registers every mapped capability with a ready, simulated connection', async () => {
    const described = new Map((await registry.describe()).map((d) => [d.name, d]));
    for (const name of ['dream.list', 'dream.search', 'dream.get', 'dream.patterns', 'dream.record', 'dream.analyze', 'task.create', 'task.get']) {
      const d = described.get(name);
      expect(d, name).toBeDefined();
      expect(d!.connection.state).toBe('ready');
      expect(d!.connection.service).toMatch(/simulated by fixtures/);
    }
    expect(described.get('dream.record')!.effect).toBe('write');
    expect(described.get('task.get')!.effect).toBe('read');
  });

  it('initializes, lists tools and finds every mapped operation compatible', async () => {
    const us = await underself().connector.discover();
    expect([...us.values()].map((s) => s.status)).toEqual(Array(6).fill('enabled'));
    const td = await todoist().connector.discover();
    expect([...td.values()].map((s) => s.status)).toEqual(['enabled', 'enabled', 'enabled']); // add-tasks, fetch-object, find-tasks (reconcile)
  });

  it('reports a missing tool as a permission gap when the token is read only', async () => {
    await configure({ underself: { toolsList: 'underself.tools-list.read-only-scope' } });
    expect(failure(await run('dream.record', { text: HEARD }))).toMatchObject({ state: 'permission_missing' });
    expect(ok(await run('dream.list', {})).content).toMatchObject({ total: 3 });
  });

  it('disables only the operation whose schema changed', async () => {
    await configure({
      underself: {
        mutateTools: (tools) => tools.map((t) => (t.name === 'record_dream' ? { ...t, inputSchema: { ...t.inputSchema, required: ['text', 'mood'], properties: { ...t.inputSchema.properties, mood: { type: 'string' } } } } : t)),
      },
    });
    const f = failure(await run('dream.record', { text: HEARD }));
    expect(f.state).toBe('disabled');
    expect(f.message).toMatch(/mood: now required/);
    expect(ok(await run('dream.list', {})).content).toMatchObject({ page: 1 });
  });

  it('disables Todoist task.get when fetch-object loses its id property', async () => {
    await configure({
      todoist: {
        mutateTools: (tools) => tools.map((t) => (t.name === 'fetch-object' ? { ...t, inputSchema: { type: 'object', properties: { type: t.inputSchema.properties.type }, required: ['type'] } } : t)),
      },
    });
    expect(failure(await run('task.get', { taskId: 'FIXTUREtask00001' })).state).toBe('disabled');
    // The read-back is off, so the write is refused before anything is claimed or sent (N4).
    expect(failure(await run('task.create', { content: 'Fixture: still works' })).state).toBe('disabled');
    expect(store.effects('hab_test').list()).toHaveLength(0);
  });

  it('compares schemas on type, enum, removed properties and new required fields', () => {
    const want = { type: 'object', always: ['a'], properties: { a: { type: 'string' }, b: { type: 'string', enum: ['x', 'y'] } } };
    const base = { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string', enum: ['x', 'y', 'z'] } }, required: ['a'] };
    expect(compareSchema(want, base)).toEqual([]);
    expect(compareSchema(want, { ...base, properties: { a: { type: 'number' }, b: base.properties.b } })).toHaveLength(1);
    expect(compareSchema(want, { ...base, properties: { a: base.properties.a } })).toEqual(['input.b: property was removed']);
    expect(compareSchema(want, { ...base, properties: { ...base.properties, b: { type: 'string', enum: ['x'] } } })[0]).toMatch(/no longer allows y/);
    expect(compareSchema(want, { ...base, required: ['a', 'b'] })[0]).toMatch(/now required/);
  });
});

describe('a normal call for each capability', () => {
  function expectSimulated(r: ReturnType<typeof ok>) {
    expect(r.provenance).toMatchObject({ execution: 'simulated', dataOrigin: 'fictional' });
    expect(r.provenance.note).toMatch(/Simulated/);
    for (const a of r.artifacts) expect(a.provenance).toMatchObject({ execution: 'simulated', dataOrigin: 'fictional' });
  }

  it('dream.list, dream.search, dream.get and dream.patterns', async () => {
    const list = ok(await run('dream.list', { limit: 2 }));
    expect(list.content).toMatchObject({ page: 1, dreams: [{ dreamId: D1, date: '2026-10-14', hasReading: true }, { date: '2026-10-09' }] });
    expectSimulated(list);

    const found = ok(await run('dream.search', { query: 'lighthouse' }));
    expect(found.content).toMatchObject({ total: 1, dreams: [{ dreamId: D1 }] });
    expectSimulated(found);

    const got = ok(await run('dream.get', { dreamId: D1 }));
    expect(got.artifacts[0]).toMatchObject({ kind: 'dream', payload: { dreamedOn: '2026-10-14', externalId: D1, interpretation: { author: 'service' } } });
    expectSimulated(got);

    const patterns = ok(await run('dream.patterns', { language: 'en' }));
    expect(patterns.content).toMatchObject({ innerMapLead: 'Explorer' });
    expectSimulated(patterns);
  });

  it('dream.record saves with analyze:false, reads back, then dream.analyze adds a reading', async () => {
    const log: string[] = [];
    await configure({ underself: { log } });
    const saved = ok(await run('dream.record', { text: HEARD, date: '2026-10-20' }));
    expect(saved.content).toMatchObject({ status: 'verified', readBack: 'matched', dreamId: '00000000-0000-4000-8000-00000000d004' });
    expect(log).toEqual(['record_dream', 'get_dream']);
    expectSimulated(saved);
    const dream = saved.artifacts[0] as Extract<Artifact, { kind: 'dream' }>;
    expect(dream.payload).toMatchObject({ status: 'verified', text: HEARD });

    const found = ok(await run('dream.search', { query: 'heron' }));
    expect(found.content).toMatchObject({ total: 1 });

    const read = ok(await run('dream.analyze', { dreamId: saved.artifacts[0]!.provenance.source.upstreamId }));
    expect(read.content).toMatchObject({ status: 'verified', readBack: 'matched' });
    expect((read.artifacts[0] as Extract<Artifact, { kind: 'dream' }>).payload.interpretation?.author).toBe('service');
    expectSimulated(read);
  });

  it('task.create writes once in the dedicated project, reads back by ID and task.get opens it', async () => {
    const log: string[] = [];
    await configure({ todoist: { log } });
    const made = ok(await run('task.create', { content: 'Fixture: read the tide table', description: 'Fictional errand.' }));
    expect(made.content).toMatchObject({ status: 'verified', readBack: 'matched', externalId: 'FIXTUREtask00001', task: { projectId: 'FIXTUREproj00001' } });
    expect(log).toEqual(['add-tasks', 'fetch-object']);
    expectSimulated(made);
    const art = made.artifacts[0] as Extract<Artifact, { kind: 'task' }>;
    expect(art.payload).toMatchObject({ status: 'verified', externalId: 'FIXTUREtask00001', link: undefined });

    const got = ok(await run('task.get', { taskId: 'FIXTUREtask00001' }));
    expect(got.content).toMatchObject({ task: { content: 'Fixture: read the tide table' } });
    expectSimulated(got);
  });

  it('replays an already verified action without a second write', async () => {
    const log: string[] = [];
    await configure({ todoist: { log } });
    const a = ok(await run('task.create', { content: 'Fixture: once only' }, 'turn_7'));
    const b = ok(await run('task.create', { content: 'Fixture: once only' }, 'turn_7'));
    expect(log.filter((t) => t === 'add-tasks')).toHaveLength(1);
    expect(b.content).toMatchObject({ status: 'verified', externalId: (a.content as { externalId: string }).externalId, message: expect.stringMatching(/already created once/) });
    expect(store.effects('hab_test').list()).toHaveLength(1);
  });

  it('refuses task.get for a task outside the dedicated project', async () => {
    // The fixture task sits in FIXTUREproj00001; point the adapter at another project.
    await configureConnectors({ mode: 'fixture', now: () => NOW, todoistProjectId: 'FIXTUREproj77777' });
    expect(failure(await run('task.get', { taskId: 'FIXTUREtask00001' }))).toMatchObject({ state: 'not_found', message: expect.stringMatching(/dedicated/) });
  });
});

describe('expired authorization', () => {
  it('maps an HTTP 401 to auth_expired, marks the connection expired and stops further calls', async () => {
    await configure({ underself: { scenarios: { list_dreams: 'underself.error.expired-authorization.http-401' } } });
    const f = failure(await run('dream.list', {}));
    expect(f).toMatchObject({ state: 'auth_expired' });
    expect(f.nextStep).toMatch(/Reconnect UnderSelf/);
    expect(underself().connection()).toMatchObject({ state: 'expired', nextStep: expect.stringMatching(/Reconnect/) });
    // The executor now refuses before any request is sent.
    expect(failure(await run('dream.get', { dreamId: D1 }))).toMatchObject({ state: 'auth_expired', nextStep: expect.stringMatching(/Reconnect/) });
  });

  it('treats the documented tool-level "connection has expired" sentence the same way', async () => {
    await configure({ underself: { scenarios: { list_dreams: 'underself.error.expired-authorization.tool-error' } } });
    expect(failure(await run('dream.list', {}))).toMatchObject({ state: 'auth_expired' });
    expect(underself().connection().state).toBe('expired');
  });

  it('an expired write was never sent, so the same intent can run after reconnecting', async () => {
    const log: string[] = [];
    await configure({ todoist: { scenarios: { 'add-tasks': 'todoist.error.expired-authorization.http-401' }, log } });
    expect(failure(await run('task.create', { content: 'Fixture: after reconnect' }))).toMatchObject({ state: 'auth_expired' });
    await configure({ todoist: { log } });
    expect(ok(await run('task.create', { content: 'Fixture: after reconnect' })).content).toMatchObject({ status: 'verified' });
  });
});

describe('upstream errors', () => {
  it('maps the documented reading-limit sentence to a quota failure and writes nothing', async () => {
    await configure({ underself: { scenarios: { analyze_dream: 'underself.error.reading-limit' } } });
    const f = failure(await run('dream.analyze', { dreamId: '00000000-0000-4000-8000-00000000d004' }));
    expect(f).toMatchObject({ state: 'quota', message: expect.stringMatching(/reading limit/) });
    expect(f.nextStep).toMatch(/underself\.io\/plans/);
    // Rejected before any effect: the same action is not blocked.
    await configure();
    expect(ok(await run('dream.analyze', { dreamId: '00000000-0000-4000-8000-00000000d004' })).content).toMatchObject({ status: 'verified' });
  });

  it('maps a Todoist project failure to not_found without leaving a block', async () => {
    await configure({ todoist: { scenarios: { 'add-tasks': 'todoist.error.project-not-found' } } });
    expect(failure(await run('task.create', { content: 'Fixture: nowhere' }))).toMatchObject({ state: 'not_found' });
    await configure();
    expect(ok(await run('task.create', { content: 'Fixture: nowhere' })).content).toMatchObject({ status: 'verified' });
  });

  it('returns not_found for an unknown dream', async () => {
    expect(failure(await run('dream.get', { dreamId: '00000000-0000-4000-8000-0000000000ff' }))).toMatchObject({ state: 'not_found' });
  });
});

describe('ambiguous writes never write twice', () => {
  it('Todoist: a dropped create becomes needs_review and a retry sends nothing', async () => {
    const log: string[] = [];
    await configure({ todoist: { scenarios: { 'add-tasks': 'todoist.ambiguous-write.no-response' }, log } });
    const first = ok(await run('task.create', { content: 'Fixture: check the heron tide table', description: 'Synthetic task from fixtures/connectors/todoist. Not a real task.' }, 'turn_a'));
    expect(first.content).toMatchObject({ status: 'needs_review', readBack: 'skipped' });
    expect(first.content).toMatchObject({ message: expect.stringMatching(/before creating this task again/) });
    expect((first.artifacts[0] as Extract<Artifact, { kind: 'task' }>).payload.status).toBe('needs_review');
    expect(first.provenance.execution).toBe('simulated');
    expect(log).toEqual(['add-tasks']);

    await configure({ todoist: { log } }); // a healthy connection on a later turn
    const retry = ok(await run('task.create', { content: 'Fixture: check the heron tide table', description: 'Synthetic task from fixtures/connectors/todoist. Not a real task.' }, 'turn_b'));
    expect(retry.content).toMatchObject({ status: 'needs_review' });
    expect(log).toEqual(['add-tasks']); // still the one dispatch
  });

  it('Todoist: "did not report whether this task was created" is unresolved, not failed', async () => {
    await configure({ todoist: { scenarios: { 'add-tasks': 'todoist.ambiguous-write.unreported' } } });
    const r = ok(await run('task.create', { content: 'Fixture: check the heron tide table', description: 'Synthetic task from fixtures/connectors/todoist. Not a real task.' }));
    expect(r.content).toMatchObject({ status: 'needs_review' });
  });

  it('Todoist: a read-back that differs from the approved task is needs_review', async () => {
    await configure({ todoist: { scenarios: { 'fetch-object': 'todoist.fetch-object.task.normal' } } });
    const r = ok(await run('task.create', { content: 'Fixture: something else entirely' }));
    expect(r.content).toMatchObject({ status: 'needs_review', readBack: 'mismatch', externalId: 'FIXTUREtask00001' });
  });

  it('UnderSelf: a dropped record_dream becomes needs_review and is not sent again', async () => {
    const log: string[] = [];
    await configure({ underself: { scenarios: { record_dream: 'underself.ambiguous-write.record-dream' }, log } });
    const first = ok(await run('dream.record', { text: HEARD, date: '2026-10-20' }, 'turn_a'));
    expect(first.content).toMatchObject({ status: 'needs_review', readBack: 'skipped' });
    expect(underself().connection().state).toBe('unavailable'); // the dropped connection cools down
    await configure({ underself: { log } });
    const retry = ok(await run('dream.record', { text: HEARD, date: '2026-10-20' }, 'turn_b'));
    expect(retry.content).toMatchObject({ status: 'needs_review' });
    expect(log).toEqual(['record_dream']);
  });

  it('UnderSelf: an incomplete save is needs_review and keeps its dream ID', async () => {
    await configure({ underself: { scenarios: { record_dream: 'underself.ambiguous-write.incomplete-save' } } });
    const r = ok(await run('dream.record', { text: HEARD, date: '2026-10-20' }));
    expect(r.content).toMatchObject({ status: 'needs_review', dreamId: '00000000-0000-4000-8000-00000000d004' });
  });
});

describe('effects ledger', () => {
  it('two identical task.create calls at once send one add-tasks', async () => {
    const log: string[] = [];
    await configure({ todoist: { log } });
    const [a, b] = await Promise.all([run('task.create', { content: 'Fixture: at once' }), run('task.create', { content: 'Fixture: at once' })]);
    expect(log.filter((t) => t === 'add-tasks')).toHaveLength(1);
    expect(ok(a).content).toMatchObject({ status: 'verified', externalId: 'FIXTUREtask00001' });
    expect(ok(b).content).toMatchObject({ status: 'verified', externalId: 'FIXTUREtask00001' });
    expect(store.effects('hab_test').list()).toHaveLength(1);
  });

  it('two identical dream.record calls at once send one record_dream', async () => {
    const log: string[] = [];
    await configure({ underself: { log } });
    await Promise.all([run('dream.record', { text: HEARD }), run('dream.record', { text: HEARD })]);
    expect(log.filter((t) => t === 'record_dream')).toHaveLength(1);
  });

  it('keeps key, status, destination, fingerprint and remote ID, and no personal text', async () => {
    await run('task.create', { content: 'Fixture: only metadata is kept', description: 'private words' }, 'turn_9');
    await run('dream.record', { text: HEARD }, 'turn_9');
    const rows = store.effects('hab_test').list();
    expect(rows.map((r) => [r.capability, r.status]).sort()).toEqual([['dream.record', 'confirmed'], ['task.create', 'confirmed']]);
    const task = rows.find((r) => r.capability === 'task.create')!;
    expect(task).toMatchObject({ destination: 'todoist:project/FIXTUREproj00001', remoteId: 'FIXTUREtask00001', turnId: 'turn_9' });
    expect(task.effectKey).toContain('turn_9');
    expect(task.payloadFingerprint).toBe(payloadFingerprint('task.create', 'todoist:project/FIXTUREproj00001', { content: 'Fixture: only metadata is kept', description: 'private words' }));
    const dump = JSON.stringify(rows);
    for (const secret of ['only metadata', 'private words', 'heron', 'tide table']) expect(dump).not.toContain(secret);
    // Nothing personal goes to the public organ cache either.
    const cached = store.db.prepare(`SELECT COUNT(*) AS n FROM organ_cache WHERE organ IN ('task.create','task.get','dream.record','dream.get')`).get() as { n: number };
    expect(cached.n).toBe(0);
  });

  it('a different turn sending the same payload stays blocked while an earlier attempt is unresolved', async () => {
    const log: string[] = [];
    await configure({ todoist: { log } });
    // An earlier process claimed and dispatched, then crashed. Nothing settled it.
    const { effectIdentity } = await import('../src/server/connectors/effects');
    const want = { content: 'Fixture: crashed mid write', description: '' };
    const target = 'todoist:project/FIXTUREproj00001';
    const id = effectIdentity({ capability: 'task.create', destination: target }, { turnId: 'turn_old', approval: { target, payloadFingerprint: payloadFingerprint('task.create', target, { content: want.content }) } });
    store.startTurn({ id: 'turn_old', habitatId: 'hab_test', sessionId: null, text: 'old', provider: fixtureProvider.info });
    const ledger = store.effects('hab_test');
    ledger.claim({ effectKey: id.effectKey, capability: 'task.create', destination: 'todoist:project/FIXTUREproj00001', payloadFingerprint: id.fingerprint, turnId: 'turn_old' });
    ledger.update(id.effectKey, { status: 'dispatched' });

    const r = ok(await run('task.create', { content: want.content }, 'turn_new'));
    expect(r.content).toMatchObject({ status: 'needs_review', readBack: 'skipped' });
    expect(log).not.toContain('add-tasks');
  });

  it('organ timeouts exceed discovery, the write and the read-back', async () => {
    const t = new Map((await registry.describe()).map((d) => [d.name, d.timeoutMs]));
    expect(t.get('task.create')!).toBeGreaterThanOrEqual(60_000);
    expect(t.get('dream.record')!).toBeGreaterThanOrEqual(60_000);
    expect(t.get('dream.analyze')!).toBeGreaterThanOrEqual(170_000);
    expect(t.get('dream.list')!).toBeGreaterThanOrEqual(40_000);
  });
});

describe('writes need a matching approval', () => {
  it('stops task.create and dream.record without an approval, with nothing sent or claimed', async () => {
    const log: string[] = [];
    await configure({ todoist: { log }, underself: { log } });
    expect(failure(await run('task.create', { content: 'Fixture: unapproved' }, 'turn_1', false))).toMatchObject({ state: 'permission_missing', message: expect.stringMatching(/approval/) });
    expect(failure(await run('dream.record', { text: HEARD }, 'turn_1', false))).toMatchObject({ state: 'permission_missing' });
    expect(failure(await run('dream.analyze', { dreamId: D1 }, 'turn_1', false))).toMatchObject({ state: 'permission_missing' });
    expect(log).toEqual([]);
    expect(store.effects('hab_test').list()).toHaveLength(0);
  });

  it('an approval for one payload does not cover another, and is used up by one call', async () => {
    const log: string[] = [];
    await configure({ todoist: { log } });
    approve('task.create', { content: 'Fixture: approved words' });
    expect(failure(await run('task.create', { content: 'Fixture: different words' }, 'turn_1', false))).toMatchObject({ state: 'permission_missing' });
    expect(ok(await run('task.create', { content: 'Fixture: approved words' }, 'turn_1', false)).content).toMatchObject({ status: 'verified' });
    expect(failure(await run('task.create', { content: 'Fixture: approved words' }, 'turn_2', false)).state).toBe('permission_missing');
    expect(log.filter((t) => t === 'add-tasks')).toHaveLength(1);
  });

  it('binds the approval to the destination: the approval target is the dedicated project or the dream', async () => {
    const organs = new Map((await registry.describe()).map((d) => [d.name, d]));
    expect(organs.get('task.create')!.allowedTargets).toContain('todoist:project/');
    const record = registry.get('dream.record')!;
    const analyze = registry.get('dream.analyze')!;
    expect(resolveTarget(record, { text: HEARD })).toEqual({ ok: true, target: 'underself:journal' });
    expect(resolveTarget(analyze, { dreamId: D1, length: 'short' })).toEqual({ ok: true, target: `underself:dream/${D1}` });
    expect(resolveTarget(registry.get('task.create')!, { content: 'x' })).toEqual({ ok: true, target: 'todoist:project/FIXTUREproj00001' });
  });

  it('the adapter itself refuses a call that carries no matching approval', async () => {
    const organ = registry.get('task.create')!;
    const ctx = { host: host(), effects: store.effects('hab_test'), signal: new AbortController().signal, now: () => NOW, fetch, publicCache: store.publicCache('task.create') };
    await expect(organ.run({ content: 'Fixture: direct' }, ctx)).rejects.toMatchObject({ failure: { state: 'permission_missing' } });
    const other = { ...ctx, host: { ...host(), approval: { id: 'apr_x', target: 'todoist:project/OTHER', payloadFingerprint: 'sha256:abc12345' } } };
    await expect(organ.run({ content: 'Fixture: direct' }, other)).rejects.toMatchObject({ failure: { state: 'permission_missing' } });
    expect(store.effects('hab_test').list()).toHaveLength(0);
  });
});

describe('failures before anything is claimed', () => {
  it('maps a 401 at initialize through the failure mapping, with no effect row', async () => {
    const log: string[] = [];
    await configure({ todoist: { failInitialize: 401, log } });
    expect(failure(await run('task.create', { content: 'Fixture: nobody home' }))).toMatchObject({ state: 'auth_expired', nextStep: expect.stringMatching(/Reconnect Todoist/) });
    expect(store.effects('hab_test').list()).toHaveLength(0);
    expect(log).toEqual([]);
    await configure({ underself: { failInitialize: 401 } });
    expect(failure(await run('dream.list', {}))).toMatchObject({ state: 'auth_expired' });
  });

  it('refuses dream.record before dispatch when dream.get (its read-back) is switched off', async () => {
    const log: string[] = [];
    await configure({ underself: { log, mutateTools: (tools) => tools.filter((t) => t.name !== 'get_dream') } });
    expect(failure(await run('dream.record', { text: HEARD }))).toMatchObject({ state: 'permission_missing' });
    expect(log).toEqual([]);
    expect(store.effects('hab_test').list()).toHaveLength(0);
  });
});

describe('renderers', () => {
  function stored(artifact: Artifact): StoredArtifact {
    return { artifact, habitatId: 'hab_test', turnId: null, createdAt: NOW.toISOString() };
  }

  it('label simulated dreams and tasks and say when a write needs review', async () => {
    const dream = ok(await run('dream.get', { dreamId: D1 })).artifacts[0] as Extract<Artifact, { kind: 'dream' }>;
    const html = renderToStaticMarkup(createElement(DreamArtifact, { artifact: dream, stored: stored(dream) }));
    expect(html).toContain('SIMULATED');
    expect(html).toContain('symbolic reading');
    expect(html).toContain('Dream of 2026-10-14');

    await configure({ todoist: { scenarios: { 'add-tasks': 'todoist.ambiguous-write.no-response' } } });
    const task = ok(await run('task.create', { content: 'Fixture: check the heron tide table' })).artifacts[0] as Extract<Artifact, { kind: 'task' }>;
    const taskHtml = renderToStaticMarkup(createElement(TaskArtifact, { artifact: task, stored: stored(task) }));
    expect(taskHtml).toContain('SIMULATED');
    expect(taskHtml).toContain('Needs review');
    expect(taskHtml).not.toContain('Open in Todoist');
  });
});
