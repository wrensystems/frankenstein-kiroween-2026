/**
 * Pinned per-model token prices (USD per 1M tokens, Standard tier, short
 * context) used to reserve a conservative maximum cost BEFORE a live call. A
 * model not listed here is refused. Update only from the provider's published
 * page, with the date.
 */
export interface ModelPrice {
  inputPerMTok: number;
  outputPerMTok: number;
  /** Cached input reads, when the provider reports them. */
  cachedInputPerMTok?: number;
  /** Prompt-cache writes (30 minute retention); input tokens may be billed at this rate. */
  cacheWritePerMTok?: number;
  /** Billable image tokens per 32 x 32 pixel patch. */
  imageTokensPerPatch: number;
  source: string;
  checkedOn: string;
}

export const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  // Default model. Text and image input, function calling, streaming, reasoning tokens; Responses API supported.
  // Model page: https://developers.openai.com/api/docs/models/gpt-6.2-sol (checked 2026-12-03).
  // The vision guide lists no image multiplier for gpt-6.2-sol, so 2 tokens per patch is a deliberate overestimate (listed models use 1.2).
  'gpt-6.2-sol': {
    inputPerMTok: 2,
    outputPerMTok: 10,
    cachedInputPerMTok: 0.1,
    cacheWritePerMTok: 2.5,
    imageTokensPerPatch: 2,
    source: 'https://developers.openai.com/api/docs/pricing',
    checkedOn: '2026-12-03',
  },
  'gpt-5.4-mini': {
    inputPerMTok: 0.75,
    outputPerMTok: 4.5,
    cachedInputPerMTok: 0.075,
    imageTokensPerPatch: 1.2,
    source: 'https://developers.openai.com/api/docs/pricing',
    checkedOn: '2026-12-03',
  },
};

export const DEFAULT_MODEL = 'gpt-6.2-sol';

/**
 * Reservation padding only: the 10% regional-processing / FedRAMP uplift, so the
 * bound holds on any endpoint. Settlement uses Standard prices at 1.0, because the
 * SDK transport calls the normal endpoint. shortcut: no regional endpoint is
 * configurable; settle at 1.1 there if one is ever added.
 */
export const PRICE_UPLIFT = 1.1;

/** Hard cap on estimated input tokens per call; larger requests are refused, not trimmed silently. */
export const MAX_INPUT_TOKENS = 48_000;

/** The provider rejects images above this many patches (vision guide, checked 2026-12-03). */
export const MAX_IMAGE_PATCHES = 30_000;

export type CostBound = { ok: true; maxUsd: number; inputTokens: number; outputTokens: number } | { ok: false; reason: string };

/**
 * Upper bound on the image tokens of one picture: 32 px patches over its stored
 * size times the pinned per-patch rate. Resizing never enlarges, so the stored
 * size bounds every detail level. Undefined when the size is unknown or too large.
 */
export function boundImageTokens(model: string, width: number | undefined, height: number | undefined, prices = MODEL_PRICES): number | undefined {
  const p = prices[model];
  if (!p || !width || !height) return undefined;
  const patches = Math.ceil(width / 32) * Math.ceil(height / 32);
  if (patches > MAX_IMAGE_PATCHES) return undefined;
  return Math.ceil(patches * p.imageTokensPerPatch);
}

/**
 * Upper bound on text input tokens: every token covers at least one UTF-8 byte,
 * so the byte length of the serialized text is never smaller than its token count.
 */
export function boundInputTokens(textJson: string, imageTokens = 0): number {
  return Buffer.byteLength(textJson, 'utf8') + imageTokens;
}

/** Conservative maximum cost for one call, or a reason to refuse it. Reasoning tokens count as output. */
export function maxCallCost(model: string, inputTokens: number, maxOutputTokens: number, prices = MODEL_PRICES): CostBound {
  const p = prices[model];
  if (!p) return { ok: false, reason: `No pinned price for model "${model}"; live calls to it are refused.` };
  if (inputTokens > MAX_INPUT_TOKENS) return { ok: false, reason: `Request is up to ${inputTokens} input tokens, above the ${MAX_INPUT_TOKENS} cap.` };
  const inputRate = Math.max(p.inputPerMTok, p.cacheWritePerMTok ?? 0);
  const usd = ((inputTokens * inputRate + maxOutputTokens * p.outputPerMTok) / 1e6) * PRICE_UPLIFT;
  return { ok: true, maxUsd: ceilMicros(usd), inputTokens, outputTokens: maxOutputTokens };
}

export interface ReportedUsage {
  inputTokens: number;
  /** Includes reasoning tokens (the provider bills them as output). */
  outputTokens: number;
  cachedTokens?: number;
  cacheWriteTokens?: number;
}

/** Actual cost from reported usage at the pinned Standard price (no padding). */
export function reportedCost(model: string, usage: ReportedUsage, prices = MODEL_PRICES): number | undefined {
  const p = prices[model];
  if (!p) return undefined;
  const cached = Math.min(usage.cachedTokens ?? 0, usage.inputTokens);
  const writes = Math.min(usage.cacheWriteTokens ?? 0, usage.inputTokens - cached);
  const plain = usage.inputTokens - cached - writes;
  const input = plain * p.inputPerMTok + cached * (p.cachedInputPerMTok ?? p.inputPerMTok) + writes * (p.cacheWritePerMTok ?? p.inputPerMTok);
  return ceilMicros((input + usage.outputTokens * p.outputPerMTok) / 1e6);
}

/** Round up to the next micro-dollar, ignoring float noise far below it (0.00077000000000000001 stays 0.00077). */
function ceilMicros(usd: number): number {
  return Math.ceil(usd * 1e6 - 1e-6) / 1e6;
}
