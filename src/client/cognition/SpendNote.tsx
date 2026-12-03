import { useEffect, useState } from 'react';
import type { InferenceGrant, ProviderBudget, ProviderInfo } from '../../shared/contracts';
import { fetchInferenceBudget } from '../api';
import { listGrants } from './calls';
import './cognition.css';

const usd = (n: number) => `US$${n.toFixed(2)}`;

/** What is left of a ceiling: less what is spent and less what is held back for calls in flight. */
export function remaining(c: { max: number; spent: number; reserved: number }): number {
  return Math.max(0, c.max - c.spent - c.reserved);
}

type Money = { budget?: ProviderBudget; grant?: InferenceGrant | null };

/**
 * A small note, only where live inference is on, of what is left to spend: the provider
 * account's whole budget (all habitats) and this habitat's approved ceiling. Both come
 * from the server. `refreshKey` changes after each turn.
 */
export function SpendNote({ provider, refreshKey }: { provider: ProviderInfo; refreshKey: number }) {
  const [money, setMoney] = useState<Money>({});
  const live = provider.kind === 'live';

  useEffect(() => {
    let on = true;
    // The fixture build has no grants to read; the ceiling and the amount spent are still the app's own record.
    void Promise.allSettled([fetchInferenceBudget(), live ? listGrants() : Promise.resolve({ grants: [] })]).then(([b, g]) => {
      if (!on) return;
      const now = Date.now();
      const mine =
        g.status === 'fulfilled'
          ? g.value.grants.filter((x) => x.providerId === provider.id && x.status === 'active' && new Date(x.expiresAt).getTime() > now).sort((a, c) => c.createdAt.localeCompare(a.createdAt))[0] ?? null
          : undefined;
      setMoney({ budget: b.status === 'fulfilled' ? b.value : undefined, grant: mine });
    });
    return () => {
      on = false;
    };
  }, [live, provider.id, refreshKey]);

  const { budget, grant } = money;
  if (!live) {
    if (!budget) return null;
    return (
      <p className="presence__spend">
        <span className="sr-only">Spending: </span>
        {usd(budget.spentUsd)} spent of the {usd(budget.maxUsd)} ceiling. This build calls no model.
      </p>
    );
  }
  if (budget?.exhausted) {
    return <p className="presence__spend" role="status">Spending is paused: a charge went over what was held. Nothing more goes to the model until you review it.</p>;
  }
  if (!budget && grant === undefined) return null;
  return (
    <p className="presence__spend">
      <span className="sr-only">Spending: </span>
      {budget ? `${usd(remaining({ max: budget.maxUsd, spent: budget.spentUsd, reserved: budget.reservedUsd }))} left of ${usd(budget.maxUsd)}` : null}
      {budget && grant ? <br /> : null}
      {grant ? `${usd(remaining({ max: grant.maxCostUsd, spent: grant.spentUsd, reserved: grant.reservedUsd }))} left of the ${usd(grant.maxCostUsd)} you approved here` : null}
      {grant === null ? <><br />No spending approved here yet, so I will not call {provider.label}.</> : null}
    </p>
  );
}
