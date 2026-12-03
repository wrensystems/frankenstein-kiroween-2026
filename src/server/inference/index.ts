import type { InferenceProvider } from '../../shared/contracts';
import { fixtureProvider } from './fixture';

/** Select the inference provider. Only the labelled fixture exists at this checkpoint. */
export function selectProvider(id = process.env.FRANKENSTEIN_INFERENCE ?? 'fixture'): InferenceProvider {
  if (id === 'fixture') return fixtureProvider;
  throw new Error(`Unknown inference provider "${id}". Available: fixture.`);
}
