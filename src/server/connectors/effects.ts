import { OrganFailure, type EffectRecord, type EffectState, type OrganContext, type OrganResult } from '../../shared/contracts';

/**
 * Write-once discipline for external effects, on the foundation's effects table
 * (ctx.effects: unique per habitat and effect key, claim then update).
 *
 * - Effect key: one logical action. Capability + the host's turn or job ID + the
 *   approved payload fingerprint (capability, destination and payload, as the executor
 *   computed it for the approval it consumed), so two different writes in one turn stay
 *   distinct and the same approved write retried in that turn is the same action. The
 *   fingerprint is also its own column.
 * - Claim, then mark dispatched, in one synchronous stretch. SQLite is synchronous
 *   and the table has UNIQUE (habitat, key), so a second claim cannot also win.
 * - A claim that finds the key already there never writes again. confirmed replays
 *   by reading the object back; anything unresolved blocks.
 * - The same payload in a later turn is blocked while an earlier attempt is
 *   dispatched, unknown or needs_review, because retrying an unknown outcome can
 *   duplicate the effect.
 * - The row keeps key, status, destination, fingerprint, remote ID and small
 *   non-content receipts. Dream text, task text and readings are never stored.
 *
 * shortcut: nothing yet resolves unknown or needs_review (scoped reconciliation read,
 * or a person adopting or releasing it); such a payload stays blocked until the
 * foundation adds that action.
 */

export interface EffectSpec {
  capability: string;
  /** Exact destination, e.g. todoist:project/<id>. */
  destination: string;
}

export interface EffectIdentity {
  effectKey: string;
  fingerprint: string;
}

type ApprovedHost = { turnId?: string; jobId?: string; approval?: { target: string; payloadFingerprint: string } };

/**
 * The approval the executor consumed binds capability, destination and payload
 * (src/server/fingerprint.ts). The effect uses that same fingerprint, so an effect
 * can only ever describe an action a person approved. A call without a matching
 * approval is refused here as well, whoever calls the adapter.
 */
export function effectIdentity(spec: EffectSpec, host: ApprovedHost): EffectIdentity {
  const approval = host.approval;
  if (!approval) {
    throw new OrganFailure({ state: 'permission_missing', message: `${spec.capability} was called without an approval.`, nextStep: 'Preview and approve the exact action first.' });
  }
  if (approval.target !== spec.destination) {
    throw new OrganFailure({ state: 'permission_missing', message: `${spec.capability} was approved for ${approval.target}, not ${spec.destination}.` });
  }
  const fingerprint = approval.payloadFingerprint;
  const action = host.turnId ?? host.jobId;
  return { fingerprint, effectKey: `${spec.capability}:${action ? `${action}:` : ''}${fingerprint.replace(/^sha256:/, '').slice(0, 24)}` };
}

/** Moves one claimed effect along the allowed transitions. */
export class EffectHandle {
  constructor(
    private readonly ctx: OrganContext,
    readonly effectKey: string,
  ) {}

  /** Throws when the transition is not allowed or another caller moved it first. */
  dispatched(): void {
    this.ctx.effects.update(this.effectKey, { status: 'dispatched' });
  }

  confirmed(remoteId: string, detail?: unknown): void {
    this.ctx.effects.update(this.effectKey, { status: 'confirmed', remoteId, detail });
  }

  /** The outcome is not established. Blocks a retry. */
  unknown(reason: string, remoteId?: string): void {
    this.ctx.effects.update(this.effectKey, { status: 'unknown', remoteId, detail: { reason: reason.slice(0, 300) } });
  }

  /** Written, but what was read back does not match. A person must look. */
  needsReview(reason: string, remoteId?: string): void {
    this.ctx.effects.update(this.effectKey, { status: 'needs_review', remoteId, detail: { reason: reason.slice(0, 300) } });
  }

  /**
   * The service refused before doing anything. The same action may be tried again, with a new
   * approval: the ledger needs proof that the attempt did not apply (a definite rejection).
   */
  released(reason: string): void {
    this.ctx.effects.update(this.effectKey, { status: 'unknown', detail: { reason: reason.slice(0, 300) } });
    this.ctx.effects.retryAfterProof(this.effectKey, { kind: 'upstream_rejected', observedAt: this.ctx.now().toISOString(), detail: { reason: reason.slice(0, 200) } });
  }
}

export interface EffectFlow<C> {
  /** Everything that can fail before anything is claimed: connection, discovery, read-back availability. */
  prepare(): Promise<void>;
  /** The effect is claimed and marked dispatched: send, interpret, read back, settle. */
  proceed(fx: EffectHandle): Promise<OrganResult<C>>;
  /** The key is already confirmed: answer from an independent read of the remote object. */
  replay(remoteId: string | null): Promise<OrganResult<C>>;
  /** An earlier attempt is unresolved: answer without writing. */
  blocked(status: EffectState, record: EffectRecord | undefined): OrganResult<C>;
}

// shortcut: same-process single flight only; other processes rely on the table's unique key
// and see the row as dispatched (blocked). Upgrade with a multi-process deployment.
const inflight = new Map<string, Promise<OrganResult<any>>>();

const UNRESOLVED: EffectState[] = ['dispatched', 'unknown', 'needs_review'];

export function runEffect<C>(ctx: OrganContext, spec: EffectSpec, flow: EffectFlow<C>): Promise<OrganResult<C>> {
  const id = effectIdentity(spec, ctx.host);
  const flight = `${ctx.host.habitatId}|${id.effectKey}`;
  const running = inflight.get(flight);
  if (running) return running;

  const p = (async (): Promise<OrganResult<C>> => {
    await flow.prepare();

    // From here to dispatched() there is no await: the claim and the move cannot interleave with another call.
    const earlier = ctx.effects.list().find((e) => e.capability === spec.capability && e.payloadFingerprint === id.fingerprint && e.effectKey !== id.effectKey && UNRESOLVED.includes(e.status));
    if (earlier) return flow.blocked(earlier.status, earlier);

    const claim = ctx.effects.claim({
      effectKey: id.effectKey,
      capability: spec.capability as never,
      destination: spec.destination,
      payloadFingerprint: id.fingerprint,
      turnId: ctx.host.turnId,
      jobId: ctx.host.jobId,
    });
    if (!claim.claimed) {
      if (claim.conflict) throw new OrganFailure({ state: 'invalid_arguments', message: `This action key was already used for a different ${claim.conflict.mismatched.join(', ')}.` });
      const s = claim.effect.status;
      if (s === 'confirmed') return flow.replay(claim.effect.remoteId);
      // claimed: an earlier attempt was released or never left, so nothing was sent. Take it over below.
      if (s !== 'claimed') return flow.blocked(s, claim.effect);
    }
    const fx = new EffectHandle(ctx, id.effectKey);
    try {
      fx.dispatched();
    } catch {
      return flow.blocked('dispatched', ctx.effects.get(id.effectKey)); // another process took it first
    }
    return flow.proceed(fx);
  })().finally(() => inflight.delete(flight));

  inflight.set(flight, p);
  return p;
}

/** Plain wording for a write that is held back because an earlier attempt is unresolved. */
export function blockedMessage(status: EffectState, where: string): string {
  const how = status === 'dispatched' ? 'was sent and has not settled' : status === 'needs_review' ? 'did not match what was approved' : 'ended with an unknown outcome';
  return `An earlier attempt of this action ${how}. Nothing was sent again. Check the ${where} before trying again.`;
}
