import type { InferenceProvider } from '../../shared/contracts';
import { fixtureProvider } from './fixture';
import { openAIResponsesProvider } from './openai-responses';

const INSTRUCTIONS =
  'You are Frankenstein, an observant, slightly mischievous correspondent. Name one specific detail, ask one worthwhile question, and leave room to disagree. Use tools for facts; never invent identifications or sources.';

/**
 * Select the inference provider. The labelled fixture is the default. A live
 * provider needs FRANKENSTEIN_INFERENCE, its key, a pinned model ID and
 * FRANKENSTEIN_ALLOW_EGRESS=1 (habitat text leaves the machine).
 */
export function selectProvider(id = process.env.FRANKENSTEIN_INFERENCE ?? 'fixture'): InferenceProvider {
  if (id === 'fixture') return fixtureProvider;
  if (id === 'openai') {
    const apiKey = process.env.OPENAI_API_KEY;
    const model = process.env.FRANKENSTEIN_OPENAI_MODEL;
    if (!apiKey || !model) throw new Error('openai inference needs OPENAI_API_KEY and FRANKENSTEIN_OPENAI_MODEL.');
    if (process.env.FRANKENSTEIN_ALLOW_EGRESS !== '1') throw new Error('openai inference sends habitat text off this machine: set FRANKENSTEIN_ALLOW_EGRESS=1 to approve.');
    return openAIResponsesProvider({ apiKey, model, instructions: INSTRUCTIONS });
  }
  throw new Error(`Unknown inference provider "${id}". Available: fixture, openai.`);
}
