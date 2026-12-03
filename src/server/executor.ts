import {
  Connection,
  EFFECT_TRANSITIONS,
  Failure,
  OrganFailure,
  OrganResult,
  type Effect,
  type EffectClaim,
  type EffectLedger,
  type EffectRecord,
  type EffectState,
  type EffectUpdate,
  type NonApplicationProof,
  type HostContext,
  type Organ,
  type OrganContext,
  type Outcome,
} from '../shared/contracts';
import { plainIssues } from '../shared/plain';
import { payloadFingerprint } from './fingerprint';
import type { Registry } from './registry';
import type { Store } from './store';

export interface ExecutorDeps {
  registry: Registry;
  store: Store;
  now?: () => Date;
  fetch?: typeof fetch;
}

/**
 * The one executor for foreground turns and background work. A job passes
 * host.jobId and its intention's actorId as host.actor.id, so approvals bind
 * exactly as in the foreground.
 * Validates arguments, checks connection readiness, enforces the timeout and
 * the host deadline, then validates the organ's result before anyone sees it.
 */
export async function execute(
  deps: ExecutorDeps,
  request: { capability: string; args: unknown },
  host: HostContext,
  outerSignal?: AbortSignal,
  /**
   * Store the validated result (artifacts, tool call record). Runs in one
   * transaction with settling the organ's `confirmed` effects, so an effect is
   * never confirmed without its stored result. Omit it when nothing is stored.
   */
  persist?: (result: OrganResult) => void,
): Promise<Outcome> {
  const organ = deps.registry.get(request.capability);
  if (!organ) {
    return fail({ state: 'unknown_capability', message: `No organ provides ${request.capability}.` });
  }

  const args = organ.args.safeParse(request.args);
  if (!args.success) {
    return fail({ state: 'invalid_arguments', message: plainIssues(args.error.issues) });
  }

  const connection = Connection.parse(await organ.connection());
  if (connection.state !== 'ready') {
    const state = connection.state === 'expired' ? 'auth_expired' : connection.state === 'unlinked' ? 'unlinked' : 'unavailable';
    return fail({ state, message: `${organ.title} is ${connection.state}.`, nextStep: connection.nextStep });
  }

  // Writes and delegations need a person's approval of this exact action, consumed right before dispatch.
  // Compute and read keep the direct path. Tool output and user-supplied IDs can never create an approval.
  let callHost = host;
  if (requiresApproval(organ.effect)) {
    const target = resolveTarget(organ, args.data);
    if (!target.ok) return fail({ state: 'permission_missing', message: target.message });
    const fingerprint = payloadFingerprint(organ.name, target.target, args.data);
    const approval = deps.store.consumeApproval({
      habitatId: host.habitatId,
      actorId: host.actor.id,
      capability: organ.name,
      target: target.target,
      payloadFingerprint: fingerprint,
    });
    if (!approval) {
      return fail({
        state: 'permission_missing',
        message: `${organ.title} needs your approval for this exact ${organ.effect} to ${target.target}.`,
        nextStep: 'Preview it (POST /api/approvals) and approve it; a changed payload needs a new approval.',
      });
    }
    callHost = { ...host, approval: { id: approval.id, target: approval.target, payloadFingerprint: approval.payloadFingerprint } };
  }

  const now = deps.now ?? (() => new Date());
  const untilDeadline = Math.max(0, Date.parse(host.deadline) - now().getTime());
  const timeout = AbortSignal.timeout(Math.min(organ.timeoutMs, untilDeadline));
  const signal = outerSignal ? AbortSignal.any([timeout, outerSignal]) : timeout;

  // A write or delegation that stops without a verdict may still have happened upstream.
  const hasEffect = organ.effect === 'write' || organ.effect === 'delegate';
  // The host, not the organ, settles `confirmed`: only once the result is stored (see DeferredLedger).
  const deferred = hasEffect ? new DeferredLedger(deps.store.effects(host.habitatId)) : undefined;
  const ctx = organContext(deps, organ, callHost, signal);
  if (deferred) ctx.effects = deferred;
  const uncertain = (why: string) =>
    fail({
      state: 'uncertain_effect',
      message: `${organ.title} ${why}; the action may or may not have happened.`,
      nextStep: 'Check the effects ledger and reconcile with a read before trying again. Do not send it twice.',
    });
  /** Every non-ok return after run(): a confirmation the organ made is not settled; it becomes unknown. */
  const stop = (o: Outcome, why: string): Outcome => {
    deferred?.abandon(why);
    return o;
  };

  const running = organ.run(args.data, ctx);
  let raw: unknown;
  try {
    raw = await raceAbort(running, signal);
  } catch (err) {
    if (err instanceof OrganFailure) return stop(fail(err.failure), `organ failed: ${err.failure.state}`);
    if (signal.aborted) {
      if (!hasEffect) return fail({ state: 'timeout', message: `${organ.title} did not answer within ${organ.timeoutMs} ms.` });
      // Give the organ a short grace to record its own verdict (e.g. needs_review) and keep it.
      const settled = await settleWithin(running, WRITE_GRACE_MS);
      if (settled.kind === 'failure') return stop(fail(settled.failure), `organ failed: ${settled.failure.state}`);
      if (settled.kind !== 'value') return stop(uncertain(`did not finish within ${organ.timeoutMs} ms`), 'timed out');
      raw = settled.value;
    } else if (hasEffect) {
      return stop(uncertain(`stopped with an unexpected error (${(err as Error).message})`), 'unexpected error');
    } else {
      return fail({ state: 'unavailable', message: `${organ.title} failed: ${(err as Error).message}` });
    }
  }

  const envelope = OrganResult.safeParse(raw);
  if (!envelope.success) {
    return stop(fail({ state: 'invalid_result', message: `${organ.title} returned an invalid result envelope.` }), 'invalid result envelope');
  }
  const content = organ.result.safeParse(envelope.data.content);
  if (!content.success) {
    return stop(fail({ state: 'invalid_result', message: `${organ.title} returned content outside its result schema.` }), 'invalid result content');
  }
  const result = { ...envelope.data, content: content.data };
  // Store the result (artifacts, tool call) and settle confirmations in one transaction. If storing fails,
  // the write stays recoverable: unknown with its remote ID, for reconcile() to adopt and replay.
  try {
    deps.store.db.transaction(() => {
      persist?.(result);
      deferred?.settle();
    })();
  } catch (err) {
    return stop(uncertain(`was done upstream but its result could not be stored here (${(err as Error).message})`), 'result not stored');
  }
  return { ok: true, result };
}

/**
 * The organ's effects ledger during one executor call. A `confirmed` update is
 * held (and shown to the organ through get/list) until the host has stored the
 * result; settle() writes it, abandon() records unknown with the remote ID
 * instead. A confirmation arriving after the host stopped waiting is recorded
 * as unknown too. All other moves pass straight through.
 */
class DeferredLedger implements EffectLedger {
  private readonly pending = new Map<string, EffectUpdate>();
  private closed: string | undefined;

  constructor(private readonly base: EffectLedger) {}

  claim(c: EffectClaim) {
    return this.base.claim(c);
  }

  retryAfterProof(key: string, proof: NonApplicationProof) {
    return this.base.retryAfterProof(key, proof);
  }

  update(key: string, u: EffectUpdate): EffectRecord {
    if (this.pending.has(key)) throw new Error(`Effect ${key}: confirmed -> ${u.status} is not allowed`);
    if (u.status !== 'confirmed') return this.base.update(key, u);
    if (this.closed) return this.base.update(key, toUnknown(u, `confirmed after the host stopped waiting (${this.closed}); not stored`));
    const current = this.base.get(key);
    if (!current) throw new Error(`No effect ${key} in this habitat`);
    if (!EFFECT_TRANSITIONS[current.status].includes('confirmed')) throw new Error(`Effect ${key}: ${current.status} -> confirmed is not allowed`);
    this.pending.set(key, u);
    return this.overlay(current);
  }

  get(key: string) {
    const r = this.base.get(key);
    return r && this.overlay(r);
  }

  list(status?: EffectState) {
    const all = this.base.list().map((r) => this.overlay(r));
    return status ? all.filter((r) => r.status === status) : all;
  }

  settle(): void {
    for (const [key, u] of this.pending) this.base.update(key, u);
    this.pending.clear();
    this.closed = 'settled';
  }

  abandon(why: string): void {
    this.closed = why;
    for (const [key, u] of this.pending) {
      try {
        this.base.update(key, toUnknown(u, `verified upstream but ${why}`));
      } catch {
        // Already moved by someone else; the ledger keeps their verdict.
      }
    }
    this.pending.clear();
  }

  private overlay(r: EffectRecord): EffectRecord {
    const u = this.pending.get(r.effectKey);
    if (!u) return r;
    return { ...r, status: 'confirmed', remoteId: u.remoteId ?? r.remoteId, remoteUrl: u.remoteUrl ?? r.remoteUrl, detail: u.detail ?? r.detail };
  }
}

function toUnknown(u: EffectUpdate, reason: string): EffectUpdate {
  return { status: 'unknown', remoteId: u.remoteId, remoteUrl: u.remoteUrl, detail: { reason, verified: u.detail ?? null } };
}

/** The one way an organ context is built, for foreground calls, background jobs and reconciliation. */
export function organContext(deps: ExecutorDeps, organ: Organ<any, any>, host: HostContext, signal: AbortSignal): OrganContext {
  return {
    host,
    effects: deps.store.effects(host.habitatId),
    signal,
    now: deps.now ?? (() => new Date()),
    fetch: deps.fetch ?? fetch,
    publicCache: deps.store.publicCache(organ.name),
  };
}

export const requiresApproval = (effect: Effect) => effect === 'write' || effect === 'delegate';

/** The exact destination for these validated args, checked against the organ's allowed targets. */
export function resolveTarget(organ: Organ<any, any>, args: unknown): { ok: true; target: string } | { ok: false; message: string } {
  if (!organ.target) return { ok: false, message: `${organ.title} declares no target() for a ${organ.effect}.` };
  let target: string;
  try {
    target = organ.target(args);
  } catch (err) {
    return { ok: false, message: `${organ.title} could not name its target: ${(err as Error).message}` };
  }
  if (!target || !organ.allowedTargets.some((allowed) => targetWithin(target, allowed))) {
    return { ok: false, message: `${organ.title} may not write to ${target || '(no target)'}.` };
  }
  return { ok: true, target };
}

/**
 * True when `target` is `allowed` or lies beneath it at a real boundary.
 * URLs (http/https) must have the identical origin, and the path must equal
 * the allowed path or continue it after a "/". Namespaces ("todoist:project")
 * must match exactly or continue after "/". Never a raw string prefix, so
 * https://api.example.com.evil and tasks:testing do not pass.
 */
export function targetWithin(target: string, allowed: string): boolean {
  const asUrl = (s: string) => {
    if (!/^https?:\/\//i.test(s)) return undefined;
    try {
      return new URL(s);
    } catch {
      return null;
    }
  };
  const t = asUrl(target);
  const a = asUrl(allowed);
  if (t === null || a === null) return false; // malformed URL
  if (t || a) {
    if (!t || !a || t.origin !== a.origin) return false;
    if (t.search || t.hash || t.username || t.password) return false;
    const base = a.pathname.replace(/\/+$/, '');
    return base === '' || t.pathname === base || t.pathname.startsWith(`${base}/`);
  }
  if (!/^[a-z][a-z0-9+.-]*:/i.test(target) || !/^[a-z][a-z0-9+.-]*:/i.test(allowed)) return false;
  const base = allowed.replace(/\/+$/, '');
  if (base.endsWith(':')) return target.startsWith(base) && target.length > base.length; // whole namespace, e.g. "todoist:"
  return target === base || target.startsWith(`${base}/`);
}

/** How long a timed-out write/delegate organ may still take to report its own outcome. */
export const WRITE_GRACE_MS = 2000;

type Settled = { kind: 'value'; value: unknown } | { kind: 'failure'; failure: Failure } | { kind: 'error' } | { kind: 'pending' };

function settleWithin(p: Promise<unknown>, ms: number): Promise<Settled> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ kind: 'pending' }), ms);
    p.then(
      (value) => {
        clearTimeout(timer);
        resolve({ kind: 'value', value });
      },
      (err) => {
        clearTimeout(timer);
        resolve(err instanceof OrganFailure ? { kind: 'failure', failure: err.failure } : { kind: 'error' });
      },
    );
  });
}

function fail(failure: Failure): Outcome {
  return { ok: false, failure: Failure.parse(failure) };
}

function raceAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}
