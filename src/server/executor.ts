import {
  Connection,
  Failure,
  OrganFailure,
  OrganResult,
  type HostContext,
  type OrganContext,
  type Outcome,
} from '../shared/contracts';
import type { Registry } from './registry';
import type { Store } from './store';

export interface ExecutorDeps {
  registry: Registry;
  store: Store;
  now?: () => Date;
  fetch?: typeof fetch;
}

/**
 * The one executor for foreground turns and (later) background work.
 * Validates arguments, checks connection readiness, enforces the timeout and
 * the host deadline, then validates the organ's result before anyone sees it.
 */
export async function execute(
  deps: ExecutorDeps,
  request: { capability: string; args: unknown },
  host: HostContext,
  outerSignal?: AbortSignal,
): Promise<Outcome> {
  const organ = deps.registry.get(request.capability);
  if (!organ) {
    return fail({ state: 'unknown_capability', message: `No organ provides ${request.capability}.` });
  }

  const args = organ.args.safeParse(request.args);
  if (!args.success) {
    return fail({ state: 'invalid_arguments', message: args.error.issues.map((i) => `${i.path.join('.') || 'args'}: ${i.message}`).join('; ') });
  }

  const connection = Connection.parse(await organ.connection());
  if (connection.state !== 'ready') {
    const state = connection.state === 'expired' ? 'auth_expired' : connection.state === 'unlinked' ? 'unlinked' : 'unavailable';
    return fail({ state, message: `${organ.title} is ${connection.state}.`, nextStep: connection.nextStep });
  }

  const now = deps.now ?? (() => new Date());
  const untilDeadline = Math.max(0, Date.parse(host.deadline) - now().getTime());
  const timeout = AbortSignal.timeout(Math.min(organ.timeoutMs, untilDeadline));
  const signal = outerSignal ? AbortSignal.any([timeout, outerSignal]) : timeout;

  const ctx: OrganContext = {
    host,
    effects: deps.store.effects(host.habitatId),
    signal,
    now,
    fetch: deps.fetch ?? fetch,
    cache: deps.store.organCache(organ.name),
  };

  let raw: unknown;
  try {
    raw = await raceAbort(organ.run(args.data, ctx), signal);
  } catch (err) {
    if (err instanceof OrganFailure) return fail(err.failure);
    if (signal.aborted) {
      return fail({ state: 'timeout', message: `${organ.title} did not answer within ${organ.timeoutMs} ms.` });
    }
    return fail({ state: 'unavailable', message: `${organ.title} failed: ${(err as Error).message}` });
  }

  const envelope = OrganResult.safeParse(raw);
  if (!envelope.success) {
    return fail({ state: 'invalid_result', message: `${organ.title} returned an invalid result envelope.` });
  }
  const content = organ.result.safeParse(envelope.data.content);
  if (!content.success) {
    return fail({ state: 'invalid_result', message: `${organ.title} returned content outside its result schema.` });
  }
  return { ok: true, result: { ...envelope.data, content: content.data } };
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
