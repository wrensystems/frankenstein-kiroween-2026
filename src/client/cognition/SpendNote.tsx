import { useEffect, useState } from 'react';
import type { InferenceGrant, ProviderInfo } from '../../shared/contracts';
import { listGrants } from './calls';
import './cognition.css';

const usd = (n: number) => `US$${n.toFixed(2)}`;

/** Remaining spend on the person's current approval for this provider: ceiling, less what is spent or held back for calls in flight. */
export function remaining(grant: Pick<InferenceGrant, 'maxCostUsd' | 'spentUsd' | 'reservedUsd'>): number {
  return Math.max(0, grant.maxCostUsd - grant.spentUsd - grant.reservedUsd);
}

/**
 * A small note, only where live inference is on, of what is left to spend. It reads the
 * person's approved ceiling, not a guess. `refreshKey` changes after each turn.
 */
export function SpendNote({ provider, refreshKey }: { provider: ProviderInfo; refreshKey: number }) {
  const [grant, setGrant] = useState<InferenceGrant | null | 'unknown'>('unknown');
  const live = provider.kind === 'live';

  useEffect(() => {
    if (!live) return;
    let on = true;
    listGrants().then(
      ({ grants }) => {
        const now = Date.now();
        const mine = grants.filter((g) => g.providerId === provider.id && g.status === 'active' && new Date(g.expiresAt).getTime() > now);
        if (on) setGrant(mine.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null);
      },
      () => on && setGrant('unknown'),
    );
    return () => {
      on = false;
    };
  }, [live, provider.id, refreshKey]);

  if (!live || grant === 'unknown') return null;
  if (!grant) {
    return <p className="presence__spend">No spending approved. I will not call {provider.label} until you set a ceiling.</p>;
  }
  return (
    <p className="presence__spend">
      <span className="sr-only">Spending: </span>
      {usd(remaining(grant))} left of {usd(grant.maxCostUsd)} approved
    </p>
  );
}
