import { z } from 'zod';
import type { InferenceInput, InferenceItem, InferenceProvider, InferenceStep, ToolDescription } from '../../shared/contracts';
import { MODEL_PRICES, boundInputTokens, maxCallCost, reportedCost, type ModelPrice } from './pricing';

/**
 * OpenAI Responses API adapter (text, selected images, named function tools).
 * NOT QUALIFIED: no live call has been made. It is only selectable when an API
 * key, a pinned model ID and explicit egress approval are all present, and the
 * fixture provider stays the default. Provider call IDs never leave this file.
 * Request/response shapes follow https://platform.openai.com/docs/api-reference/responses.
 */

/** Function names allow [a-zA-Z0-9_-] only, so `museum.find` travels as `museum__find`. */
export const toToolName = (capability: string) => capability.replace(/\./g, '__');
export const fromToolName = (name: string) => name.replace(/__/g, '.');

type ResponsesInputItem =
  | { role: 'user' | 'assistant'; content: ({ type: 'input_text' | 'output_text'; text: string } | { type: 'input_image'; image_url: string; detail: 'low' })[] }
  | { type: 'function_call'; call_id: string; name: string; arguments: string }
  | { type: 'function_call_output'; call_id: string; output: string };

export function toResponsesRequest(model: string, input: InferenceInput, instructions: string) {
  const out: ResponsesInputItem[] = [];
  const evidence = input.evidence.length
    ? `Records you may cite by ID:\n${input.evidence.map((e) => `[${e.id}] ${e.text}`).join('\n')}`
    : undefined;
  if (evidence) out.push({ role: 'user', content: [{ type: 'input_text', text: evidence }] });
  for (const item of input.items) out.push(...toInputItems(item));
  return {
    model,
    instructions,
    input: out,
    tools: input.tools.filter((t) => t.ready).map(toFunctionTool),
    tool_choice: input.invoke ? { type: 'function', name: toToolName(input.invoke.capability) } : 'auto',
    parallel_tool_calls: false,
    store: false,
  };
}

function toInputItems(item: InferenceItem): ResponsesInputItem[] {
  switch (item.type) {
    case 'message':
      return [
        item.role === 'person'
          ? { role: 'user', content: [{ type: 'input_text', text: item.text }] }
          : { role: 'assistant', content: [{ type: 'output_text', text: item.text }] },
      ];
    case 'image':
      return [{ role: 'user', content: [{ type: 'input_image', image_url: item.url, detail: 'low' }] }];
    case 'tool_call':
      return [{ type: 'function_call', call_id: item.callId, name: toToolName(item.capability), arguments: JSON.stringify(item.args ?? {}) }];
    case 'tool_result':
      return [{ type: 'function_call_output', call_id: item.callId, output: JSON.stringify({ ok: item.ok, ...((item.output as object) ?? {}) }) }];
  }
}

function toFunctionTool(t: ToolDescription) {
  return { type: 'function' as const, name: toToolName(t.name), description: t.description, parameters: t.argsSchema, strict: false };
}

const ResponsesOutput = z.object({
  output: z.array(
    z.union([
      z.object({
        type: z.literal('message'),
        content: z.array(z.union([z.object({ type: z.literal('output_text'), text: z.string() }), z.object({ type: z.string() }).loose()])),
      }).loose(),
      z.object({ type: z.literal('function_call'), name: z.string(), arguments: z.string(), call_id: z.string() }).loose(),
      z.object({ type: z.string() }).loose(),
    ]),
  ),
  usage: z.object({ input_tokens: z.number().int(), output_tokens: z.number().int() }).loose().optional(),
}).loose();

/** Normalize a Responses API body into inference steps. Unparseable tool arguments become an empty object for the executor to reject. */
export function fromResponsesBody(body: unknown): InferenceStep[] {
  const r = ResponsesOutput.parse(body);
  const steps: InferenceStep[] = [];
  for (const item of r.output) {
    if (item.type === 'message' && 'content' in item && Array.isArray(item.content)) {
      for (const c of item.content as { type: string; text?: string }[]) if (c.type === 'output_text' && c.text) steps.push({ type: 'text', text: c.text });
    } else if (item.type === 'function_call' && 'name' in item) {
      const fc = item as { name: string; arguments: string };
      let args: unknown = {};
      try {
        args = JSON.parse(fc.arguments);
      } catch {
        args = {};
      }
      steps.push({ type: 'tool_call', capability: fromToolName(fc.name), args });
    }
  }
  if (r.usage) steps.push({ type: 'usage', inputTokens: r.usage.input_tokens, outputTokens: r.usage.output_tokens });
  return steps;
}

export interface ResponsesOptions {
  apiKey: string;
  model: string;
  instructions: string;
  /** Caps output (including reasoning) per call so the reservation bounds it. Default 800. */
  maxOutputTokens?: number;
  /** Pinned price table; defaults to MODEL_PRICES. */
  prices?: Readonly<Record<string, ModelPrice>>;
  /** Injectable for tests; defaults to POST https://api.openai.com/v1/responses. shortcut: raw fetch; switch to the pinned official SDK at live qualification. */
  transport?: (body: unknown, signal: AbortSignal) => Promise<unknown>;
}

export function openAIResponsesProvider(opts: ResponsesOptions): InferenceProvider {
  const prices = opts.prices ?? MODEL_PRICES;
  if (!prices[opts.model]) throw new Error(`openai-responses: no pinned price for model "${opts.model}"; refusing to load it.`);
  const maxOutputTokens = opts.maxOutputTokens ?? 800;
  const build = (input: Omit<InferenceInput, 'egress'>) => ({ ...toResponsesRequest(opts.model, input, opts.instructions), max_output_tokens: maxOutputTokens });
  const maxCost = (input: Omit<InferenceInput, 'egress'>) => {
    const body = build(input);
    const images = input.items.filter((i) => i.type === 'image').length;
    // Image data URLs are counted per image, not by their base64 length.
    const text = JSON.stringify(body, (_k, v) => (typeof v === 'string' && v.startsWith('data:') ? '' : v));
    return maxCallCost(opts.model, boundInputTokens(text, images), maxOutputTokens, prices);
  };
  const transport =
    opts.transport ??
    (async (body: unknown, signal: AbortSignal) => {
      const res = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: { authorization: `Bearer ${opts.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
      if (!res.ok) throw new Error(`OpenAI Responses answered HTTP ${res.status}`);
      return res.json();
    });
  return {
    info: { id: 'openai-responses', label: `OpenAI ${opts.model} (unqualified)`, kind: 'live', model: opts.model, modalities: ['text', 'image'], toolCalling: true, egress: true, budgetAccount: 'openai' },
    maxCost,
    async *propose(input, signal) {
      // Refuse to send anything without a grant whose reservation covers this exact call's maximum cost.
      if (!input.egress || input.egress.providerId !== 'openai-responses') {
        throw new Error('openai-responses: no egress grant for this call; nothing was sent.');
      }
      const bound = maxCost(input);
      if (!bound.ok) throw new Error(`openai-responses: ${bound.reason} Nothing was sent.`);
      if (input.egress.reservedUsd < bound.maxUsd) {
        throw new Error(`openai-responses: reserved $${input.egress.reservedUsd} is below this call's maximum $${bound.maxUsd}; nothing was sent.`);
      }
      const body = await transport(build(input), signal);
      for (const step of fromResponsesBody(body)) {
        yield step.type === 'usage' ? { ...step, costUsd: reportedCost(opts.model, step.inputTokens, step.outputTokens, prices) } : step;
      }
    },
  };
}

