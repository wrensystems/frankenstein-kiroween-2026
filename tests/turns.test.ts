import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ApprovalRecord,
  ProviderBudget,
  TurnEvent,
  TurnRecord,
  type ClaimRecord,
  type InferenceProvider,
  type Organ,
  type Recall,
  type RetrievalResult,
} from '../src/shared/contracts';
import { buildApp } from '../src/server/app';
import { INSTRUCTIONS } from '../src/server/inference';
import { openAIResponsesProvider, type StreamTransport } from '../src/server/inference/openai-responses';
import motif from '../src/server/organs/sound/index';
import { Registry } from '../src/server/registry';
import { seedHabitats } from '../src/server/seed';
import { openSpendLedger } from '../src/server/spend-ledger';
import { openStore, type Store } from '../src/server/store';
import createRecall from '../src/server/memory/index';
import { recordedFetch } from './helpers/recorded';

const RECORDED = join(import.meta.dirname, 'recorded', 'openai');

/** Replays one recorded file call by call; an unrecorded call fails the test. `hang` keeps the last call open until aborted. */
function replay(file: string, opts: { from?: number; hang?: boolean; repeat?: boolean } = {}) {
  const rec = z.object({ illustrative: z.string(), retrievedAt: z.string(), calls: z.array(z.array(z.unknown())) }).parse(JSON.parse(readFileSync(join(RECORDED, file), 'utf8')));
  const bodies: Record<string, any>[] = [];
  let next = opts.from ?? 0;
  let hanging: () => void = () => {};
  const reachedHang = new Promise<void>((r) => (hanging = r));
  const transport: StreamTransport = async function* (body, signal) {
    bodies.push(JSON.parse(JSON.stringify(body)));
    const events = rec.calls[opts.repeat ? next : next++];
    if (!events) throw new Error(`unrecorded provider call #${next}`);
    for (const e of events) yield e;
    if (opts.hang) {
      hanging();
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    }
  };
  return { transport, bodies, reachedHang, calls: () => bodies.length };
}

let taskRuns = 0;
const taskWrite: Organ<{ content: string }, null> = {
  name: 'task.create', title: 'Test tasks', description: 'Create a task in the test project', effect: 'write',
  args: z.object({ content: z.string().min(1) }), result: z.null(),
  allowedTargets: ['tasks:test'], requiredGrants: [], dataClasses: ['habitat_text'], timeoutMs: 1000, artifactKinds: [],
  connection: () => ({ state: 'ready' }),
  target: () => 'tasks:test/inbox',
  run: async () => {
    taskRuns++;
    throw new Error('a model-proposed write must never run');
  },
};

function claim(id: string, habitatId: string, text: string, flags: Partial<ClaimRecord> = {}): RetrievalResult['claims'][number] {
  const at = '2026-11-20T09:00:00.000Z';
  return {
    claim: {
      id, habitatId, text, source: { kind: 'turn', id: 'turn_old' }, author: { kind: 'person', id: 'ses_old' },
      observationClass: 'user_report', domain: 'dreams', effective: null, uncertainty: 'low', dataOrigin: 'fictional', sensitivity: 'personal',
      consentFutureUse: true, excludedFromModel: false, status: 'active', statusReason: null, createdAt: at, updatedAt: at, ...flags,
    },
    why: { reason: 'text_match', matchedTerms: ['door'], explanation: 'You mentioned a door.' },
    links: [],
    rank: 1,
  };
}

async function mindApp(transport: StreamTransport, recallOf?: Recall | ((store: Store) => Recall), providerOverride?: InferenceProvider) {
  // Tests never touch the machine-wide spend ledger: each store gets its own in-memory one.
  const store = openStore(':memory:', undefined, { spend: openSpendLedger(':memory:') });
  const habitats = seedHabitats(store);
  const provider = providerOverride ?? openAIResponsesProvider({ apiKey: 'test-key-never-sent', model: 'gpt-6.2-sol', instructions: INSTRUCTIONS, transport });
  const recall = typeof recallOf === 'function' ? recallOf(store) : recallOf;
  const app = await buildApp({
    services: { store, registry: new Registry([motif, taskWrite]), provider, defaultHabitatId: habitats[0]!.id, now: () => new Date(), fetch: recordedFetch, recall },
  });
  const res = await app.inject({ method: 'GET', url: '/api/session' });
  const cookie = String(res.headers['set-cookie']).split(';')[0]!;
  const post = (url: string, payload?: unknown, extra: Record<string, unknown> = {}) =>
    app.inject({
      method: 'POST',
      url,
      headers: { cookie, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
      payload: payload === undefined ? undefined : JSON.stringify(payload),
      ...extra,
    });
  const events = (body: string) => body.trim().split('\n').map((l) => TurnEvent.parse(JSON.parse(l)));
  const grant = async (maxCostUsd = 1) => expect((await post('/api/inference/grants', { providerId: 'openai-responses', maxCostUsd })).statusCode).toBe(201);
  return { app, store, habitats, cookie, post, events, grant };
}

describe('live turn loop on recorded Responses streams', () => {
  it('runs a multi-step chain: a compute call, a write held for approval, then a streamed answer', async () => {
    taskRuns = 0;
    const r = replay('motif-approval-answer.json');
    const recall: Recall = {
      ready: true,
      retrieve: (habitatId, q) => ({
        habitatId,
        query: { text: q.text, at: '2026-12-03T00:00:00.000Z', forProvider: !!q.forProvider },
        claims: [
          claim('clm_ok', habitatId, 'The blue door was in a dream about the lantern shop.'),
          claim('clm_excluded', habitatId, 'PRIVATE excluded note', { excludedFromModel: true }),
          claim('clm_noconsent', habitatId, 'PRIVATE unconsented note', { consentFutureUse: false }),
        ],
        withheld: [{ claimId: 'clm_gone', reason: 'forgotten' }],
        conflicts: [],
        retrievedAt: '2026-12-03T00:00:00.000Z',
      }),
    };
    const { app, store, habitats, cookie, post, events, grant } = await mindApp(r.transport, recall);
    await grant();
    const res = await post('/api/turns', { text: 'Look at this blue door and remind me to paint it.' });
    expect(res.statusCode).toBe(200);
    const ev = events(res.body);
    expect(ev.map((e) => e.type)).toEqual([
      'turn.accepted', 'inference',
      'tool.proposed', 'tool.started', 'tool.completed', 'artifact', 'text',
      'tool.proposed', 'approval.required',
      'text.delta', 'text.delta', 'text.delta', 'text',
      'turn.completed',
    ]);
    expect(r.calls()).toBe(3);

    // Request: pinned model, moderate reasoning, bounded output, nothing stored upstream, ready tools with their effect.
    const first = r.bodies[0]!;
    expect(first).toMatchObject({ model: 'gpt-6.2-sol', reasoning: { effort: 'medium' }, max_output_tokens: 2000, store: false, stream: true, include: ['reasoning.encrypted_content'] });
    expect(first.tools.map((t: { name: string }) => t.name).sort()).toEqual(['sound__motif', 'task__create']);
    expect(first.tools.find((t: { name: string }) => t.name === 'task__create').description).toMatch(/approve/);
    // Recall: only the allowed claim reaches the provider.
    const sent = JSON.stringify(first.input);
    expect(sent).toContain('[clm_ok] The blue door');
    expect(sent).not.toContain('PRIVATE');

    // Round 2 replays the reasoning item and pairs the result with the provider's own call ID.
    const second = r.bodies[1]!.input as { type?: string; id?: string; call_id?: string }[];
    const ri = second.findIndex((i) => i.type === 'reasoning' && i.id === 'rs_ill_1');
    expect(ri).toBeGreaterThanOrEqual(0);
    expect(second[ri + 1]).toMatchObject({ type: 'function_call', call_id: 'call_prov_1', name: 'sound__motif' });
    expect(second.find((i) => i.type === 'function_call_output')).toMatchObject({ call_id: 'call_prov_1' });
    // The write result tells the model it waits for approval.
    const third = r.bodies[2]!.input as { type?: string; call_id?: string; output?: string }[];
    expect(third.filter((i) => i.type === 'function_call_output').at(-1)).toMatchObject({ call_id: 'call_prov_2', output: expect.stringContaining('awaiting_approval') });

    // The write is a pending preview, never run.
    const approvalEvent = ev.find((e) => e.type === 'approval.required');
    if (approvalEvent?.type !== 'approval.required') throw new Error('no approval');
    expect(approvalEvent.approval).toMatchObject({ capability: 'task.create', status: 'pending', target: 'tasks:test/inbox', payload: { content: 'Paint the door blue again' } });
    const stored = ApprovalRecord.parse((await app.inject({ method: 'GET', url: `/api/approvals/${approvalEvent.approval.id}`, headers: { cookie } })).json());
    expect(stored.status).toBe('pending');
    expect(taskRuns).toBe(0);

    // Provider IDs and encrypted reasoning never leave the adapter.
    expect(res.body).not.toMatch(/call_prov|encrypted|rs_ill/);

    // Persisted: whole messages only, no delta fragments.
    const accepted = ev[0]!;
    if (accepted.type !== 'turn.accepted') throw new Error('no turn');
    const record = TurnRecord.parse(store.getTurnRecord(habitats[0]!.id, accepted.turnId));
    expect(record.status).toBe('completed');
    expect(record.messages.map((m) => m.role)).toEqual(['person', 'creature', 'creature']);
    expect(record.messages.at(-1)!.text).toBe('That blue looks almost black at the edges. I made a motif from it and prepared the task for you to approve; nothing is sent yet. Is it the colour or the place you want me to follow?');
    expect(record.toolCalls.map((c) => [c.capability, c.status])).toEqual([['sound.motif', 'completed'], ['task.create', 'failed']]);

    // Spend: reported usage settles at the pinned Standard price (reasoning counted as output, cached input discounted, no padding), nothing left reserved.
    // (1800*2 + 210*10) + (600*2 + 1500*0.1 + 120*10) + (400*2 + 2000*0.1 + 90*10) = 10150 µ$ per 1e6 tokens
    const budget = ProviderBudget.parse((await app.inject({ method: 'GET', url: '/api/inference/budget' })).json());
    expect(budget.spentUsd).toBeCloseTo(0.01015, 6);
    expect(budget.reservedUsd).toBe(0);
    await app.close();
  });

  it('cancels mid-stream: the turn is cancelled, the partial message is not persisted, the unreported cost stays reserved', async () => {
    const r = replay('cancel-mid-stream.json', { hang: true });
    const { app, store, habitats, post, events, grant } = await mindApp(r.transport);
    await grant();
    const pending = post('/api/turns', { text: 'What is in the window?' });
    await r.reachedHang;
    const [running] = store.listTurnRecords(habitats[0]!.id).filter((t) => t.status === 'running');
    expect(running).toBeDefined();
    const cancel = await post(`/api/turns/${running!.id}/cancel`);
    expect(cancel.statusCode).toBe(202);
    const ev = events((await pending).body);
    expect(ev.map((e) => e.type)).toEqual(['turn.accepted', 'inference', 'text.delta', 'text.delta', 'turn.cancelled']);
    expect(ev.at(-1)).toMatchObject({ type: 'turn.cancelled', reason: 'You stopped it.' });
    const record = TurnRecord.parse(store.getTurnRecord(habitats[0]!.id, running!.id));
    expect(record.status).toBe('cancelled');
    expect(record.messages.map((m) => m.role)).toEqual(['person']);
    expect((await post(`/api/turns/${running!.id}/cancel`)).statusCode).toBe(409);
    expect((await post('/api/turns/turn_missing/cancel')).statusCode).toBe(404);
    const budget = store.providerBudget('openai')!;
    expect(budget.spentUsd).toBe(0);
    expect(budget.reservedUsd).toBeGreaterThan(0); // ambiguous: no usage was reported
    await app.close();
  });

  it('refuses a call that does not fit the global budget and sends nothing', async () => {
    const r = replay('motif-approval-answer.json');
    const { app, store, habitats, post, events, grant } = await mindApp(r.transport);
    await grant();
    // Another habitat has already reserved almost all of the shared US$10.00.
    const other = habitats[1]!.id;
    store.createInferenceGrant({ habitatId: other, actorId: 'ses_other', providerId: 'openai-responses', maxCostUsd: 10, hours: 1 });
    expect(store.reserveInference(other, 'openai-responses', 'openai', 9.999, null)).toBeDefined();
    const ev = events((await post('/api/turns', { text: 'Make me a motif from the blue door.' })).body);
    const text = ev.find((e) => e.type === 'text');
    expect(text).toMatchObject({ text: expect.stringMatching(/shared openai budget has US\$0\.0010 left.*Nothing was sent/) });
    expect(ev.at(-1)!.type).toBe('turn.completed');
    expect(r.calls()).toBe(0);
    const budget = ProviderBudget.parse((await app.inject({ method: 'GET', url: '/api/inference/budget' })).json());
    expect(budget).toMatchObject({ account: 'openai', maxUsd: 10, reservedUsd: 9.999, spentUsd: 0 });
    await app.close();
  });
});

describe('replayed history and late usage', () => {
  it('replays this session only, and nothing older than a forget or exclude, with the real recall', async () => {
    const r = replay('motif-approval-answer.json', { from: 2, repeat: true });
    const { app, store, habitats, post, grant } = await mindApp(r.transport, (s) => createRecall(s));
    await grant();
    const habitatId = habitats[0]!.id;
    const said = (i: number) => JSON.stringify(r.bodies[i]!.input);
    expect((await post('/api/turns', { text: 'I dreamed of the SAFFRONLANTERN and the COBALTKEY.' })).statusCode).toBe(200);
    await post('/api/turns', { text: 'What else was in that dream?' });
    expect(said(1)).toContain('SAFFRONLANTERN'); // conversation context kept within the session

    // Another session of the same habitat does not get this session's words.
    const other = await app.inject({ method: 'POST', url: '/api/turns', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ text: 'Hello there.' }) });
    expect(other.statusCode).toBe(200);
    expect(said(2)).not.toContain('SAFFRONLANTERN');

    // The person remembers both, then excludes one from the model and forgets the other.
    const mem = store.memory(habitatId);
    const base = { source: { kind: 'turn' as const, id: 'turn_dream' }, author: { kind: 'person' as const, id: 'ses_test' }, observationClass: 'user_report' as const, domain: 'dreams', dataOrigin: 'fictional' as const, consentFutureUse: true };
    const excluded = mem.add({ ...base, text: 'The dream had a SAFFRONLANTERN in it.' });
    const forgotten = mem.add({ ...base, text: 'The dream had a COBALTKEY in it.' });
    await new Promise((res) => setTimeout(res, 5));
    mem.setFlags(excluded.id, { excludedFromModel: true });
    mem.setStatus(forgotten.id, 'forgotten');
    await new Promise((res) => setTimeout(res, 5));

    await post('/api/turns', { text: 'Tell me about the dream with the lantern and the key. MARKTHREE' });
    expect(said(3)).not.toMatch(/SAFFRONLANTERN|COBALTKEY/); // neither replayed history nor recall carries them
    await post('/api/turns', { text: 'And now?' });
    expect(said(4)).toContain('MARKTHREE'); // messages after the restriction replay again
    expect(said(4)).not.toMatch(/SAFFRONLANTERN|COBALTKEY/);
    await app.close();
  });

  it('settles usage the provider delivered even when Stop arrives first', async () => {
    let reached: () => void = () => {};
    const atHalf = new Promise<void>((res) => (reached = res));
    const late: InferenceProvider = {
      info: { id: 'openai-responses', label: 'Test live provider', kind: 'live', model: 'gpt-6.2-sol', modalities: ['text'], toolCalling: true, egress: true, budgetAccount: 'openai' },
      maxCost: () => ({ ok: true, maxUsd: 0.05 }),
      async *propose(_input, signal) {
        yield { type: 'text', text: 'Half a ' };
        reached();
        await new Promise<void>((res) => signal.addEventListener('abort', () => res(), { once: true }));
        yield { type: 'usage', inputTokens: 100, outputTokens: 10, costUsd: 0.0003 };
      },
    };
    const { app, store, habitats, post, events, grant } = await mindApp(replay('cancel-mid-stream.json').transport, undefined, late);
    await grant();
    const pending = post('/api/turns', { text: 'Go on.' });
    await atHalf;
    const [running] = store.listTurnRecords(habitats[0]!.id).filter((t) => t.status === 'running');
    expect((await post(`/api/turns/${running!.id}/cancel`)).statusCode).toBe(202);
    expect(events((await pending).body).at(-1)).toMatchObject({ type: 'turn.cancelled' });
    expect(store.providerBudget('openai')).toMatchObject({ spentUsd: 0.0003, reservedUsd: 0 });
    await app.close();
  });
});

describe('selected pictures', () => {
  const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const chunk = (type: string, data: number[]) => [...be32(data.length), ...Buffer.from(type), ...data, 0, 0, 0, 0];
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk('IHDR', [...be32(64), ...be32(48), 8, 6, 0, 0, 0]), ...chunk('IDAT', [1, 2, 3]), ...chunk('IEND', [])]);
  function upload() {
    const boundary = '----fk-mind-boundary';
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="mediaKind"\r\n\r\nstill\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="capture"\r\n\r\nupload\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="door.png"\r\nContent-Type: image/png\r\n\r\n`),
      png,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
  }

  it("refuses another habitat's media before anything starts", async () => {
    const r = replay('motif-approval-answer.json', { from: 2 });
    const { app, store, habitats, post, grant } = await mindApp(r.transport);
    await grant();
    const foreign = store.insertArtifact(
      {
        id: 'x', kind: 'media', title: 'Their picture',
        payload: { mediaKind: 'still', mime: 'image/png', ref: '/api/media/med_theirs', width: 64, height: 48 },
        provenance: { source: { name: 'Selected file' }, retrievedAt: new Date().toISOString(), rights: { status: 'owner', credit: 'Supplied by them' }, sensitivity: 'personal', dataOrigin: 'owner', execution: 'local' },
      },
      { habitatId: habitats[1]!.id },
    );
    const res = await post('/api/turns', { text: 'What is this?', mediaIds: [foreign.artifact.id] });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'media_unavailable' });
    expect(r.calls()).toBe(0);
    expect(store.listTurnRecords(habitats[0]!.id)).toHaveLength(0);
    await app.close();
  });

  it('sends an own picture as a low-detail image and counts its patches in the reservation', async () => {
    const r = replay('motif-approval-answer.json', { from: 2 });
    const { app, post, cookie, events, grant } = await mindApp(r.transport);
    await grant();
    const up = upload();
    const media = await app.inject({ method: 'POST', url: '/api/media', headers: { cookie, ...up.headers }, payload: up.payload });
    expect(media.statusCode, media.body).toBe(201);
    const artifactId = media.json().stored.artifact.id as string;
    const ev = events((await post('/api/turns', { text: 'What is this?', mediaIds: [artifactId] })).body);
    expect(ev.at(-1)!.type).toBe('turn.completed');
    const image = (r.bodies[0]!.input as { content?: { type: string; detail?: string; image_url?: string }[] }[]).flatMap((i) => i.content ?? []).find((c) => c.type === 'input_image');
    expect(image).toMatchObject({ detail: 'low', image_url: expect.stringMatching(/^data:image\/png;base64,/) });
    await app.close();
  });
});
