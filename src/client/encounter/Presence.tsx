import type { ProviderInfo } from '../../shared/contracts';
import { Creature } from '../creature';
import type { Phase } from './state';

/**
 * The creature at the table. It sits beside the exchange, not above or inside
 * it, and its pose follows what is actually happening.
 */
export function Presence({ phase, provider }: { phase: Phase; provider?: ProviderInfo }) {
  return (
    <aside className="presence" aria-label="Frankenstein">
      <Creature state={phase} />
      {provider ? <p className="presence__voice">{provider.kind === 'fixture' ? 'Fixture voice: no model' : provider.label}</p> : null}
    </aside>
  );
}
