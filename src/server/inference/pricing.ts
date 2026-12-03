/**
 * Pinned per-model token prices (USD per 1M tokens) used to reserve a
 * conservative maximum cost BEFORE a live call. A model not listed here is
 * refused. Update only from the provider's published page, with the date.
 */
export interface ModelPrice {
  inputPerMTok: number;
  outputPerMTok: number;
  source: string;
  checkedOn: string;
}

export const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  'gpt-5.4-mini': { inputPerMTok: 0.75, outputPerMTok: 4.5, source: 'https://developers.openai.com/api/docs/models/gpt-5.4-mini', checkedOn: '2026-12-03' },
  'gpt-5.4-mini-2026-03-17': { inputPerMTok: 0.75, outputPerMTok: 4.5, source: 'https://developers.openai.com/api/docs/models/gpt-5.4-mini', checkedOn: '2026-12-03' },
};

/** Covers the provider's 10% regional-processing uplift; cached-input discounts are ignored (upper bound). */
export const PRICE_UPLIFT = 1.1;

/** Hard cap on estimated input tokens per call; larger requests are refused, not trimmed silently. */
export const MAX_INPUT_TOKENS = 24_000;
/**
 * shortcut: conservative per-image input bound until image token use is
 * measured at live qualification; images are sent with detail "low".
 */
export const IMAGE_INPUT_TOKENS = 1_500;

export type CostBound = { ok: true; maxUsd: number; inputTokens: number; outputTokens: number } | { ok: false; reason: string };

/**
 * Upper bound on input tokens: every token covers at least one UTF-8 byte, so
 * the byte length of the serialized text is never smaller than its token count.
 */
export function boundInputTokens(textJson: string, images: number): number {
  return Buffer.byteLength(textJson, 'utf8') + images * IMAGE_INPUT_TOKENS;
}

/** Conservative maximum cost for one call, or a reason to refuse it. */
export function maxCallCost(model: string, inputTokens: number, maxOutputTokens: number, prices = MODEL_PRICES): CostBound {
  const p = prices[model];
  if (!p) return { ok: false, reason: `No pinned price for model "${model}"; live calls to it are refused.` };
  if (inputTokens > MAX_INPUT_TOKENS) return { ok: false, reason: `Request is up to ${inputTokens} input tokens, above the ${MAX_INPUT_TOKENS} cap.` };
  const usd = ((inputTokens * p.inputPerMTok + maxOutputTokens * p.outputPerMTok) / 1e6) * PRICE_UPLIFT;
  // Round up to the next micro-dollar so the reservation is never below the bound.
  return { ok: true, maxUsd: Math.ceil(usd * 1e6) / 1e6, inputTokens, outputTokens: maxOutputTokens };
}

/** Actual cost from reported usage at the pinned price (with the same uplift). */
export function reportedCost(model: string, inputTokens: number, outputTokens: number, prices = MODEL_PRICES): number | undefined {
  const p = prices[model];
  if (!p) return undefined;
  return Math.ceil((((inputTokens * p.inputPerMTok + outputTokens * p.outputPerMTok) / 1e6) * PRICE_UPLIFT) * 1e6) / 1e6;
}
