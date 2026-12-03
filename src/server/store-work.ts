import { randomUUID } from 'node:crypto';
import {
  IntentionInput,
  IntentionRecord,
  InvitationInput,
  InvitationRecord,
  JobInput,
  JobRecord,
  QuietHours,
  type IntentionStatus,
  type InvitationStatus,
  type JobStatus,
} from '../shared/contracts';
import type { Db } from './store';

/**
 * Intentions, jobs, invitations and quiet hours for one habitat
 * (Store.work(habitatId)). Every job move after leasing is checked against the
 * lease owner, so a worker whose lease expired cannot checkpoint or finish.
 * Policy (what is due, quiet hours, once-per-change) belongs to src/server/work/**.
 */
export interface WorkStore {
  addIntention(actorId: string, input: IntentionInput): IntentionRecord;
  getIntention(id: string): IntentionRecord | undefined;
  listIntentions(status?: IntentionStatus[]): IntentionRecord[];
  setIntentionStatus(id: string, status: IntentionStatus): IntentionRecord;
  /** Record when the intention should next be checked (null: only on change). */
  setNextCheck(id: string, nextCheckAt: string | null): IntentionRecord;

  /** Insert a queued job. With a dedupeKey already used, returns the existing job and created: false. */
  enqueue(input: JobInput): { created: boolean; job: JobRecord };
  getJob(id: string): JobRecord | undefined;
  listJobs(status?: JobStatus[]): JobRecord[];
  /** Extend a lease still held. False when the lease was lost (expired and re-leased, or finished). */
  heartbeat(id: string, lease: JobLease, leaseMs: number): boolean;
  /** Store a checkpoint under a lease still held. */
  checkpoint(id: string, lease: JobLease, checkpoint: unknown): boolean;
  /** succeeded or failed, under a lease still held. */
  finish(id: string, lease: JobLease, outcome: { status: 'succeeded'; result?: unknown } | { status: 'failed'; error: string }): boolean;
  /** Give the job back to the queue (e.g. wait for a grant), under a lease still held. */
  release(id: string, lease: JobLease, runAfter: string, error?: string): boolean;
  /** Cancel a queued or leased job. A leased job's owner loses the lease and must stop. */
  cancel(id: string): boolean;

  /** Offer once per (subject, changeKey). created: false returns the earlier invitation unchanged. */
  offerInvitation(input: InvitationInput): { created: boolean; invitation: InvitationRecord };
  getInvitation(id: string): InvitationRecord | undefined;
  listInvitations(status?: InvitationStatus[]): InvitationRecord[];
  /** pending or snoozed past `until`, oldest first. Quiet hours are the caller's check. */
  dueInvitations(at: string): InvitationRecord[];
  /** Latest invitation on a subject (to keep a dismissed subject quiet). */
  lastInvitationFor(subject: string): InvitationRecord | undefined;
  setInvitationStatus(id: string, status: InvitationStatus, snoozedUntil?: string): InvitationRecord;
  /** End an invitation's moment (e.g. a newer forecast replaced its window). */
  expireInvitation(id: string, at: string): void;

  getQuietHours(): QuietHours | undefined;
  setQuietHours(q: QuietHours | null): void;
}

/**
 * Fencing token for one lease: the owner name and the attempt number that
 * leasing assigned (JobRecord.attempts / leaseOf(job)). A worker that restarts
 * under the same name gets a new attempt, so its stale self cannot move the job.
 */
export interface JobLease {
  owner: string;
  attempt: number;
}

/** The token for a job returned by leaseJobs. */
export function leaseOf(job: JobRecord): JobLease {
  if (job.status !== 'leased' || !job.leaseOwner) throw new Error(`Job ${job.id} is not leased`);
  return { owner: job.leaseOwner, attempt: job.attempts };
}

export function workStore(db: Db, habitatId: string, iso: () => string): WorkStore {
  const getIntention = (id: string) => {
    const r = db.prepare(`SELECT * FROM intentions WHERE habitat_id = ? AND id = ?`).get(habitatId, id) as IntentionRow | undefined;
    return r ? rowToIntention(r) : undefined;
  };
  const getJob = (id: string) => {
    const r = db.prepare(`SELECT * FROM jobs WHERE habitat_id = ? AND id = ?`).get(habitatId, id) as JobRow | undefined;
    return r ? rowToJob(r) : undefined;
  };
  const getInvitation = (id: string) => {
    const r = db.prepare(`SELECT * FROM invitations WHERE habitat_id = ? AND id = ?`).get(habitatId, id) as InvitationRow | undefined;
    return r ? rowToInvitation(r) : undefined;
  };
  const statusIn = (s: string[] | undefined) => [s ? 1 : null, JSON.stringify(s ?? [])] as const;
  /** Only the holder of the current lease (owner and attempt) may move a leased job. */
  const owned = `habitat_id = ? AND id = ? AND status = 'leased' AND lease_owner = ? AND attempts = ? AND lease_expires_at > ?`;

  return {
    addIntention(actorId, input) {
      const i = IntentionInput.parse(input);
      const id = `int_${randomUUID()}`;
      const at = iso();
      db.prepare(
        `INSERT INTO intentions (id, habitat_id, actor_id, outcome, evidence_json, trigger_json, next_check_at, expires_at,
           allowed_capabilities_json, bound_json, interruption, status, created_at, updated_at, watch_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      ).run(id, habitatId, actorId, i.outcome, JSON.stringify(i.evidenceRefs), JSON.stringify(i.trigger), i.nextCheckAt, i.expiresAt,
        JSON.stringify(i.allowedCapabilities), JSON.stringify(i.bound), i.interruption, at, at, i.watch ? JSON.stringify(i.watch) : null);
      return getIntention(id)!;
    },
    getIntention,
    listIntentions(status) {
      return (
        db
          .prepare(`SELECT * FROM intentions WHERE habitat_id = ? AND (? IS NULL OR status IN (SELECT value FROM json_each(?))) ORDER BY created_at, rowid`)
          .all(habitatId, ...statusIn(status)) as IntentionRow[]
      ).map(rowToIntention);
    },
    setIntentionStatus(id, status) {
      const changed = db.prepare(`UPDATE intentions SET status = ?, updated_at = ? WHERE habitat_id = ? AND id = ?`).run(status, iso(), habitatId, id).changes;
      if (changed !== 1) throw new Error(`No intention ${id} in this habitat`);
      return getIntention(id)!;
    },
    setNextCheck(id, nextCheckAt) {
      const changed = db.prepare(`UPDATE intentions SET next_check_at = ?, updated_at = ? WHERE habitat_id = ? AND id = ?`).run(nextCheckAt, iso(), habitatId, id).changes;
      if (changed !== 1) throw new Error(`No intention ${id} in this habitat`);
      return getIntention(id)!;
    },

    enqueue(input) {
      const j = JobInput.parse(input);
      const id = `job_${randomUUID()}`;
      const at = iso();
      const inserted = db
        .prepare(
          `INSERT INTO jobs (id, habitat_id, kind, intention_id, parent_job_id, dedupe_key, status, run_after, max_attempts, checkpoint_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
        )
        .run(id, habitatId, j.kind, j.intentionId, j.parentJobId, j.dedupeKey, j.runAfter ?? at, j.maxAttempts, j.checkpoint === undefined ? null : JSON.stringify(j.checkpoint), at, at).changes;
      if (inserted === 1) return { created: true, job: getJob(id)! };
      const existing = db.prepare(`SELECT * FROM jobs WHERE habitat_id = ? AND dedupe_key = ?`).get(habitatId, j.dedupeKey) as JobRow;
      return { created: false, job: rowToJob(existing) };
    },
    getJob,
    listJobs(status) {
      return (
        db
          .prepare(`SELECT * FROM jobs WHERE habitat_id = ? AND (? IS NULL OR status IN (SELECT value FROM json_each(?))) ORDER BY created_at, rowid`)
          .all(habitatId, ...statusIn(status)) as JobRow[]
      ).map(rowToJob);
    },
    heartbeat(id, lease, leaseMs) {
      const now = iso();
      const until = new Date(Date.parse(now) + leaseMs).toISOString();
      return db.prepare(`UPDATE jobs SET lease_expires_at = ?, updated_at = ? WHERE ${owned}`).run(until, now, habitatId, id, lease.owner, lease.attempt, now).changes === 1;
    },
    checkpoint(id, lease, checkpoint) {
      const now = iso();
      return db.prepare(`UPDATE jobs SET checkpoint_json = ?, updated_at = ? WHERE ${owned}`).run(JSON.stringify(checkpoint ?? null), now, habitatId, id, lease.owner, lease.attempt, now).changes === 1;
    },
    finish(id, lease, outcome) {
      const now = iso();
      const result = outcome.status === 'succeeded' && outcome.result !== undefined ? JSON.stringify(outcome.result) : null;
      const error = outcome.status === 'failed' ? outcome.error.slice(0, 500) : null;
      return (
        db
          .prepare(`UPDATE jobs SET status = ?, result_json = ?, last_error = COALESCE(?, last_error), lease_owner = NULL, lease_expires_at = NULL, updated_at = ? WHERE ${owned}`)
          .run(outcome.status, result, error, now, habitatId, id, lease.owner, lease.attempt, now).changes === 1
      );
    },
    release(id, lease, runAfter, error) {
      const now = iso();
      return (
        db
          .prepare(`UPDATE jobs SET status = 'queued', run_after = ?, last_error = COALESCE(?, last_error), lease_owner = NULL, lease_expires_at = NULL, updated_at = ? WHERE ${owned}`)
          .run(runAfter, error?.slice(0, 500) ?? null, now, habitatId, id, lease.owner, lease.attempt, now).changes === 1
      );
    },
    cancel(id) {
      return (
        db
          .prepare(`UPDATE jobs SET status = 'cancelled', lease_owner = NULL, lease_expires_at = NULL, updated_at = ? WHERE habitat_id = ? AND id = ? AND status IN ('queued','leased')`)
          .run(iso(), habitatId, id).changes === 1
      );
    },

    offerInvitation(input) {
      const v = InvitationInput.parse(input);
      const id = `inv_${randomUUID()}`;
      const at = iso();
      const inserted = db
        .prepare(
          `INSERT INTO invitations (id, habitat_id, intention_id, job_id, subject, change_key, question, reason, evidence_json, status, created_at, updated_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?) ON CONFLICT(habitat_id, subject, change_key) DO NOTHING`,
        )
        .run(id, habitatId, v.intentionId, v.jobId, v.subject, v.changeKey, v.question, v.reason, JSON.stringify(v.evidenceRefs), at, at, v.expiresAt).changes;
      if (inserted === 1) return { created: true, invitation: getInvitation(id)! };
      const r = db.prepare(`SELECT * FROM invitations WHERE habitat_id = ? AND subject = ? AND change_key = ?`).get(habitatId, v.subject, v.changeKey) as InvitationRow;
      return { created: false, invitation: rowToInvitation(r) };
    },
    getInvitation,
    listInvitations(status) {
      return (
        db
          .prepare(`SELECT * FROM invitations WHERE habitat_id = ? AND (? IS NULL OR status IN (SELECT value FROM json_each(?))) ORDER BY created_at, rowid`)
          .all(habitatId, ...statusIn(status)) as InvitationRow[]
      ).map(rowToInvitation);
    },
    dueInvitations(at) {
      return (
        db
          .prepare(
            `SELECT * FROM invitations WHERE habitat_id = ? AND (status IN ('pending', 'shown') OR (status = 'snoozed' AND snoozed_until <= ?))
               AND (expires_at IS NULL OR expires_at > ?)
             ORDER BY created_at, rowid`,
          )
          .all(habitatId, at, at) as InvitationRow[]
      ).map(rowToInvitation);
    },
    lastInvitationFor(subject) {
      const r = db.prepare(`SELECT * FROM invitations WHERE habitat_id = ? AND subject = ? ORDER BY updated_at DESC, rowid DESC LIMIT 1`).get(habitatId, subject) as InvitationRow | undefined;
      return r ? rowToInvitation(r) : undefined;
    },
    setInvitationStatus(id, status, snoozedUntil) {
      if (status === 'snoozed' && !snoozedUntil) throw new Error('A snooze needs an until time');
      const at = iso();
      const changed = db
        .prepare(
          `UPDATE invitations SET status = ?, snoozed_until = ?, updated_at = ?,
             shown_at = CASE WHEN ? = 'shown' AND shown_at IS NULL THEN ? ELSE shown_at END
           WHERE habitat_id = ? AND id = ?`,
        )
        .run(status, status === 'snoozed' ? snoozedUntil : null, at, status, at, habitatId, id).changes;
      if (changed !== 1) throw new Error(`No invitation ${id} in this habitat`);
      return getInvitation(id)!;
    },

    expireInvitation(id, at) {
      db.prepare(`UPDATE invitations SET expires_at = ?, updated_at = ? WHERE habitat_id = ? AND id = ?`).run(at, iso(), habitatId, id);
    },

    getQuietHours() {
      const r = db.prepare(`SELECT start_local AS start, end_local AS "end" FROM quiet_hours WHERE habitat_id = ?`).get(habitatId);
      return r ? QuietHours.parse(r) : undefined;
    },
    setQuietHours(q) {
      if (!q) {
        db.prepare(`DELETE FROM quiet_hours WHERE habitat_id = ?`).run(habitatId);
        return;
      }
      const v = QuietHours.parse(q);
      db.prepare(
        `INSERT INTO quiet_hours (habitat_id, start_local, end_local, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(habitat_id) DO UPDATE SET start_local = excluded.start_local, end_local = excluded.end_local, updated_at = excluded.updated_at`,
      ).run(habitatId, v.start, v.end, iso());
    },
  };
}

/**
 * Lease due jobs across all habitats for one worker, atomically. Eligible:
 * queued with run_after <= now, or leased with an expired lease (its owner died).
 * Each lease increments attempts; a job that would exceed maxAttempts fails instead.
 * An expired lease never authorizes a second write: writes still go through the
 * effects ledger under the same key.
 */
export function leaseJobs(db: Db, now: string, owner: string, opts: { leaseMs: number; limit?: number; kinds?: string[] }): JobRecord[] {
  const until = new Date(Date.parse(now) + opts.leaseMs).toISOString();
  return db.transaction(() => {
    const kinds = opts.kinds ? JSON.stringify(opts.kinds) : null;
    const due = db
      .prepare(
        `SELECT habitat_id, id, attempts, max_attempts FROM jobs
         WHERE ((status = 'queued' AND run_after <= ?) OR (status = 'leased' AND lease_expires_at <= ?))
           AND (? IS NULL OR kind IN (SELECT value FROM json_each(?)))
         ORDER BY run_after, rowid LIMIT ?`,
      )
      .all(now, now, kinds, kinds ?? '[]', opts.limit ?? 5) as { habitat_id: string; id: string; attempts: number; max_attempts: number }[];
    const leased: JobRecord[] = [];
    for (const j of due) {
      if (j.attempts >= j.max_attempts) {
        db.prepare(
          `UPDATE jobs SET status = 'failed', last_error = 'attempts exhausted (lease expired)', lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
           WHERE habitat_id = ? AND id = ?`,
        ).run(now, j.habitat_id, j.id);
        continue;
      }
      db.prepare(
        `UPDATE jobs SET status = 'leased', lease_owner = ?, lease_expires_at = ?, attempts = attempts + 1, updated_at = ? WHERE habitat_id = ? AND id = ?`,
      ).run(owner, until, now, j.habitat_id, j.id);
      leased.push(rowToJob(db.prepare(`SELECT * FROM jobs WHERE habitat_id = ? AND id = ?`).get(j.habitat_id, j.id) as JobRow));
    }
    return leased;
  }).immediate();
}

/** Active intentions due for a check across habitats (next_check_at <= now, not expired). */
export function dueIntentions(db: Db, now: string, limit = 20): IntentionRecord[] {
  return (
    db
      .prepare(`SELECT * FROM intentions WHERE status = 'active' AND next_check_at IS NOT NULL AND next_check_at <= ? AND expires_at > ? ORDER BY next_check_at LIMIT ?`)
      .all(now, now, limit) as IntentionRow[]
  ).map(rowToIntention);
}

/** Active intentions whose expiry has passed become expired. Returns how many. */
export function expireIntentions(db: Db, now: string): number {
  return db.prepare(`UPDATE intentions SET status = 'expired', updated_at = ? WHERE status IN ('active','paused') AND expires_at <= ?`).run(now, now).changes;
}

interface IntentionRow {
  id: string;
  habitat_id: string;
  actor_id: string;
  outcome: string;
  evidence_json: string;
  trigger_json: string;
  next_check_at: string | null;
  expires_at: string;
  allowed_capabilities_json: string;
  bound_json: string;
  interruption: string;
  status: string;
  created_at: string;
  updated_at: string;
  watch_json: string | null;
}

function rowToIntention(r: IntentionRow): IntentionRecord {
  return IntentionRecord.parse({
    id: r.id,
    habitatId: r.habitat_id,
    actorId: r.actor_id,
    outcome: r.outcome,
    evidenceRefs: JSON.parse(r.evidence_json),
    trigger: JSON.parse(r.trigger_json),
    nextCheckAt: r.next_check_at,
    expiresAt: r.expires_at,
    allowedCapabilities: JSON.parse(r.allowed_capabilities_json),
    bound: JSON.parse(r.bound_json),
    interruption: r.interruption,
    watch: r.watch_json ? JSON.parse(r.watch_json) : null,
    status: r.status,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  });
}

interface JobRow {
  id: string;
  habitat_id: string;
  kind: string;
  intention_id: string | null;
  parent_job_id: string | null;
  dedupe_key: string | null;
  status: string;
  run_after: string;
  lease_owner: string | null;
  lease_expires_at: string | null;
  attempts: number;
  max_attempts: number;
  checkpoint_json: string | null;
  result_json: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

function rowToJob(r: JobRow): JobRecord {
  return JobRecord.parse({
    id: r.id,
    habitatId: r.habitat_id,
    kind: r.kind,
    intentionId: r.intention_id,
    parentJobId: r.parent_job_id,
    dedupeKey: r.dedupe_key,
    status: r.status,
    runAfter: r.run_after,
    leaseOwner: r.lease_owner,
    leaseExpiresAt: r.lease_expires_at,
    attempts: r.attempts,
    maxAttempts: r.max_attempts,
    checkpoint: r.checkpoint_json === null ? null : JSON.parse(r.checkpoint_json),
    result: r.result_json === null ? null : JSON.parse(r.result_json),
    lastError: r.last_error,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  });
}

interface InvitationRow {
  id: string;
  habitat_id: string;
  intention_id: string | null;
  job_id: string | null;
  subject: string;
  change_key: string;
  question: string;
  reason: string;
  evidence_json: string;
  status: string;
  snoozed_until: string | null;
  created_at: string;
  shown_at: string | null;
  updated_at: string;
  expires_at: string | null;
}

function rowToInvitation(r: InvitationRow): InvitationRecord {
  return InvitationRecord.parse({
    id: r.id,
    habitatId: r.habitat_id,
    intentionId: r.intention_id,
    jobId: r.job_id,
    subject: r.subject,
    changeKey: r.change_key,
    question: r.question,
    reason: r.reason,
    evidenceRefs: JSON.parse(r.evidence_json),
    status: r.status,
    snoozedUntil: r.snoozed_until,
    createdAt: r.created_at,
    shownAt: r.shown_at,
    updatedAt: r.updated_at,
    expiresAt: r.expires_at,
  });
}
