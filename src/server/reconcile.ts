import { OrganFailure, ReconcileVerdict, type EffectRecord } from '../shared/contracts';
import { organContext, type ExecutorDeps } from './executor';

export interface ReconcileReport {
  checked: number;
  confirmed: number;
  absent: number;
  needsReview: number;
  stillUnknown: number;
  /** Unknown effects whose organ has no reconcile(): left for a person. */
  unsupported: number;
}

const RECONCILE_TIMEOUT_MS = 10_000;

/**
 * Startup reconciliation: for every `unknown` effect, ask its organ for an
 * independent scoped read. Never writes. confirmed adopts the remote object;
 * absent records the proof and returns the key to `claimed` (nothing is re-sent
 * here: the next approved attempt under the same key may send it); needs_review
 * waits for a person; still_unknown or a failed read leaves it unknown.
 * The work service may call it again on its tick.
 */
export async function reconcileUnknownEffects(deps: ExecutorDeps, opts: { limit?: number } = {}): Promise<ReconcileReport> {
  const report: ReconcileReport = { checked: 0, confirmed: 0, absent: 0, needsReview: 0, stillUnknown: 0, unsupported: 0 };
  const now = deps.now ?? (() => new Date());
  for (const effect of deps.store.effectsInState('unknown', opts.limit)) {
    report.checked++;
    const organ = deps.registry.get(effect.capability);
    if (!organ?.reconcile) {
      report.unsupported++;
      continue;
    }
    const signal = AbortSignal.timeout(Math.min(organ.timeoutMs, RECONCILE_TIMEOUT_MS));
    const host = {
      habitatId: effect.habitatId,
      actor: { kind: 'job' as const, id: 'reconcile' },
      jobId: effect.jobId,
      turnId: effect.turnId,
      deadline: new Date(now().getTime() + RECONCILE_TIMEOUT_MS).toISOString(),
      budget: {},
    };
    let verdict: ReconcileVerdict;
    try {
      verdict = ReconcileVerdict.parse(await organ.reconcile(effect, organContext(deps, organ, host, signal)));
    } catch (err) {
      verdict = { status: 'still_unknown', detail: { error: err instanceof OrganFailure ? err.failure.state : 'read failed' } };
    }
    apply(deps, effect, verdict, report);
  }
  return report;
}

function apply(deps: ExecutorDeps, effect: EffectRecord, v: ReconcileVerdict, report: ReconcileReport): void {
  const ledger = deps.store.effects(effect.habitatId);
  switch (v.status) {
    case 'confirmed':
      ledger.update(effect.effectKey, { status: 'confirmed', remoteId: v.remoteId, remoteUrl: v.remoteUrl, detail: { reconciled: v.detail } });
      report.confirmed++;
      return;
    case 'absent':
      ledger.retryAfterProof(effect.effectKey, v.proof);
      report.absent++;
      return;
    case 'needs_review':
      ledger.update(effect.effectKey, { status: 'needs_review', detail: { reconciled: v.detail } });
      report.needsReview++;
      return;
    case 'still_unknown':
      report.stillUnknown++;
  }
}
