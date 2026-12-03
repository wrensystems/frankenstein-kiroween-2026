import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stopTurn } from '../src/client/api';
import type { ApprovalRecord, ClaimDetail, ClaimRecord, JobRecord, Provenance, Receipt, StoredArtifact, TurnEvent, WorkUpdate } from '../src/shared/contracts';
import { CLASS_INFO, isRealMatch } from '../src/client/cognition/claims';
import { afterAction } from '../src/client/cognition/ClaimCard';
import { inQuietHours, jobUpdate, visibleInvitations } from '../src/client/cognition/quiet';
import { remaining } from '../src/client/cognition/SpendNote';
import { doingLine, initialState, reduce, toBlocks, type Action, type EncounterState } from '../src/client/encounter/state';

const prov: Provenance = {
  source: { name: 'Fixture' },
  retrievedAt: '2026-12-03T05:00:00.000Z',
  rights: { status: 'original', credit: 'Test' },
  sensitivity: 'personal',
  dataOrigin: 'fictional',
  execution: 'simulated',
};

const play = (events: TurnEvent[], from: EncounterState = initialState): EncounterState =>
  events.reduce((s, event) => reduce(s, { type: 'event', event } as Action), from);
const started = () => reduce(initialState, { type: 'sent', turn: { text: 'hello', evidenceIds: [] }, echo: true, attachments: [] });
const creatureLines = (s: EncounterState) => s.entries.filter((e) => e.kind === 'creature');

const approval: ApprovalRecord = {
  id: 'ap1',
  habitatId: 'h',
  capability: 'task.create',
  effect: 'write',
  target: 'todoist:project/1',
  payload: { title: 'Water the fern' },
  payloadFingerprint: 'abcdefgh',
  status: 'pending',
  createdAt: '2026-12-03T05:00:00.000Z',
  expiresAt: '2026-12-03T06:00:00.000Z',
  approvedAt: null,
  consumedAt: null,
};

const receipt: Receipt = {
  effectKey: 'task:1',
  capability: 'task.create',
  verb: 'created',
  destination: 'todoist:project/1',
  status: 'confirmed',
  remoteId: 'r1',
  remoteUrl: null,
  execution: 'simulated',
  at: '2026-12-03T05:00:05.000Z',
};

describe('streaming conversation', () => {
  it('grows one line as words arrive, then the whole message replaces it', () => {
    let s = play([{ type: 'turn.accepted', turnId: 't1', habitatId: 'h', at: prov.retrievedAt }, { type: 'text.delta', delta: 'The ' }, { type: 'text.delta', delta: 'blue' }], started());
    expect(creatureLines(s)).toEqual([expect.objectContaining({ text: 'The blue', streaming: true })]);
    expect(s.turnId).toBe('t1');
    s = play([{ type: 'text', text: 'The blue door.' }], s);
    expect(creatureLines(s)).toEqual([expect.objectContaining({ text: 'The blue door.', streaming: false })]);
    expect(s.streamId).toBeUndefined();
  });

  it('keeps the words that arrived when a turn ends without the whole message', () => {
    const s = reduce(play([{ type: 'text.delta', delta: 'Half a thou' }], started()), { type: 'ended' });
    expect(creatureLines(s)).toEqual([expect.objectContaining({ text: 'Half a thou', streaming: false })]);
    expect(s.busy).toBe(false);
  });

  it('stops on turn.cancelled, drops the unfinished message (the server keeps none) and says the draft is kept', () => {
    const s = play(
      [
        { type: 'turn.accepted', turnId: 't1', habitatId: 'h', at: prov.retrievedAt },
        { type: 'text.delta', delta: 'Wait' },
        { type: 'tool.proposed', callId: 'c1', capability: 'museum.find', args: {} },
        { type: 'tool.started', callId: 'c1' },
        { type: 'turn.cancelled', turnId: 't1', at: prov.retrievedAt, reason: 'person' },
      ],
      started(),
    );
    // A lookup that never reported back is shown as stopped, not as still running.
    expect(s.entries.find((e) => e.kind === 'step')).toMatchObject({ status: 'stopped' });
    expect(s.busy).toBe(false);
    expect(s.turnId).toBeUndefined();
    expect(creatureLines(s)).toHaveLength(0);
    expect(s.entries.at(-1)).toMatchObject({ kind: 'notice', text: expect.stringContaining('draft is kept') });
  });

  it('says in words what it is doing, so the pose is never the only cue', () => {
    const titleOf = (c: string) => (c === 'museum.find' ? 'Museum search' : c);
    let s = play([{ type: 'tool.proposed', callId: 'c1', capability: 'museum.find', args: {} }, { type: 'tool.started', callId: 'c1' }], started());
    expect(doingLine(s, titleOf)).toBe('Using Museum search');
    s = reduce(s, { type: 'stopping' });
    expect(doingLine(s, titleOf)).toBe('Stopping\u2026');
    expect(doingLine(initialState, titleOf)).toBeUndefined();
  });
});

describe('"Why did you bring that up?" is only for lines a model spoke', () => {
  const live = { type: 'inference', provider: { id: 'openai', label: 'OpenAI', kind: 'live', modalities: ['text'], toolCalling: true, egress: true } } as TurnEvent;
  const fixture = { type: 'inference', provider: { id: 'fixture', label: 'Fixture', kind: 'fixture', modalities: ['text'], toolCalling: false, egress: false } } as TurnEvent;

  it('marks streamed and whole lines from a live model, and not the fixture voice or a lookup summary', () => {
    const spoken = play([live, { type: 'text.delta', delta: 'Blue' }, { type: 'text', text: 'Blue door.' }], started());
    expect(creatureLines(spoken)).toEqual([expect.objectContaining({ text: 'Blue door.', model: true })]);
    const notice = play([fixture, { type: 'text', text: '1 from Todoist (fixture). Simulated.' }], started());
    expect(creatureLines(notice)).toEqual([expect.objectContaining({ model: false })]);
    expect(reduce(started(), { type: 'said', text: 'Shall we look at the moon?' }).entries.at(-1)).not.toHaveProperty('model');
  });

  it('marks replayed lines by the provider of their own turn', () => {
    const turn = (kind: 'live' | 'fixture') => ({
      id: kind, habitatId: 'h', status: 'completed', createdAt: prov.retrievedAt, completedAt: prov.retrievedAt, toolCalls: [], artifacts: [],
      provider: { id: kind, label: kind, kind, modalities: ['text'], toolCalling: false, egress: false },
      messages: [{ role: 'creature', text: `said by ${kind}`, at: prov.retrievedAt }],
    });
    const s = reduce(initialState, { type: 'history', history: { habitatId: 'h', turns: [turn('live'), turn('fixture')] } as never });
    expect(creatureLines(s).map((e) => (e.kind === 'creature' ? e.model : undefined))).toEqual([true, false]);
  });

  it('leaves out matches that rest on short or everyday words, and keeps links and corrections', () => {
    expect(isRealMatch({ reason: 'text_match', matchedTerms: ['not', 'read', 'back', '1', 'id'] })).toBe(false);
    expect(isRealMatch({ reason: 'text_match', matchedTerms: [] })).toBe(false);
    expect(isRealMatch({ reason: 'text_match', matchedTerms: ['lantern'] })).toBe(true);
    expect(isRealMatch({ reason: 'linked', matchedTerms: [] })).toBe(true);
    expect(isRealMatch({ reason: 'correction', matchedTerms: [] })).toBe(true);
  });

  it('keeps no half sentence when a turn fails, as when it is stopped', () => {
    const s = play([{ type: 'text.delta', delta: 'Half a sentence' }, { type: 'turn.failed', message: 'The model stopped answering.' }], started());
    expect(creatureLines(s)).toHaveLength(0);
    expect(s.entries.at(-1)).toMatchObject({ kind: 'notice', text: expect.stringContaining('draft is kept') });
  });
});

describe('Stop', () => {
  const fakeFetch = (status: number) => {
    const calls: { url: string; method?: string }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method });
      return new Response(JSON.stringify({ turnId: 't 1' }), { status });
    });
    return calls;
  };
  afterEach(() => vi.unstubAllGlobals());

  it('posts to the turn cancel route for the running turn, then drops the local reader', async () => {
    const calls = fakeFetch(202);
    const local = new AbortController();
    await stopTurn('t 1', local);
    expect(calls).toEqual([{ url: '/api/turns/t%201/cancel', method: 'POST' }]);
    expect(local.signal.aborted).toBe(true);
  });

  it('drops the reader even when there is no turn yet or the server refuses', async () => {
    const calls = fakeFetch(501);
    const early = new AbortController();
    await stopTurn(undefined, early);
    expect(early.signal.aborted).toBe(true);
    expect(calls).toHaveLength(0);
    const refused = new AbortController();
    await stopTurn('t1', refused);
    expect(refused.signal.aborted).toBe(true);
  });

  it('keeps the turn ID the server announced, so Stop can name it', () => {
    const s = play([{ type: 'turn.accepted', turnId: 't7', habitatId: 'h', at: prov.retrievedAt }], started());
    expect(s.turnId).toBe('t7');
  });
});

describe('proposed actions and receipts', () => {
  it('holds a proposed write as an exact preview, with the request that carries it out once approved', () => {
    const s = play([{ type: 'approval.required', callId: 'c1', approval }], started());
    const a = s.entries.find((e) => e.kind === 'approval');
    expect(a).toMatchObject({ status: 'pending', callId: 'c1', request: { invoke: { capability: 'task.create', args: { title: 'Water the fern' } } } });
    expect(s.phase).toBe('waiting');
    // The same approval arriving twice is one card.
    expect(play([{ type: 'approval.required', callId: 'c1', approval }], s).entries.filter((e) => e.kind === 'approval')).toHaveLength(1);
  });

  it('gives the receipt of an approved write, run in a later turn, to the card that asked', () => {
    let s = play([{ type: 'approval.required', callId: 'c1', approval }], started());
    s = reduce(s, { type: 'approvalState', id: s.entries.find((e) => e.kind === 'approval')!.id, status: 'approved' });
    s = reduce(reduce(s, { type: 'ended' }), { type: 'sent', turn: { text: 'Yes, go ahead with that.', evidenceIds: [] }, echo: false, attachments: [] });
    // The new turn has a new call ID; capability and destination still match.
    s = play([{ type: 'receipt', callId: 'c9', receipt }], s);
    expect(s.entries.find((e) => e.kind === 'approval')).toMatchObject({ receipt: { effectKey: 'task:1' } });
    // A receipt for some other destination does not borrow it.
    const other = play([{ type: 'receipt', callId: 'c10', receipt: { ...receipt, effectKey: 'x', destination: 'todoist:project/2' } }], s);
    expect(other.entries.filter((e) => e.kind === 'receipt')).toHaveLength(1);
  });

  it('puts the receipt on the approval card it belongs to, labelled simulated', () => {
    const s = play([{ type: 'approval.required', callId: 'c1', approval }, { type: 'receipt', callId: 'c1', receipt }], started());
    expect(s.entries.find((e) => e.kind === 'approval')).toMatchObject({ status: 'approved', receipt: { execution: 'simulated', status: 'confirmed' } });
    expect(s.entries.some((e) => e.kind === 'receipt')).toBe(false);
  });

  it('lays a receipt beside the artifact of its own call, whichever arrives first', () => {
    const stored: StoredArtifact = {
      artifact: { id: 'a1', kind: 'task', title: 'Water the fern', provenance: prov, payload: { title: 'Water the fern', status: 'created' } as never },
      habitatId: 'h',
      turnId: 't',
      createdAt: prov.retrievedAt,
    };
    const first = play([{ type: 'receipt', callId: 'c1', receipt }, { type: 'artifact', callId: 'c1', stored }], started());
    const after = play([{ type: 'artifact', callId: 'c1', stored }, { type: 'receipt', callId: 'c1', receipt }], started());
    for (const s of [first, after]) {
      const blocks = toBlocks(s.entries);
      expect(blocks.filter((b) => b.kind === 'entry' && b.entry.kind === 'receipt')).toHaveLength(0);
      expect(blocks.find((b) => b.kind === 'spread')).toMatchObject({ receipts: [{ effectKey: 'task:1' }] });
    }
    // A receipt with no home stands alone, never lost.
    expect(toBlocks(play([{ type: 'receipt', receipt }], started()).entries).some((b) => b.kind === 'entry' && b.entry.kind === 'receipt')).toBe(true);
  });
});

describe('background work comes back to the conversation', () => {
  const job = (status: WorkUpdate['status']): WorkUpdate => ({ jobId: 'j1', kind: 'research.assignment', status, note: `Research: ${status}` });

  it('folds pending work in place, then updates it and brings it back to the end', () => {
    let s = play([{ type: 'work', work: job('queued') }], started());
    s = reduce(s, { type: 'event', event: { type: 'text', text: 'Meanwhile, something else.' } });
    s = reduce(s, { type: 'jobs', jobs: [job('succeeded')] });
    const works = s.entries.filter((e) => e.kind === 'work');
    expect(works).toHaveLength(2);
    expect(works[0]).toMatchObject({ job: { status: 'succeeded' } });
    expect(works[1]).toMatchObject({ returned: true });
    expect(s.returnedJobs).toEqual(['j1']);
  });

  it('adds no line for a job first seen already finished', () => {
    expect(reduce(initialState, { type: 'jobs', jobs: [job('succeeded')] }).entries).toHaveLength(0);
  });

  it('keeps housekeeping jobs out of the conversation and words the rest plainly', () => {
    const base = { id: 'j', habitatId: 'h', intentionId: null, parentJobId: null, dedupeKey: null, runAfter: prov.retrievedAt, leaseOwner: null, leaseExpiresAt: null, attempts: 0, maxAttempts: 3, checkpoint: null, result: null, lastError: null, createdAt: prov.retrievedAt, updatedAt: prov.retrievedAt };
    expect(jobUpdate({ ...base, kind: 'effect.reconcile', status: 'queued' } as JobRecord)).toBeUndefined();
    expect(jobUpdate({ ...base, kind: 'research.assignment', status: 'queued' } as JobRecord)?.note).toBe('Research: Waiting its turn.');
  });
});

describe('quiet hours and invitations', () => {
  const quiet = { start: '22:00', end: '07:00' };
  it('holds across midnight in the habitat zone, not the computer zone', () => {
    // 2026-12-03T05:30Z is 22:30 the evening before in Calgary and 14:30 in Tokyo.
    const at = new Date('2026-12-03T05:30:00Z');
    expect(inQuietHours(quiet, 'America/Edmonton', at)).toBe(true);
    expect(inQuietHours(quiet, 'Asia/Tokyo', at)).toBe(false);
    expect(inQuietHours(null, 'America/Edmonton', at)).toBe(false);
    expect(inQuietHours({ start: '08:00', end: '08:00' }, 'America/Edmonton', at)).toBe(false);
  });

  it('shows only invitations that are open and not snoozed past now', () => {
    const at = new Date('2026-12-03T12:00:00Z');
    const i = (status: string, snoozedUntil: string | null) => ({ id: status + String(snoozedUntil), status, snoozedUntil }) as never;
    const shown = visibleInvitations([i('pending', null), i('dismissed', null), i('snoozed', '2026-12-03T13:00:00Z'), i('snoozed', '2026-12-03T11:00:00Z'), i('accepted', null)], at);
    expect(shown.map((x: { status: string }) => x.status)).toEqual(['pending', 'snoozed']);
  });
});

describe('remembered details', () => {
  it('has a word and a glyph for every way a claim is known, and symbolic is not a fact about the person', () => {
    for (const info of Object.values(CLASS_INFO)) {
      expect(info.label).toBeTruthy();
      expect(info.glyph).toBeTruthy();
    }
    expect(CLASS_INFO.symbolic.plain).toMatch(/not a fact about you/);
    expect(CLASS_INFO.model_inference.plain).toMatch(/not something you said/);
  });

  it('shows the active correction, not the superseded original, after a correct', () => {
    const claim = (id: string, status: ClaimRecord['status']) => ({ id, status, text: id }) as ClaimRecord;
    const detail = (c: ClaimRecord, linked: ClaimRecord[]) => ({ claim: c, links: [], linked }) as ClaimDetail;
    expect(afterAction(detail(claim('old', 'superseded'), [claim('new', 'active')])).id).toBe('new');
    expect(afterAction(detail(claim('new', 'active'), [])).id).toBe('new');
  });

  it('counts reserved spend as spent when saying what is left', () => {
    expect(remaining({ max: 2, spent: 0.5, reserved: 0.25 })).toBeCloseTo(1.25);
    expect(remaining({ max: 1, spent: 1, reserved: 0.5 })).toBe(0);
  });
});

describe('text artifact links', () => {
  it('makes http(s) markdown links into links and leaves other schemes as plain text', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { markdownBlocks } = await import('../src/client/artifacts/text');
    const body = '[Open it](https://www.inaturalist.org/taxa/20414) · [bad](javascript:alert(1))';
    const out = renderToStaticMarkup(createElement('div', null, markdownBlocks(body, true)));
    expect(renderToStaticMarkup(createElement('div', null, markdownBlocks(body)))).not.toContain('<a ');
    expect(out).toContain('<a href="https://www.inaturalist.org/taxa/20414" target="_blank" rel="noopener noreferrer">Open it</a>');
    expect(out).not.toContain('href="javascript');
  });
});

describe('renderers for research and invitation (server-side render smoke)', () => {
  async function html(kind: 'research' | 'invitation', payload: unknown) {
    const { renderToStaticMarkup } = await import('react-dom/server');
    const mod = await import(`../src/client/artifacts/${kind}/index.tsx`);
    const artifact = { id: 'a', kind, title: 'T', provenance: prov, payload };
    return renderToStaticMarkup(createElement(mod.default, { artifact, stored: { artifact } as never }));
  }

  it('research: pending says so, a finished one lists findings beside their sources, simulated stays labelled', async () => {
    const pending = await html('research', { question: 'Why blue doors?', status: 'running', findings: [] });
    expect(pending).toContain('Working');
    expect(pending).toContain('Why blue doors?');
    const done = await html('research', {
      question: 'Why blue doors?',
      status: 'done',
      summary: 'A tradition.',
      findings: [{ text: 'Blue was thought to keep spirits out.', citations: [{ name: 'Folk Almanac', url: 'https://example.org/a', upstreamId: 'fa-1' }] }],
    });
    expect(done).toContain('Blue was thought to keep spirits out.');
    expect(done).toContain('href="https://example.org/a"');
    expect(done).toContain('Simulated');
  });

  it('invitation: shows the question and why it appeared, with answers only while it is open', async () => {
    const payload = { invitationId: 'i1', question: 'Shall we look at the moon?', reason: 'It is full tonight and you asked last month.', evidenceRefs: [] };
    const open = await html('invitation', { ...payload, status: 'pending' });
    expect(open).toContain('Shall we look at the moon?');
    expect(open).toContain('Why I am asking');
    expect(open).toContain('Not now');
    const closed = await html('invitation', { ...payload, status: 'dismissed' });
    expect(closed).not.toContain('Not now');
    expect(closed).toContain('I will not ask again');
    // A snoozed one is put off, not turned down, and offers no answers.
    const snoozed = await html('invitation', { ...payload, status: 'snoozed' });
    expect(snoozed).toContain('You put this off');
    expect(snoozed).not.toContain('Not now');
  });
});
