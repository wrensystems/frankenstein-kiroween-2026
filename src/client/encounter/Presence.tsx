import type { ProviderInfo } from '../../shared/contracts';
import { SpendNote } from '../cognition/SpendNote';
import { Creature } from '../creature';
import type { Phase } from './state';

/**
 * The creature at the table. It sits beside the exchange, not above or inside
 * it, and its pose follows what is actually happening. `doing` says it in words
 * ("Using Museum search"), so the pose is never the only cue.
 */
export function Presence({ phase, provider, doing, spendKey }: { phase: Phase; provider?: ProviderInfo; doing?: string; spendKey: number }) {
  return (
    <aside className="presence" aria-label="Frankenstein">
      <Creature state={phase} />
      <p className="presence__doing" role="status">
        {doing}
      </p>
      {provider ? <p className="presence__voice">{provider.kind === 'fixture' ? 'Fixture voice: no model' : provider.label}</p> : null}
      {provider ? <SpendNote provider={provider} refreshKey={spendKey} /> : null}
    </aside>
  );
}
