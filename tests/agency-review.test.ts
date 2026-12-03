import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ClaimInput, IntentionInput } from '../src/shared/contracts';
import { execute } from '../src/server/executor';
import { fixtureProvider } from '../src/server/inference/fixture';
import { loadRecall, type ServiceHost } from '../src/server/lifecycle';
import { discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';
import { leaseOf } from '../src/server/store-work';
import { assignResearch, researchAssignment, type ResearchCheckpoint } from '../src/server/work/research';
import { WorkService } from '../src/server/work/service';
import type { JobContext } from '../src/server/work/types';
import { recordedFetch } from './helpers/recorded';

/**
 * Fixes from the PR #18 review, offline. Forecasts are the dated Open-Meteo recordings; one
 * test edits a copy of the 2026-12-04 Phoenix recording (cloud at 05:00 local raised to 90%)
 * to stand for a later forecast run. No request leaves the machine.
 */
const registry = discoverOrgans();
const H = 'hab_test';
const meteo = new Map<string, { hourly: { time: number[]; cloud_cover: number[] } }>();
for (const f of readdirSync('tests/recorded/open-meteo')) {
  const r = JSON.parse(readFileSync(`tests/recorded/open-meteo/${f}`, 'utf8'));
  meteo.set(r.request, r.response);
}
const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });

function setup() {
  const clock = { now: new Date('2026-12-04T20:00:00.000Z') };
  const state = { cloudyAt0500: false, calls: [] as string[] };
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    state.calls.push(url.host);
    if (url.host.endsWith('open-meteo.com')) {
      const body = structuredClone(meteo.get(String(input)));
      if (!body) throw new TypeError(`no recording for ${input}`);
      if (state.cloudyAt0500) {
        const i = body.hourly.time.findIndex((t) => t * 1000 === Date.parse('2026-12-05T12:00:00Z'));
        if (i >= 0) body.hourly.cloud_cover[i] = 90;
      }
      return json(body);
    }
    return recordedFetch(input);
  }) as typeof fetch;
  const store = openStore(':memory:', () => clock.now);
  store.upsertHabitat({ id: H, name: 'Test (fictional)', dataOrigin: 'fictional', city: 'Phoenix', zone: 'America/Phoenix', description: 't' });
  const now = () => clock.now;
  const host: ServiceHost = {
    store, registry, provider: fixtureProvider, recall: loadRecall(store, now), now, fetch: fetchImpl,
    log: { info() {}, warn() {}, error() {} },
    execute: (r, h, s, p) => execute({ store, registry, now, fetch: fetchImpl }, r, h, s, p),
  };
  const svc = new WorkService({ tickMs: 0, owner: 'w1', leaseMs: 60_000 });
  svc.start(host);
  return { store, host, clock, state, svc };
}

const sky = (over: Partial<IntentionInput> = {}): IntentionInput => ({
  outcome: 'Tell me when the sky over Phoenix is clear',
  trigger: { kind: 'time', everyMinutes: 60, description: 'hourly' },
  nextCheckAt: '2026-12-04T19:00:00.000Z',
  expiresAt: '2026-12-10T00:00:00.000Z',
  allowedCapabilities: ['sky.viewing'],
  bound: { maxCostUsd: 0, maxDurationMs: 300_000, maxCalls: 4 },
  watch: { capability: 'sky.viewing', args: { place: { name: 'Phoenix', latitudeDeg: 33.4484, longitudeDeg: -112.074 }, zone: 'America/Phoenix' }, localDate: true },
  ...over,
});
const research = (over: Partial<IntentionInput> = {}): IntentionInput => ({
  outcome: 'Owls in art and in the field',
  trigger: { kind: 'time', description: 'once' },
  nextCheckAt: null,
  expiresAt: '2026-12-10T00:00:00.000Z',
  allowedCapabilities: ['museum.find', 'nature.find', 'dream.search'],
  bound: { maxCostUsd: 0, maxDurationMs: 300_000, maxCalls: 4 },
  ...over,
});
const claim = (text: string, at: string, over: Partial<ClaimInput> = {}): ClaimInput => ({
  text, source: { kind: 'import', id: `e-${at}` }, author: { kind: 'person', id: 'ses_test' }, observationClass: 'user_report',
  domain: 'dreams', effective: { at }, dataOrigin: 'fictional', consentFutureUse: true, ...over,
});

describe('PR #18 review fixes', () => {
  it('a changed window on the same night is a new invitation and replaces the older one; an identical forecast is not', async () => {
    const { store, clock, state, svc } = setup();
    const i = store.work(H).addIntention('ses_test', sky());
    await svc.tick();
    clock.now = new Date('2026-12-04T21:00:00.000Z');
    store.work(H).setNextCheck(i.id, clock.now.toISOString());
    await svc.tick();
    expect(store.work(H).listInvitations().map((v) => v.changeKey)).toEqual(['clear-window|2026-12-04@00:00-06:00']);

    state.cloudyAt0500 = true; // a later forecast run: 05:00 turns cloudy
    clock.now = new Date('2026-12-04T22:00:00.000Z');
    store.work(H).setNextCheck(i.id, clock.now.toISOString());
    await svc.tick();
    const due = store.work(H).dueInvitations(new Date('2026-12-04T22:30:00.000Z').toISOString());
    expect(due.map((v) => v.changeKey)).toEqual(['clear-window|2026-12-04@00:00-05:00:moonless']); // the Moon was up only in the last hour
    expect(due[0]!.question).toMatch(/from 00:00 to 05:00 tonight/);
    await svc.stop();
  });

  it('an active snooze carries over to the next change of the same subject and condition', async () => {
    const { store, clock, svc } = setup();
    const i = store.work(H).addIntention('ses_test', sky());
    await svc.tick();
    const [first] = store.work(H).listInvitations();
    store.work(H).setInvitationStatus(first!.id, 'snoozed', '2026-12-06T00:00:00.000Z');
    clock.now = new Date('2026-12-05T15:00:00.000Z');
    store.work(H).setNextCheck(i.id, clock.now.toISOString());
    await svc.tick();
    const second = store.work(H).listInvitations().find((v) => v.changeKey.startsWith('clear-window|2026-12-05'))!;
    expect(second).toMatchObject({ status: 'snoozed', snoozedUntil: '2026-12-06T00:00:00.000Z' });
    expect(store.work(H).dueInvitations(clock.now.toISOString())).toEqual([]);
    await svc.stop();
  });

  it('the motif counts only the person\'s own reports, never service facts', async () => {
    const { store, svc } = setup();
    const m = store.memory(H);
    m.add(claim('Ferry timetable: the 7:10 ferry is cancelled.', '2026-11-20T07:00:00.000Z', { author: { kind: 'service', id: 'news' }, observationClass: 'external_fact' }));
    m.add(claim('Ferry timetable changed again for winter.', '2026-11-28T07:00:00.000Z', { author: { kind: 'service', id: 'news' }, observationClass: 'external_fact' }));
    m.add(claim('I dreamed of a ferry with paper sails.', '2026-12-01T07:00:00.000Z'));
    store.work(H).addIntention('ses_test', { ...sky(), watch: null, allowedCapabilities: [], trigger: { kind: 'change', domain: 'dreams', description: 'dreams' }, outcome: 'Tell me what keeps coming back' });
    await svc.tick();
    expect(store.work(H).listInvitations()).toEqual([]);
    await svc.stop();
  });

  it('research admits only public sources: dream.search is refused even when the parent lists it', () => {
    const { store } = setup();
    const i = store.work(H).addIntention('ses_test', research());
    expect(assignResearch(store, registry, H, { intentionId: i.id, question: 'heron', capabilities: ['museum.find', 'dream.search'] })).toMatchObject({ ok: false, message: expect.stringMatching(/dream.search is not a public source \(it sends habitat_text/) });
  });

  it('a research job whose evidence was withdrawn before its lease calls nothing and pauses its parent', async () => {
    const { store, state, svc } = setup();
    const why = store.memory(H).add(claim('I want to learn about owls this winter', '2026-12-01T00:00:00.000Z', { domain: 'interests' }));
    const i = store.work(H).addIntention('ses_test', research({ evidenceRefs: [why.id] }));
    const a = assignResearch(store, registry, H, { intentionId: i.id, question: 'owl', capabilities: ['museum.find', 'nature.find'] });
    if (!a.ok) throw new Error(a.message);
    store.memory(H).setStatus(why.id, 'withdrawn', 'changed my mind');
    const r = await svc.tick();
    expect(r.ran).toEqual([{ jobId: a.job.id, kind: 'research.assignment', outcome: 'failed' }]);
    expect(store.work(H).getJob(a.job.id)?.lastError).toMatch(/evidence no longer active/);
    expect(store.work(H).getIntention(i.id)?.status).toBe('paused');
    expect(state.calls).toEqual([]);
    await svc.stop();
  });

  it('finalizing is fenced and idempotent: a stale lease writes nothing; a retried finalize reuses the one artifact', async () => {
    const { store, host, clock } = setup();
    const i = store.work(H).addIntention('ses_test', research());
    const a = assignResearch(store, registry, H, { intentionId: i.id, question: 'owl', capabilities: ['museum.find', 'nature.find'] });
    if (!a.ok) throw new Error(a.message);
    const w = store.work(H);
    const stale = leaseOf(store.leaseJobs('w-old', { leaseMs: 1000 })[0]!);
    clock.now = new Date(clock.now.getTime() + 2000);
    const freshJob = store.leaseJobs('w-new', { leaseMs: 60_000 })[0]!;
    const fresh = leaseOf(freshJob);
    const done = (capability: string, name: string) => ({ capability, ok: true, source: name, execution: 'live', retrievedAt: clock.now.toISOString(), items: [{ title: `Owl (${name})`, source: { name } }] });
    const cp: ResearchCheckpoint = { ...(a.job.checkpoint as ResearchCheckpoint), startedAt: clock.now.toISOString(), done: [done('museum.find', 'The Met'), done('nature.find', 'iNaturalist')] };
    expect(w.checkpoint(a.job.id, fresh, cp)).toBe(true);
    const ctx = (lease: { owner: string; attempt: number }): JobContext => ({
      store, registry, execute: host.execute, now: host.now, signal: new AbortController().signal, lease,
      checkpoint: (v) => w.checkpoint(a.job.id, lease, v), heartbeat: () => w.heartbeat(a.job.id, lease, 60_000),
    });
    const job = w.getJob(a.job.id)!;
    expect(await researchAssignment(job, ctx(stale))).toEqual({ status: 'abandoned' });
    expect(store.listArtifacts(H, { kind: 'research' })).toEqual([]);
    expect(w.listInvitations()).toEqual([]);

    // An artifact already stored under this job's key (an earlier finalize) is reused, not duplicated.
    const earlier = store.insertArtifact(
      { id: 'x', kind: 'research', title: 'Research: owl', payload: { question: 'owl', status: 'done', jobId: job.id, findings: [] }, provenance: { source: { name: 'Frankenstein research job' }, retrievedAt: clock.now.toISOString(), rights: { status: 'original', credit: 'x' }, sensitivity: 'personal', dataOrigin: 'fictional', execution: 'local' } },
      { habitatId: H, seedKey: `research:${job.id}` },
    );
    expect(await researchAssignment(job, ctx(fresh))).toEqual({ status: 'finished', as: 'succeeded' });
    expect(store.listArtifacts(H, { kind: 'research' }).map((s) => s.artifact.id)).toEqual([earlier.artifact.id]);
    expect(w.getJob(job.id)).toMatchObject({ status: 'succeeded', result: { artifactId: earlier.artifact.id } });
    expect(w.listInvitations()[0]?.evidenceRefs).toEqual([earlier.artifact.id]);
  });
});
