import { describe, expect, it } from 'vitest';
import { InferenceStep } from '../src/shared/contracts';
import { fixtureProvider } from '../src/server/inference/fixture';
import { fromResponsesBody, fromToolName, openAIResponsesProvider, toResponsesRequest, toToolName } from '../src/server/inference/openai-responses';
import { selectProvider } from '../src/server/inference';
import { IMAGE_INPUT_TOKENS, MAX_INPUT_TOKENS, boundInputTokens, maxCallCost } from '../src/server/inference/pricing';

const tools = [{ name: 'museum.find', title: 'Museum search', description: 'Find artworks', effect: 'read' as const, argsSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }, ready: true }];

async function collect(it: AsyncIterable<InferenceStep>) {
  const out: InferenceStep[] = [];
  for await (const s of it) out.push(s);
  return out;
}

describe('inference providers', () => {
  it('defaults to the labelled fixture, which only honours explicit controls', async () => {
    expect(selectProvider().info).toMatchObject({ kind: 'fixture', egress: false });
    expect(selectProvider().info.label).toMatch(/fixture/i);
    const free = await collect(fixtureProvider.propose({ text: 'show me an owl', items: [], evidence: [], tools, round: 0 }, AbortSignal.timeout(1000)));
    expect(free.every((s) => s.type === 'text')).toBe(true);
    const invoked = await collect(fixtureProvider.propose({ text: 'x', items: [], evidence: [], tools, round: 0, invoke: { capability: 'museum.find', args: { query: 'x' } } }, AbortSignal.timeout(1000)));
    expect(invoked).toContainEqual({ type: 'tool_call', capability: 'museum.find', args: { query: 'x' } });
  });

  it('refuses to load the live provider without key and pinned model', () => {
    expect(() => selectProvider('openai')).toThrow(/OPENAI_API_KEY/);
  });

  it('maps conversation, an image and tool results to the Responses request shape', () => {
    const body = toResponsesRequest('gpt-test', {
      text: 'what is this?',
      round: 1,
      evidence: [{ id: 'art_1', text: 'Dream: the lantern shop' }],
      tools,
      items: [
        { type: 'message', role: 'person', text: 'what is this?' },
        { type: 'image', mediaId: 'med_1', mime: 'image/png', url: 'data:image/png;base64,AAAA' },
        { type: 'tool_call', callId: 'call_1', capability: 'museum.find', args: { query: 'owl' } },
        { type: 'tool_result', callId: 'call_1', capability: 'museum.find', ok: true, output: { content: { items: [] } } },
      ],
    }, 'be kind');
    expect(body.tools[0]).toMatchObject({ type: 'function', name: 'museum__find' });
    expect(body.input).toContainEqual({ role: 'user', content: [{ type: 'input_image', image_url: 'data:image/png;base64,AAAA', detail: 'low' }] });
    expect(body.input).toContainEqual({ type: 'function_call', call_id: 'call_1', name: 'museum__find', arguments: '{"query":"owl"}' });
    expect(body.input.at(-1)).toMatchObject({ type: 'function_call_output', call_id: 'call_1' });
    expect(body.store).toBe(false);
  });

  it('normalizes a Responses body into text, a named tool call and usage', async () => {
    // Shape from the Responses API reference (function calling example), values illustrative.
    const documented = {
      id: 'resp_example',
      object: 'response',
      output: [
        { type: 'message', id: 'msg_1', role: 'assistant', content: [{ type: 'output_text', text: 'That blue looks almost black at the edges.', annotations: [] }] },
        { type: 'function_call', id: 'fc_1', call_id: 'call_abc', name: 'museum__find', arguments: '{"query":"blue door"}', status: 'completed' },
      ],
      usage: { input_tokens: 120, output_tokens: 30, total_tokens: 150 },
    };
    expect(fromResponsesBody(documented)).toEqual([
      { type: 'text', text: 'That blue looks almost black at the edges.' },
      { type: 'tool_call', capability: 'museum.find', args: { query: 'blue door' } },
      { type: 'usage', inputTokens: 120, outputTokens: 30 },
    ]);
    let sent = 0;
    const provider = openAIResponsesProvider({ apiKey: 'unused', model: 'gpt-5.4-mini', instructions: '', transport: async () => { sent++; return documented; } });
    expect(provider.info).toMatchObject({ kind: 'live', egress: true, modalities: ['text', 'image'] });
    const input = { text: 'x', items: [], evidence: [], tools, round: 0 };
    await expect(collect(provider.propose(input, AbortSignal.timeout(1000)))).rejects.toThrow(/no egress grant/);
    const bound = provider.maxCost!(input);
    if (!bound.ok) throw new Error(bound.reason);
    const egress = { grantId: 'igr_1', usageId: 'use_1', providerId: 'openai-responses', reservedUsd: bound.maxUsd };
    await expect(collect(provider.propose({ ...input, egress: { ...egress, reservedUsd: bound.maxUsd / 2 } }, AbortSignal.timeout(1000)))).rejects.toThrow(/below this call's maximum/);
    expect(sent).toBe(0);
    const steps = await collect(provider.propose({ ...input, egress }, AbortSignal.timeout(1000)));
    expect(steps.map((s) => s.type)).toEqual(['text', 'tool_call', 'usage']);
    // Reported cost at the pinned price: (120 * 0.75 + 30 * 4.5) / 1e6 * 1.1 = 0.0002475 -> rounded up to the micro-dollar.
    expect(steps.at(-1)).toMatchObject({ type: 'usage', costUsd: 0.000248 });
    expect(sent).toBe(1);
    expect(fromToolName(toToolName('sky.position'))).toBe('sky.position');
  });
});

describe('conservative cost bound before dispatch', () => {
  it('prices input by a byte upper bound and output by max_output_tokens at the pinned rate', () => {
    // 1,000 input tokens and 800 output tokens: (1000 * 0.75 + 800 * 4.5) / 1e6 * 1.1 = 0.004785
    expect(maxCallCost('gpt-5.4-mini', 1000, 800)).toEqual({ ok: true, maxUsd: 0.004785, inputTokens: 1000, outputTokens: 800 });
    expect(boundInputTokens('héllo', 0)).toBe(6); // UTF-8 bytes, never fewer than tokens
    expect(boundInputTokens('', 2)).toBe(2 * IMAGE_INPUT_TOKENS);
  });

  it('refuses an unknown model, both when loading and when pricing', () => {
    expect(maxCallCost('gpt-unknown', 10, 10)).toMatchObject({ ok: false, reason: expect.stringMatching(/No pinned price/) });
    expect(() => openAIResponsesProvider({ apiKey: 'k', model: 'gpt-unknown', instructions: '' })).toThrow(/no pinned price/);
  });

  it('refuses an input above the cap instead of reserving for it', () => {
    expect(maxCallCost('gpt-5.4-mini', MAX_INPUT_TOKENS + 1, 800)).toMatchObject({ ok: false, reason: expect.stringMatching(/above the/) });
    const provider = openAIResponsesProvider({ apiKey: 'k', model: 'gpt-5.4-mini', instructions: '', transport: async () => { throw new Error('must not send'); } });
    const big = { text: 'x', items: [{ type: 'message' as const, role: 'person' as const, text: 'a'.repeat(MAX_INPUT_TOKENS + 10) }], evidence: [], tools, round: 0 };
    expect(provider.maxCost!(big)).toMatchObject({ ok: false });
  });
});
