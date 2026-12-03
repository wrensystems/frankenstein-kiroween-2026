import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Artifact, OrganFailure, OrganResult, type Organ } from '../src/shared/contracts';
import { execute, targetWithin } from '../src/server/executor';
import { payloadFingerprint } from '../src/server/fingerprint';
import { Registry, discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';
import { AIC_RECORDED_AT, host, offlineFetch, recordedFetch } from './helpers/recorded';

describe('organ registry contract', () => {
  it('discovers every organ folder and each description validates', async () => {
    const registry = discoverOrgans();
    expect(registry.names()).toContain('museum.find');
    const described = await registry.describe(); // OrganDescription.parse runs inside
    for (const d of described) {
      expect(d.timeoutMs).toBeGreaterThan(0);
      expect(d.argsSchema.type).toBe('object');
      if (d.connection.state !== 'ready') expect(d.connection.nextStep).toBeTruthy();
    }
  });

  it('rejects duplicate capability names', () => {
    const o = { name: 'x.find', timeoutMs: 1, run: async () => ({}) } as unknown as Organ;
    expect(() => new Registry([o, o])).toThrow(/Duplicate/);
  });

  it('times out a slow organ', async () => {
    const slow: Organ<{ q: string }, null> = {
      name: 'slow.read', title: 'Slow', description: 'slow', effect: 'read', args: z.object({ q: z.string() }), result: z.null(),
      allowedTargets: [], requiredGrants: [], dataClasses: [], timeoutMs: 20, artifactKinds: [],
      connection: () => ({ state: 'ready' }),
      run: () => new Promise(() => {}),
    };
    const out = await execute({ registry: new Registry([slow]), store: openStore(':memory:') }, { capability: 'slow.read', args: { q: 'x' } }, host(new Date()));
    expect(out).toMatchObject({ ok: false, failure: { state: 'timeout' } });
  });

  const write = (run: Organ<{ q: string }, unknown>['run'], result: z.ZodType = z.unknown()): Organ<{ q: string }, unknown> => ({
    name: 'task.create', title: 'Tasks', description: 't', effect: 'write', args: z.object({ q: z.string() }), result,
    allowedTargets: ['tasks:test'], requiredGrants: [], dataClasses: [], timeoutMs: 20, artifactKinds: ['task'],
    connection: () => ({ state: 'ready' }),
    target: () => 'tasks:test/inbox',
    run,
  });
  /** Store with the test habitat and an approved preview of exactly { q } for the test actor. */
  function approvedStore(q = 'x', opts: { approve?: boolean; ttlMs?: number } = {}) {
    const store = openStore(':memory:');
    store.upsertHabitat({ id: 'hab_test', name: 'Test (fictional)', dataOrigin: 'fictional', city: 'Chicago', zone: 'America/Chicago', description: 't' });
    const a = store.createApproval({
      habitatId: 'hab_test', actorId: 'ses_test', capability: 'task.create', effect: 'write', target: 'tasks:test/inbox',
      payload: { q }, payloadFingerprint: payloadFingerprint('task.create', 'tasks:test/inbox', { q }), ttlMs: opts.ttlMs ?? 60_000,
    });
    if (opts.approve !== false) store.approve('hab_test', 'ses_test', a.id);
    return store;
  }

  describe('write targets', () => {
    it('refuses to register a write or delegate organ without target() or allowed targets', () => {
      const { target: _t, ...noTarget } = write(async () => { throw new Error('x'); });
      expect(() => new Registry([noTarget as Organ])).toThrow(/must declare target/);
      expect(() => new Registry([{ ...write(async () => { throw new Error('x'); }), allowedTargets: [] } as Organ])).toThrow(/must declare target/);
      expect(() => new Registry([{ ...noTarget, effect: 'delegate' } as Organ])).toThrow(/must declare target/);
    });

    it('matches URL targets by origin and path boundary, never by raw prefix', () => {
      const allowed = 'https://api.example.com/api/v1/tasks';
      expect(targetWithin('https://api.example.com/api/v1/tasks', allowed)).toBe(true);
      expect(targetWithin('https://api.example.com/api/v1/tasks/123', allowed)).toBe(true);
      expect(targetWithin('https://api.example.com.evil/api/v1/tasks', allowed)).toBe(false);
      expect(targetWithin('https://api.example.com.evil', 'https://api.example.com')).toBe(false);
      expect(targetWithin('https://api.example.com@evil.example/api/v1/tasks', allowed)).toBe(false);
      expect(targetWithin('https://api.example.com:8443/api/v1/tasks', allowed)).toBe(false);
      expect(targetWithin('http://api.example.com/api/v1/tasks', allowed)).toBe(false);
      expect(targetWithin('https://api.example.com/api/v1/tasksevil', allowed)).toBe(false);
      expect(targetWithin('https://api.example.com/api/v1/tasks?x=1', allowed)).toBe(false);
      expect(targetWithin('https://api.example.com/anything', 'https://api.example.com')).toBe(true);
    });

    it('matches namespace targets only at a "/" boundary', () => {
      expect(targetWithin('tasks:test/inbox', 'tasks:test')).toBe(true);
      expect(targetWithin('tasks:test', 'tasks:test')).toBe(true);
      expect(targetWithin('tasks:testing', 'tasks:test')).toBe(false);
      expect(targetWithin('todoist:project/1', 'todoist:')).toBe(true);
      expect(targetWithin('https://tasks.example/x', 'tasks:')).toBe(false);
    });

    it('refuses a lookalike host at execution even with an approval for it', async () => {
      const lookalike = { ...write(async () => { throw new Error('must not run'); }), allowedTargets: ['https://api.example.com'], target: () => 'https://api.example.com.evil/tasks' };
      const store = openStore(':memory:');
      store.upsertHabitat({ id: 'hab_test', name: 'T', dataOrigin: 'fictional', city: 'Chicago', zone: 'America/Chicago', description: 't' });
      const fp = payloadFingerprint('task.create', 'https://api.example.com.evil/tasks', { q: 'x' });
      const a = store.createApproval({ habitatId: 'hab_test', actorId: 'ses_test', capability: 'task.create', effect: 'write', target: 'https://api.example.com.evil/tasks', payload: { q: 'x' }, payloadFingerprint: fp, ttlMs: 60_000 });
      store.approve('hab_test', 'ses_test', a.id);
      const out = await execute({ registry: new Registry([lookalike]), store }, { capability: 'task.create', args: { q: 'x' } }, host(new Date()));
      expect(out).toMatchObject({ ok: false, failure: { state: 'permission_missing', message: expect.stringMatching(/may not write to https:\/\/api\.example\.com\.evil/) } });
    });
  });

  describe('write authorization', () => {
    const ok = write(async (_args, ctx) => {
      ran.push(ctx.host.approval?.target ?? 'none');
      return { content: null, artifacts: [], provenance: { source: { name: 'Tasks' }, retrievedAt: new Date().toISOString(), rights: { status: 'owner', credit: 'Yours' }, sensitivity: 'personal', dataOrigin: 'fictional', execution: 'simulated' } };
    });
    let ran: string[] = [];
    const run = (store: ReturnType<typeof openStore>, q = 'x') =>
      execute({ registry: new Registry([ok]), store }, { capability: 'task.create', args: { q } }, host(new Date()));

    it('refuses a write with no approval and never runs the organ', async () => {
      ran = [];
      const out = await run(approvedStore('x', { approve: false }));
      expect(out).toMatchObject({ ok: false, failure: { state: 'permission_missing' } });
      expect(ran).toEqual([]);
    });

    it('runs once with a matching approval, passing the approved target, then needs a new one', async () => {
      ran = [];
      const store = approvedStore('x');
      expect((await run(store)).ok).toBe(true);
      expect(ran).toEqual(['tasks:test/inbox']);
      expect(await run(store)).toMatchObject({ ok: false, failure: { state: 'permission_missing' } });
    });

    it('refuses a changed payload, an expired approval and a disallowed target', async () => {
      expect(await run(approvedStore('x'), 'y')).toMatchObject({ ok: false, failure: { state: 'permission_missing' } });
      expect(await run(approvedStore('x', { ttlMs: -1 }))).toMatchObject({ ok: false, failure: { state: 'permission_missing' } });
      const stray = { ...ok, target: () => 'tasks:other/inbox' };
      const out = await execute({ registry: new Registry([stray]), store: approvedStore('x') }, { capability: 'task.create', args: { q: 'x' } }, host(new Date()));
      expect(out).toMatchObject({ ok: false, failure: { state: 'permission_missing', message: expect.stringMatching(/may not write/) } });
    });
  });

  describe('writes that time out', () => {
    const call = (o: Organ<{ q: string }, unknown>) =>
      execute({ registry: new Registry([o]), store: approvedStore('x') }, { capability: o.name, args: { q: 'x' } }, host(new Date()));

    it('reports an uncertain effect, not a plain timeout, when the write never settles', async () => {
      const out = await call(write(() => new Promise(() => {})));
      expect(out).toMatchObject({ ok: false, failure: { state: 'uncertain_effect' } });
      if (!out.ok) expect(out.failure.nextStep).toMatch(/effects ledger/);
    }, 10_000);

    it('keeps a needs_review verdict the organ reports after the timeout', async () => {
      const verdict = { state: 'uncertain_effect' as const, message: 'Todoist did not confirm; needs review.', nextStep: 'Open the task list to check.' };
      const out = await call(write(() => new Promise((_, reject) => setTimeout(() => reject(new OrganFailure(verdict)), 60))));
      expect(out).toEqual({ ok: false, failure: verdict });
    });

    it('keeps a needs_review result the organ returns after the timeout', async () => {
      const late = {
        content: { status: 'needs_review' },
        artifacts: [{
          id: 'task', kind: 'task', title: 'Fix the clock',
          payload: { content: 'Fix the clock', status: 'needs_review' },
          provenance: { source: { name: 'Todoist' }, retrievedAt: new Date().toISOString(), rights: { status: 'owner', credit: 'Your task' }, sensitivity: 'personal', dataOrigin: 'fictional', execution: 'simulated' },
        }],
        provenance: { source: { name: 'Todoist' }, retrievedAt: new Date().toISOString(), rights: { status: 'owner', credit: 'Your task' }, sensitivity: 'personal', dataOrigin: 'fictional', execution: 'simulated' },
      };
      const out = await call(write(() => new Promise((resolve) => setTimeout(() => resolve(late as never), 60))));
      expect(out.ok).toBe(true);
      if (out.ok) expect(out.result.artifacts[0]).toMatchObject({ kind: 'task', payload: { status: 'needs_review' } });
    });

    it('treats an unexpected error from a write as uncertain', async () => {
      const out = await call(write(async () => { throw new Error('socket hang up'); }));
      expect(out).toMatchObject({ ok: false, failure: { state: 'uncertain_effect' } });
    });
  });

  it('refuses an organ that is not ready, with its next step', async () => {
    const unlinked: Organ<object, null> = {
      name: 'task.create', title: 'Tasks', description: 't', effect: 'write', args: z.object({}), result: z.null(),
      allowedTargets: ['tasks:test'], requiredGrants: ['tasks.write'], dataClasses: ['habitat_text'], timeoutMs: 100, artifactKinds: ['task'],
      connection: () => ({ state: 'unlinked', nextStep: 'Link the task service in Settings.' }),
      target: () => 'tasks:test/inbox',
      run: async () => { throw new Error('must not run'); },
    };
    const out = await execute({ registry: new Registry([unlinked]), store: openStore(':memory:') }, { capability: 'task.create', args: {} }, host(new Date()));
    expect(out).toMatchObject({ ok: false, failure: { state: 'unlinked', nextStep: 'Link the task service in Settings.' } });
  });
});

describe('museum.find (recorded Met and AIC responses)', () => {
  const deps = () => ({ registry: discoverOrgans(), store: openStore(':memory:'), fetch: recordedFetch });

  it('returns credited, source-labelled images: Met embeds, AIC links out', async () => {
    const out = await execute(deps(), { capability: 'museum.find', args: { query: 'owl' } }, host(new Date()));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(OrganResult.safeParse(out.result).success).toBe(true);
    const met = out.result.artifacts.filter((a) => a.provenance.source.name === 'The Metropolitan Museum of Art');
    expect(met.length).toBe(2);
    for (const a of met) {
      expect(Artifact.parse(a).kind).toBe('image');
      if (a.kind !== 'image') continue;
      expect(a.payload.embed).toBe('direct');
      expect(a.payload.image.url).toMatch(/^https:\/\/images\.metmuseum\.org\//);
      expect(a.provenance.rights).toMatchObject({ status: 'public_domain', license: 'CC0-1.0' });
      expect(a.provenance.rights.credit).toContain('The Metropolitan Museum of Art');
      expect(a.provenance.execution).toBe('live');
    }
  });

  it('marks AIC images link_out and keeps the credited record', async () => {
    const out = await execute(deps(), { capability: 'museum.find', args: { query: 'lantern', collections: ['aic'] } }, host(new Date()));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const first = out.result.artifacts[0]!;
    expect(first.provenance.source.name).toBe('Art Institute of Chicago');
    expect(first.provenance.source.url).toBe(`https://www.artic.edu/artworks/${first.provenance.source.upstreamId}`);
    expect(first.provenance.rights.credit).toContain('The Art Institute of Chicago');
    if (first.kind === 'image') expect(first.payload.embed).toBe('link_out');
  });

  it('gives a different result for a different query', async () => {
    const d = deps();
    const a = await execute(d, { capability: 'museum.find', args: { query: 'owl' } }, host(new Date()));
    const b = await execute(d, { capability: 'museum.find', args: { query: 'lantern' } }, host(new Date()));
    if (!a.ok || !b.ok) throw new Error('expected both to succeed');
    expect(a.result.artifacts.map((x) => x.title)).not.toEqual(b.result.artifacts.map((x) => x.title));
  });

  it('falls back per collection to the dated cache when offline', async () => {
    const store = openStore(':memory:', () => new Date(AIC_RECORDED_AT));
    const registry = discoverOrgans();
    await execute({ registry, store, fetch: recordedFetch }, { capability: 'museum.find', args: { query: 'lantern', collections: ['aic'] } }, host(new Date()));
    const later = () => new Date('2026-12-10T12:00:00.000Z');
    const out = await execute({ registry, store, now: later, fetch: offlineFetch }, { capability: 'museum.find', args: { query: 'portico at dusk' } }, host(later()));
    if (!out.ok) throw new Error(out.failure.message);
    expect(out.result.provenance.execution).toBe('cache');
    const sources = out.result.content as { sources: { collection: string; execution: string }[] };
    expect(sources.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ collection: 'aic', execution: 'cache' }),
      expect.objectContaining({ collection: 'met', execution: 'failed' }),
    ]));
    const a = out.result.artifacts[0]!;
    expect(a.provenance.execution).toBe('cache');
    expect(a.provenance.asOf).toBe(new Date(AIC_RECORDED_AT).toISOString());
    expect(a.provenance.note).toMatch(/closest cached search "lantern"/);
  });

  it('returns actionable failures', async () => {
    const registry = discoverOrgans();
    const store = openStore(':memory:');
    expect(await execute({ registry, store }, { capability: 'museum.find', args: { query: '' } }, host(new Date()))).toMatchObject({ ok: false, failure: { state: 'invalid_arguments' } });
    expect(await execute({ registry, store, fetch: offlineFetch }, { capability: 'museum.find', args: { query: 'lantern' } }, host(new Date()))).toMatchObject({ ok: false, failure: { state: 'unavailable' } });
    expect(await execute({ registry, store }, { capability: 'museum.nothing', args: {} }, host(new Date()))).toMatchObject({ ok: false, failure: { state: 'unknown_capability' } });
  });
});
