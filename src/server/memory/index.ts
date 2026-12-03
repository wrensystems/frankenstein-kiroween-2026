import { ClaimInput, type ClaimRecord, type ClaimSource } from '../../shared/contracts';
import type { Store } from '../store';
import { createRecall } from './recall';

/** Recall is the default export: `(store) => Recall` (see src/server/lifecycle.ts loadRecall). */
export default createRecall;
export { createRecall, knownAs, queryTerms } from './recall';
export { seed } from './seed';

/**
 * Refuse a claim whose author could not have said it: only a person (or an import of the person's own
 * records) writes a user_report. A model's guess or a tool's result is never stored as the person's word.
 */
export function assertClaimHonest(input: ClaimInput): void {
  const c = ClaimInput.parse(input);
  if (c.observationClass === 'user_report' && c.author.kind !== 'person' && c.author.kind !== 'import') {
    throw new Error(`A ${c.author.kind} cannot write a user_report; store it as model_inference or the class that matches how it is known.`);
  }
}

/**
 * The mind proposes something it noticed. Always model_inference, authored by the creature, and not
 * usable in later turns until the person agrees (the remember action sets consentFutureUse).
 * Called by server code, not exposed as an organ: an organ has no store handle (OrganContext).
 */
export function proposeClaim(
  store: Store,
  habitatId: string,
  p: { text: string; domain: string; source: ClaimSource; uncertaintyNote?: string },
): ClaimRecord {
  const input: ClaimInput = {
    text: p.text,
    source: p.source,
    author: { kind: 'creature', id: 'frankenstein' },
    observationClass: 'model_inference',
    domain: p.domain,
    uncertainty: 'medium',
    uncertaintyNote: p.uncertaintyNote,
    dataOrigin: store.getHabitat(habitatId)?.dataOrigin ?? 'owner',
    consentFutureUse: false,
  };
  assertClaimHonest(input);
  return store.memory(habitatId).add(input);
}
