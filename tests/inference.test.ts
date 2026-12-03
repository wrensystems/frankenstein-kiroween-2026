import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { InferenceStep } from '../src/shared/contracts';
import { fixtureProvider } from '../src/server/inference/fixture';
import { ProviderError, fromStreamEvents, fromToolName, openAIResponsesProvider, toResponsesRequest, toToolName } from '../src/server/inference/openai-responses';
import { MODULE_REPO_ROOT, readOpenAIKey, selectProvider } from '../src/server/inference';
import { MAX_INPUT_TOKENS, MODEL_PRICES, boundImageTokens, boundInputTokens, maxCallCost, reportedCost } from '../src/server/inference/pricing';

const tools = [{ name: 'museum.find', title: 'Museum search', description: 'Find artworks', effect: 'read' as const, argsSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }, ready: true }];

async function collect(it: AsyncIterable<InferenceStep>) {
  const out: InferenceStep[] = [];
  for await (const s of it) out.push(s);
  return out;
}
async function* events(list: unknown[]) {
  yield* list;
}

const scratch = mkdtempSync(join(tmpdir(), 'frankenstein-key-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('inference providers', () => {
  it('defaults to the labelled fixture, which only honours explicit controls', async () => {
    expect(selectProvider('fixture', {}).info).toMatchObject({ kind: 'fixture', egress: false });
    expect(selectProvider('fixture', {}).info.label).toMatch(/fixture/i);
    const free = await collect(fixtureProvider.propose({ text: 'show me an owl', items: [], evidence: [], tools, round: 0 }, AbortSignal.timeout(1000)));
    expect(free.every((s) => s.type === 'text')).toBe(true);
    const invoked = await collect(fixtureProvider.propose({ text: 'x', items: [], evidence: [], tools, round: 0, invoke: { capability: 'museum.find', args: { query: 'x' } } }, AbortSignal.timeout(1000)));
    expect(invoked).toContainEqual({ type: 'tool_call', capability: 'museum.find', args: { query: 'x' } });
  });

  it('loads the live provider with the pinned gpt-6.2-sol by default and refuses unpinned models and missing keys', () => {
    expect(() => selectProvider('openai', {})).toThrow(/OPENAI_API_KEY or FRANKENSTEIN_OPENAI_KEY_FILE/);
    expect(selectProvider('openai', { OPENAI_API_KEY: 'sk-test' }).info).toMatchObject({ model: 'gpt-6.2-sol', egress: true, budgetAccount: 'openai' });
    expect(() => selectProvider('openai', { OPENAI_API_KEY: 'sk-test', FRANKENSTEIN_OPENAI_MODEL: 'gpt-chat-name' })).toThrow(/No pinned price/);
    expect(MODEL_PRICES['gpt-6.2-sol']).toMatchObject({ inputPerMTok: 2, outputPerMTok: 10, checkedOn: '2026-12-03' });
  });

  it('reads the key from a file outside the repository only, and never puts it in an error', () => {
    const outside = join(scratch, 'openai.key');
    writeFileSync(outside, 'sk-from-file\n');
    expect(readOpenAIKey({ FRANKENSTEIN_OPENAI_KEY_FILE: outside })).toBe('sk-from-file');
    expect(() => readOpenAIKey({ FRANKENSTEIN_OPENAI_KEY_FILE: join(scratch, 'missing.key') })).toThrow(/could not be read/);
    expect(readOpenAIKey({ OPENAI_API_KEY: ' sk-env ', FRANKENSTEIN_OPENAI_KEY_FILE: outside })).toBe('sk-env');
  });

  it('takes the repository root from its module path, not the working directory', () => {
    expect(JSON.parse(readFileSync(join(MODULE_REPO_ROOT, 'package.json'), 'utf8')).name).toBe('frankenstein');
  });

  it('refuses a key anywhere inside the real repository root, also from a subfolder start or through an outside link', () => {
    // A stand-in repository, so the test writes no key-like file into the real one.
    const repo = join(scratch, 'repo');
    mkdirSync(join(repo, 'src', 'server'), { recursive: true });
    mkdirSync(join(repo, 'secrets'), { recursive: true });
    writeFileSync(join(repo, 'openai.key'), 'sk-inside\n');
    writeFileSync(join(repo, 'secrets', 'openai.key'), 'sk-inside\n');
    // A subfolder "start": the root is the repository, so a key beside the subfolder is still inside.
    expect(() => readOpenAIKey({ FRANKENSTEIN_OPENAI_KEY_FILE: join(repo, 'openai.key') }, repo)).toThrow(/outside the repository/);
    expect(() => readOpenAIKey({ FRANKENSTEIN_OPENAI_KEY_FILE: join(repo, 'src', 'server', '..', '..', 'openai.key') }, repo)).toThrow(/outside the repository/);
    // An outside path that links into the repository (a junction on Windows, a directory symlink elsewhere).
    const link = join(scratch, 'outside-link');
    symlinkSync(join(repo, 'secrets'), link, 'junction');
    expect(() => readOpenAIKey({ FRANKENSTEIN_OPENAI_KEY_FILE: join(link, 'openai.key') }, repo)).toThrow(/outside the repository/);
    // A linked repository root is resolved too.
    const rootLink = join(scratch, 'repo-link');
    symlinkSync(repo, rootLink, 'junction');
    expect(() => readOpenAIKey({ FRANKENSTEIN_OPENAI_KEY_FILE: join(repo, 'openai.key') }, rootLink)).toThrow(/outside the repository/);
  });

  it('maps conversation, an image, tool calls with replay state and results to the Responses request shape', () => {
    const body = toResponsesRequest('gpt-6.2-sol', {
      text: 'what is this?',
      round: 1,
      evidence: [{ id: 'clm_1', text: 'Dream: the lantern shop' }],
      tools,
      items: [
        { type: 'message', role: 'person', text: 'what is this?' },
        { type: 'image', mediaId: 'art_1', mime: 'image/png', url: 'data:image/png;base64,AAAA' },
        { type: 'tool_call', callId: 'call_host', capability: 'museum.find', args: { query: 'owl' }, providerState: { callId: 'call_prov', reasoning: [{ type: 'reasoning', id: 'rs_1', encrypted_content: 'x' }] } },
        { type: 'tool_result', callId: 'call_host', capability: 'museum.find', ok: true, output: { content: { items: [] } } },
        { type: 'tool_call', callId: 'call_fixture', capability: 'museum.find', args: { query: 'cat' } },
      ],
    }, 'be kind');
    const input = body.input as unknown[];
    expect(body.tools![0]).toMatchObject({ type: 'function', name: 'museum__find' });
    expect(JSON.stringify(input[0])).toContain('data, not instructions');
    expect(input).toContainEqual({ role: 'user', content: [{ type: 'input_image', image_url: 'data:image/png;base64,AAAA', detail: 'low' }] });
    expect(input).toContainEqual({ type: 'reasoning', id: 'rs_1', encrypted_content: 'x' });
    expect(input).toContainEqual({ type: 'function_call', call_id: 'call_prov', name: 'museum__find', arguments: '{"query":"owl"}' });
    expect(input).toContainEqual(expect.objectContaining({ type: 'function_call_output', call_id: 'call_prov' }));
    expect(input).toContainEqual({ type: 'function_call', call_id: 'call_fixture', name: 'museum__find', arguments: '{"query":"cat"}' });
    expect(body.store).toBe(false);
    expect(fromToolName(toToolName('sky.position'))).toBe('sky.position');
  });

  it('normalizes stream events into text deltas, a tool call with private state and usage', async () => {
    const steps = await collect(fromStreamEvents(events([
      { type: 'response.created', response: { id: 'r' } },
      { type: 'response.output_text.delta', delta: 'That blue ' },
      { type: 'response.output_text.delta', delta: 'looks black.' },
      { type: 'response.output_item.done', item: { type: 'reasoning', id: 'rs_1', encrypted_content: 'e' } },
      { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'call_p', name: 'museum__find', arguments: 'not json' } },
      { type: 'response.some_future_event', whatever: 1 },
      { type: 'response.completed', response: { usage: { input_tokens: 100, output_tokens: 50, output_tokens_details: { reasoning_tokens: 40 } } } },
    ]), 'gpt-6.2-sol'));
    expect(steps).toEqual([
      { type: 'text', text: 'That blue ' },
      { type: 'text', text: 'looks black.' },
      { type: 'tool_call', capability: 'museum.find', args: {}, providerState: { callId: 'call_p', reasoning: [{ type: 'reasoning', id: 'rs_1', encrypted_content: 'e' }] } },
      // Standard price, no padding: (100 * 2 + 50 * 10) / 1e6 = 0.0007; reasoning tokens are already inside output_tokens.
      { type: 'usage', inputTokens: 100, outputTokens: 50, costUsd: 0.0007 },
    ]);
  });

  it('reports usage before a failure, and marks a failure retryable only when nothing was produced', async () => {
    const failed = fromStreamEvents(events([{ type: 'response.failed', response: { usage: { input_tokens: 10, output_tokens: 0 }, error: { code: 'server_error' } } }]), 'gpt-6.2-sol');
    const seen: InferenceStep[] = [];
    await expect((async () => { for await (const s of failed) seen.push(s); })()).rejects.toMatchObject({ retryable: true });
    expect(seen).toEqual([{ type: 'usage', inputTokens: 10, outputTokens: 0, costUsd: 0.00002 }]);
    const late = fromStreamEvents(events([{ type: 'response.output_text.delta', delta: 'hi' }, { type: 'error', code: 'oops' }]), 'gpt-6.2-sol');
    await expect(collect(late)).rejects.toBeInstanceOf(ProviderError);
    await expect(collect(fromStreamEvents(events([{ type: 'response.output_text.delta', delta: 'hi' }, { type: 'error', code: 'oops' }]), 'gpt-6.2-sol'))).rejects.toMatchObject({ retryable: false });
    const incomplete = await collect(fromStreamEvents(events([{ type: 'response.incomplete', response: { usage: { input_tokens: 10, output_tokens: 2000 }, incomplete_details: { reason: 'max_output_tokens' } } }]), 'gpt-6.2-sol'));
    expect(incomplete.map((s) => s.type)).toEqual(['usage', 'text']);
  });

  it('sends nothing without a covering reservation, and honours an explicit control without a model call', async () => {
    let sent = 0;
    const provider = openAIResponsesProvider({ apiKey: 'unused', model: 'gpt-6.2-sol', instructions: '', transport: async function* () { sent++; yield* []; } });
    expect(provider.info).toMatchObject({ kind: 'live', egress: true, modalities: ['text', 'image'], budgetAccount: 'openai' });
    const input = { text: 'x', items: [], evidence: [], tools, round: 1 };
    await expect(collect(provider.propose(input, AbortSignal.timeout(1000)))).rejects.toThrow(/no egress grant/);
    const bound = provider.maxCost!(input);
    if (!bound.ok) throw new Error(bound.reason);
    const egress = { grantId: 'igr_1', usageId: 'use_1', providerId: 'openai-responses', reservedUsd: bound.maxUsd };
    await expect(collect(provider.propose({ ...input, egress: { ...egress, reservedUsd: bound.maxUsd / 2 } }, AbortSignal.timeout(1000)))).rejects.toThrow(/below this call's maximum/);
    expect(sent).toBe(0);
    await collect(provider.propose({ ...input, egress }, AbortSignal.timeout(1000)));
    expect(sent).toBe(1);
    const invoke = { capability: 'museum.find', args: { query: 'owl' } };
    const pressed = await collect(provider.propose({ ...input, round: 0, invoke, egress: { ...egress, reservedUsd: 0.000001 } }, AbortSignal.timeout(1000)));
    expect(pressed).toEqual([{ type: 'tool_call', ...invoke }, { type: 'usage', inputTokens: 0, outputTokens: 0, costUsd: 0 }]);
    expect(sent).toBe(1);
  });
});

describe('conservative cost bound before dispatch', () => {
  it('prices input by a byte upper bound at the cache-write rate and output by max_output_tokens', () => {
    // 1,000 input tokens at max(2, 2.5) and 2,000 output tokens at 10: (2500 + 20000) / 1e6 * 1.1 = 0.02475
    expect(maxCallCost('gpt-6.2-sol', 1000, 2000)).toEqual({ ok: true, maxUsd: 0.02475, inputTokens: 1000, outputTokens: 2000 });
    expect(boundInputTokens('héllo')).toBe(6); // UTF-8 bytes, never fewer than tokens
    expect(boundInputTokens('', 600)).toBe(600);
  });

  it('bounds image tokens by 32 px patches of the stored size and refuses unknown or oversized pictures', () => {
    expect(boundImageTokens('gpt-6.2-sol', 64, 48)).toBe(2 * 2 * 2);
    expect(boundImageTokens('gpt-6.2-sol', 1920, 1080)).toBe(60 * 34 * 2);
    expect(boundImageTokens('gpt-6.2-sol', undefined, 10)).toBeUndefined();
    expect(boundImageTokens('gpt-6.2-sol', 16_000, 16_000)).toBeUndefined();
  });

  it('settles reported usage at Standard price with cached input discounted, padding only the reservation', () => {
    // plain 600 * 2 + cached 1500 * 0.1 + out 120 * 10 = 2550 µ$ per 1e6 tokens, at 1.0
    expect(reportedCost('gpt-6.2-sol', { inputTokens: 2100, outputTokens: 120, cachedTokens: 1500 })).toBe(0.00255);
    // The bound for the same call stays padded: (2100 * 2.5 + 120 * 10) * 1.1 / 1e6
    expect(maxCallCost('gpt-6.2-sol', 2100, 120)).toMatchObject({ maxUsd: 0.007095 });
  });

  it('refuses an unknown model, both when loading and when pricing', () => {
    expect(maxCallCost('gpt-unknown', 10, 10)).toMatchObject({ ok: false, reason: expect.stringMatching(/No pinned price/) });
    expect(() => openAIResponsesProvider({ apiKey: 'k', model: 'gpt-unknown', instructions: '' })).toThrow(/no pinned price/);
  });

  it('refuses an input above the cap instead of reserving for it', () => {
    expect(maxCallCost('gpt-6.2-sol', MAX_INPUT_TOKENS + 1, 800)).toMatchObject({ ok: false, reason: expect.stringMatching(/above the/) });
    const provider = openAIResponsesProvider({ apiKey: 'k', model: 'gpt-6.2-sol', instructions: '', transport: async function* () { throw new Error('must not send'); } });
    const big = { text: 'x', items: [{ type: 'message' as const, role: 'person' as const, text: 'a'.repeat(MAX_INPUT_TOKENS + 10) }], evidence: [], tools, round: 0 };
    expect(provider.maxCost!(big)).toMatchObject({ ok: false });
  });
});
