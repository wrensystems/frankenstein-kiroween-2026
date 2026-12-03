import { randomUUID } from 'node:crypto';
import type { IntentionRecord, JobRecord } from '../../shared/contracts';
import type { HostService, ServiceHost } from '../lifecycle';
import { leaseOf } from '../store-work';
import { intentionCheck } from './checks';
import { researchAssignment } from './research';
import type { JobContext, JobHandler, JobOutcome } from './types';

const HANDLERS: Record<string, JobHandler> = {
  'intention.check': intentionCheck,
  'research.assignment': researchAssignment,
};

/** A `change` intention is looked at again this often (its domain may have new claims). */
const CHANGE_POLL_MS = 5 * 60_000;
const RETRY_MS = 60_000;

export interface TickReport {
  expired: number;
  enqueued: number;
  ran: { jobId: string; kind: string; outcome: Exclude<JobOutcome['status'], 'finished'> }[];
}

/**
 * The due-work tick. Each tick: expire intentions past their window; turn every
 * due intention into one `intention.check` job (a check missed while the server
 * was down is recomputed once, now, not replayed per missed slot); lease due or
 * lease-expired jobs; run each through its handler with the foreground executor;
 * then finish, release or abandon it under the lease's fencing token.
 *
 * Each start() is a new incarnation with its own owner name, so a job leased
 * by a crashed incarnation is fenced and resumed from its checkpoint once its
 * lease expires.
 */
export class WorkService implements HostService {
  readonly name = 'work';
  private host?: ServiceHost;
  private timer?: ReturnType<typeof setInterval>;
  private abort = new AbortController();
  private running?: Promise<TickReport>;
  owner = '';

  constructor(private readonly opts: { tickMs?: number; leaseMs?: number; owner?: string } = {}) {}

  start(host: ServiceHost): void {
    this.host = host;
    this.abort = new AbortController();
    this.owner = this.opts.owner ?? `work:${process.pid}:${randomUUID().slice(0, 8)}`;
    const every = this.opts.tickMs ?? 0;
    if (every > 0) {
      this.timer = setInterval(() => void this.tick().catch((err) => host.log.error({ err }, 'work tick failed')), every);
      this.timer.unref?.();
      // First tick right after boot: recompute what was missed while the server was down.
      setImmediate(() => void this.tick().catch((err) => host.log.error({ err }, 'work tick failed')));
    }
  }

  /** Stop leasing and abort in-flight calls. Held leases simply expire; nothing is written after this. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.abort.abort(new Error('work service stopped'));
    await this.running?.catch(() => undefined);
    this.host = undefined;
  }

  /** One tick. Concurrent calls share the tick in progress. */
  tick(): Promise<TickReport> {
    this.running ??= this.runTick().finally(() => (this.running = undefined));
    return this.running;
  }

  private async runTick(): Promise<TickReport> {
    const host = this.host;
    if (!host) throw new Error('work service is not started');
    const { store } = host;
    const report: TickReport = { expired: store.expireIntentions(), enqueued: 0, ran: [] };
    for (const i of store.dueIntentions()) {
      const { created } = store.work(i.habitatId).enqueue({ kind: 'intention.check', intentionId: i.id, dedupeKey: `intention:${i.id}:${i.nextCheckAt}` });
      if (created) report.enqueued++;
      store.work(i.habitatId).setNextCheck(i.id, nextCheck(i, host.now()));
    }
    const leaseMs = this.opts.leaseMs ?? 5 * 60_000;
    for (const job of store.leaseJobs(this.owner, { leaseMs, limit: 5, kinds: Object.keys(HANDLERS) })) {
      if (this.abort.signal.aborted) break;
      const outcome = await this.runJob(job, host, leaseMs);
      report.ran.push({ jobId: job.id, kind: job.kind, outcome: outcome.status === 'finished' ? outcome.as : outcome.status });
    }
    return report;
  }

  private async runJob(job: JobRecord, host: ServiceHost, leaseMs: number): Promise<JobOutcome> {
    const work = host.store.work(job.habitatId);
    const lease = leaseOf(job);
    const signal = this.abort.signal;
    const ctx: JobContext = {
      store: host.store,
      registry: host.registry,
      execute: (req, h, s) => host.execute(req, h, s ? AbortSignal.any([s, signal]) : signal),
      now: host.now,
      signal,
      lease,
      checkpoint: (value) => !signal.aborted && work.checkpoint(job.id, lease, value),
      heartbeat: () => !signal.aborted && work.heartbeat(job.id, lease, leaseMs),
    };
    let outcome: JobOutcome;
    try {
      outcome = await HANDLERS[job.kind]!(job, ctx);
    } catch (err) {
      outcome = { status: 'released', runAfter: new Date(host.now().getTime() + RETRY_MS).toISOString(), error: (err as Error).message };
    }
    // After a stop, nothing more is written: the lease expires and the next incarnation resumes.
    if (outcome.status === 'finished') {
      host.log.info({ jobId: job.id, kind: job.kind, outcome: outcome.as }, 'work job');
      return outcome;
    }
    if (signal.aborted || outcome.status === 'abandoned') return { status: 'abandoned' };
    if (outcome.status === 'released') work.release(job.id, lease, outcome.runAfter, outcome.error);
    else work.finish(job.id, lease, outcome);
    host.log.info({ jobId: job.id, kind: job.kind, outcome: outcome.status }, 'work job');
    return outcome;
  }
}

function nextCheck(i: IntentionRecord, now: Date): string | null {
  if (i.trigger.kind === 'change') return new Date(now.getTime() + CHANGE_POLL_MS).toISOString();
  return i.trigger.everyMinutes ? new Date(now.getTime() + i.trigger.everyMinutes * 60_000).toISOString() : null;
}

/** FRANKENSTEIN_WORK_TICK_MS sets the tick (default one minute; 0 turns the timer off). */
const service = new WorkService({ tickMs: Number(process.env.FRANKENSTEIN_WORK_TICK_MS ?? 60_000) });
export default service;
