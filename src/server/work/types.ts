import type { HostContext, IntentionRecord, JobRecord, Outcome } from '../../shared/contracts';
import type { Registry } from '../registry';
import type { Store } from '../store';
import type { JobLease } from '../store-work';

/** What a job handler gets for one lease. */
export interface JobContext {
  store: Store;
  registry: Registry;
  /** The foreground executor (ServiceHost.execute). */
  execute(request: { capability: string; args: unknown }, host: HostContext, signal?: AbortSignal): Promise<Outcome>;
  now(): Date;
  /** Aborted when the service stops (shutdown or crash simulation). Write nothing after it fires. */
  signal: AbortSignal;
  lease: JobLease;
  /** Fenced checkpoint; false means the lease was lost and the handler must stop. */
  checkpoint(value: unknown): boolean;
  heartbeat(): boolean;
}

export type JobOutcome =
  | { status: 'succeeded'; result?: unknown }
  | { status: 'failed'; error: string }
  | { status: 'released'; runAfter: string; error?: string }
  /** The service stopped or the lease was lost: leave the job for the next lease. */
  | { status: 'abandoned' }
  /** The handler already finished the job under its lease, in the same transaction as its result. */
  | { status: 'finished'; as: 'succeeded' | 'failed' };

export type JobHandler = (job: JobRecord, ctx: JobContext) => Promise<JobOutcome>;

/** Background calls run as the intention's person, so approvals and audit bind exactly as in the foreground. */
export function jobHost(job: JobRecord, intention: IntentionRecord | undefined, now: Date, maxMs: number, budget: HostContext['budget'] = {}): HostContext {
  return {
    habitatId: job.habitatId,
    actor: { kind: 'job', id: intention?.actorId ?? `job:${job.id}` },
    jobId: job.id,
    deadline: new Date(now.getTime() + maxMs).toISOString(),
    budget,
  };
}

export class LeaseLost extends Error {}
