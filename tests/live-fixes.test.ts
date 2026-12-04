import OpenAI from 'openai';
import { describe, expect, it } from 'vitest';
import { InferenceUsageRecord, TurnEvent, type InferenceProvider } from '../src/shared/contracts';
import { buildApp } from '../src/server/app';
import { ProviderError, toProviderError, usageAfterFailure } from '../src/server/inference/openai-responses';
import { Registry } from '../src/server/registry';
import { seedHabitats } from '../src/server/seed';
import { openSpendLedger } from '../src/server/spend-ledger';
import { openStore } from '../src/server/store';
import { splitCitations, withoutCitations } from '../src/client/encounter/cite';
import { initialState, reduce, type Action } from '../src/client/encounter/state';
import { recordedFetch } from './helpers/recorded';

const live = (propose: InferenceProvider['propose']): InferenceProvider => ({
  info: { id: 'openai-responses', label: 'Test live provider', kind: 'live', model: 'gpt-6.2-sol', modalities: ['text'], toolCalling: true, egress: true, budgetAccount: 'openai' },
  maxCost: () => ({ ok: true, maxUsd: 0.05 }),
  propose,
});

async function app(provider: InferenceProvider) {
  const store = openStore(':memory:', undefined, { spend: openSpendLedger(':memory:') });
  const habitats = seedHabitats(store);
  const a = await buildApp({ services: { store, registry: new Registry([]), provider, defaultHabitatId: habitats[0]!.id, now: () => new Date(), fetch: recordedFetch } });
  const cookie = String((await a.inject({ method: 'GET', url: '/api/session' })).headers['set-cookie']).split(';')[0]!;
  const post = (url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    a.inject({ method: 'POST', url, headers: { cookie, ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, payload: payload === undefined ? undefined : JSON.stringify(payload) });
  const get = (url: string) => a.inject({ method: 'GET', url, headers: { cookie } });
  const events = (body: string) => body.trim().split('\n').map((l) => TurnEvent.parse(JSON.parse(l)));
  return { app: a, store, habitatId: habitats[0]!.id, otherHabitat: habitats[1]!.id, post, get, events };
}

describe('1. a refusal before any model work settles at zero', () => {
  it('marks a pre-stream 4xx notSent, and nothing else', () => {
    const signal = new AbortController().signal;
    const bad = toProviderError(new OpenAI.APIError(401, { code: 'invalid_api_key' }, 'bad key', new Headers()), signal, true) as ProviderError;
    expect(bad).toMatchObject({ notSent: true, retryable: false });
    expect(bad.message).toBe('The model service answered HTTP 401 (invalid_api_key).');
    expect(usageAfterFailure(bad)).toEqual({ inputTokens: 0, outputTokens: 0, costUsd: 0 });
    for (const status of [400, 403, 404, 422, 429]) expect((toProviderError(new OpenAI.APIError(status, {}, 'x', new Headers()), signal, true) as ProviderError).notSent).toBe(true);
    // Mid-stream, or a server error, may have done work: keep the hold.
    expect((toProviderError(new OpenAI.APIError(401, {}, 'x', new Headers()), signal, false) as ProviderError).notSent).toBe(false);
    expect((toProviderError(new OpenAI.APIError(500, {}, 'x', new Headers()), signal, true) as ProviderError).notSent).toBe(false);
    expect((toProviderError(new OpenAI.APIConnectionError({ message: 'x' }), signal, true) as ProviderError).notSent).toBe(false);
    expect(usageAfterFailure(new Error('x'))).toBeUndefined();
  });

  it('a turn refused with 401 holds nothing and spends nothing', async () => {
    const t = await app(live(async function* () {
      throw new ProviderError('The model service answered HTTP 401 (invalid_api_key).', false, true);
    }));
    expect((await t.post('/api/inference/grants', { providerId: 'openai-responses', maxCostUsd: 1 })).statusCode).toBe(201);
    const ev = t.events((await t.post('/api/turns', { text: 'Hello.' })).body);
    expect(ev.at(-1)).toMatchObject({ type: 'turn.failed' });
    expect(t.store.providerBudget('openai')).toMatchObject({ reservedUsd: 0, spentUsd: 0 });
    expect(t.store.listInferenceUsage(t.habitatId)).toMatchObject([{ status: 'settled', costUsd: 0 }]);
    await t.app.close();
  });
});

describe('2. a person releases a held call', () => {
  it('lists held calls, releases one only with confirmation, records who and when, and only once', async () => {
    const t = await app(live(async function* () {
      yield { type: 'text', text: 'Half' }; // no usage: the hold stays
    }));
    await t.post('/api/inference/grants', { providerId: 'openai-responses', maxCostUsd: 1 });
    await t.post('/api/turns', { text: 'Hello.' });
    expect(t.store.providerBudget('openai')).toMatchObject({ reservedUsd: 0.05, spentUsd: 0 });
    const held = (await t.get('/api/inference/usage?status=ambiguous')).json().usage.map((u: unknown) => InferenceUsageRecord.parse(u));
    expect(held).toHaveLength(1);
    const url = `/api/inference/usage/${held[0].id}/release`;
    expect((await t.post(url, {})).statusCode).toBe(400);
    expect((await t.post(url, { confirm: true }, { origin: 'https://evil.example' })).statusCode).toBe(403);
    process.env.FRANKENSTEIN_HOSTED = '1';
    try {
      expect((await t.post(url, { confirm: true })).json()).toMatchObject({ error: 'local_only' });
    } finally {
      delete process.env.FRANKENSTEIN_HOSTED;
    }
    const res = await t.post(url, { confirm: true });
    expect(res.statusCode).toBe(200);
    const released = InferenceUsageRecord.parse(res.json());
    expect(released).toMatchObject({ status: 'settled', costUsd: 0, releasedBy: expect.stringMatching(/^ses_/) });
    expect(released.releasedAt).not.toBeNull();
    expect(t.store.providerBudget('openai')).toMatchObject({ reservedUsd: 0, spentUsd: 0 });
    expect(t.store.listInferenceGrants(t.habitatId)[0]).toMatchObject({ reservedUsd: 0, spentUsd: 0 });
    expect((await t.post(url, { confirm: true })).statusCode).toBe(409);
    await t.app.close();
  });

  it("cannot release another habitat's hold or a settled call", async () => {
    const t = await app(live(async function* () {}));
    t.store.createInferenceGrant({ habitatId: t.otherHabitat, actorId: 'ses_x', providerId: 'openai-responses', maxCostUsd: 1, hours: 1 });
    const theirs = t.store.reserveInference(t.otherHabitat, 'openai-responses', 'openai', 0.01, null)!;
    t.store.settleInference(t.otherHabitat, theirs.usageId, {});
    expect((await t.post(`/api/inference/usage/${theirs.usageId}/release`, { confirm: true })).statusCode).toBe(409);
    expect(t.store.releaseInferenceUsage(t.habitatId, theirs.usageId, 'ses_me')).toBeUndefined();
    expect(t.store.providerBudget('openai')!.reservedUsd).toBe(0.01);
    await t.app.close();
  });
});

describe('3. spend charges the grant the turn reserved against', () => {
  it('picks the newest grant, keeps a turn on its grant, and a revoked grant pays for nothing', async () => {
    const t = await app(live(async function* () {}));
    const old = t.store.createInferenceGrant({ habitatId: t.habitatId, actorId: 'ses_a', providerId: 'openai-responses', maxCostUsd: 0.25, hours: 1 });
    await new Promise((r) => setTimeout(r, 5));
    const fresh = t.store.createInferenceGrant({ habitatId: t.habitatId, actorId: 'ses_a', providerId: 'openai-responses', maxCostUsd: 2, hours: 1 });
    expect(t.store.reserveInference(t.habitatId, 'openai-responses', 'openai', 0.01, null)!.grantId).toBe(fresh.id);
    expect(t.store.reserveInference(t.habitatId, 'openai-responses', 'openai', 0.01, null, old.id)!.grantId).toBe(old.id);
    t.store.revokeInferenceGrant(t.habitatId, fresh.id);
    expect(t.store.reserveInference(t.habitatId, 'openai-responses', 'openai', 0.01, null)!.grantId).toBe(old.id);
    t.store.revokeInferenceGrant(t.habitatId, old.id);
    expect(t.store.reserveInference(t.habitatId, 'openai-responses', 'openai', 0.01, null)).toBeUndefined();
    await t.app.close();
  });

  it('a live turn settles on the grant the person just made', async () => {
    const t = await app(live(async function* () {
      yield { type: 'text', text: 'Hi.' };
      yield { type: 'usage', inputTokens: 10, outputTokens: 2, costUsd: 0.001 };
    }));
    t.store.createInferenceGrant({ habitatId: t.habitatId, actorId: 'ses_smoke', providerId: 'openai-responses', maxCostUsd: 0.25, hours: 1 });
    await new Promise((r) => setTimeout(r, 5));
    const mine = (await t.post('/api/inference/grants', { providerId: 'openai-responses', maxCostUsd: 2 })).json();
    await t.post('/api/turns', { text: 'Hello.' });
    const grants = t.store.listInferenceGrants(t.habitatId);
    expect(grants.find((g) => g.id === mine.id)).toMatchObject({ spentUsd: 0.001 });
    expect(grants.find((g) => g.id !== mine.id)).toMatchObject({ spentUsd: 0 });
    await t.app.close();
  });
});

describe('4. cited claim IDs never reach the person', () => {
  it('splits citations into marks and strips them for search and speech', () => {
    const text = 'You told me about the stage set. [clm_1aae20a2-8513-4286-93fa-ddd431cbc6a1] Does that still feel right? [clm_a, clm_b]';
    expect(splitCitations(text)).toEqual([
      { kind: 'text', text: 'You told me about the stage set.' },
      { kind: 'cite', claimIds: ['clm_1aae20a2-8513-4286-93fa-ddd431cbc6a1'] },
      { kind: 'text', text: ' Does that still feel right?' },
      { kind: 'cite', claimIds: ['clm_a', 'clm_b'] },
    ]);
    expect(withoutCitations(text)).toBe('You told me about the stage set. Does that still feel right?');
    // A citation still arriving is hidden while streaming.
    expect(splitCitations('The blue door [clm_8d5', true)).toEqual([{ kind: 'text', text: 'The blue door' }]);
    expect(splitCitations('An ordinary [note] stays.')).toEqual([{ kind: 'text', text: 'An ordinary [note] stays.' }]);
  });

  it('the screen-reader announcement carries no claim ID', () => {
    const sent = reduce(initialState, { type: 'sent', turn: { text: 'hello', evidenceIds: [] }, echo: true, attachments: [] } as Action);
    const s = reduce(sent, { type: 'event', event: { type: 'text', text: 'You said the stage set. [clm_1aae20a2]' } } as Action);
    expect(s.announcement).toBe('You said the stage set.');
  });
});
