import { describe, expect, it } from 'vitest';
import { InferenceStep } from '../src/shared/contracts';
import { fixtureProvider } from '../src/server/inference/fixture';
import { fromResponsesBody, fromToolName, openAIResponsesProvider, toResponsesRequest, toToolName } from '../src/server/inference/openai-responses';
import { selectProvider } from '../src/server/inference';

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
    expect(body.input).toContainEqual({ role: 'user', content: [{ type: 'input_image', image_url: 'data:image/png;base64,AAAA' }] });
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
    const provider = openAIResponsesProvider({ apiKey: 'unused', model: 'gpt-test', instructions: '', transport: async () => documented });
    expect(provider.info).toMatchObject({ kind: 'live', egress: true, modalities: ['text', 'image'] });
    await expect(collect(provider.propose({ text: 'x', items: [], evidence: [], tools, round: 0 }, AbortSignal.timeout(1000)))).rejects.toThrow(/no egress grant/);
    const egress = { grantId: 'igr_1', usageId: 'use_1', providerId: 'openai-responses', reservedUsd: 0.05 };
    const steps = await collect(provider.propose({ text: 'x', items: [], evidence: [], tools, round: 0, egress }, AbortSignal.timeout(1000)));
    expect(steps.map((s) => s.type)).toEqual(['text', 'tool_call', 'usage']);
    expect(fromToolName(toToolName('sky.position'))).toBe('sky.position');
  });
});
