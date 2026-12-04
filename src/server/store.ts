import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { z } from 'zod';
import {
  Artifact,
  HabitatSummary,
  StoredArtifact,
  TurnRecord,
  EFFECT_TRANSITIONS,
  ApprovalRecord,
  EffectClaim,
  EffectRecord,
  EgressReservation,
  InferenceGrant,
  InferenceUsageRecord,
  NonApplicationProof,
  Provenance,
  type Effect,
  type EffectLedger,
  type PublicCache,
  type ExhibitPayload,
  type ExhibitSaveRequest,
  type CacheEntry,
  type Failure,
  type ProviderInfo,
  ProviderBudget,
  type EffectState,
  type IntentionRecord,
  type JobRecord,
} from '../shared/contracts';
import { migrations } from './migrations';
import type { SpendLedger } from './spend-ledger';
import { memoryStore, type MemoryStore } from './store-memory';
import { dueIntentions, expireIntentions, leaseJobs, workStore, type WorkStore } from './store-work';

export type Db = Database.Database;

/** Open (or create) the deployment database, enable foreign keys and WAL, and migrate. */
/**
 * Open (or create) the deployment database, enable foreign keys and WAL, and migrate.
 * `spend` is the machine-wide provider spend ledger; without it no live inference is reserved.
 */
export function openStore(file: string, now: () => Date = () => new Date(), opts: { spend?: SpendLedger } = {}): Store {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return new Store(db, now, opts.spend);
}

export function migrate(db: Db): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  if (current >= migrations.at(-1)!.version) return;
  // Table rebuilds need foreign keys off; they are checked before each commit and turned back on.
  db.pragma('foreign_keys = OFF');
  try {
    for (const m of migrations) {
      if (m.version <= current) continue;
      db.transaction(() => {
        db.exec(m.sql);
        const broken = db.pragma('foreign_key_check') as unknown[];
        if (broken.length) throw new Error(`Migration ${m.version} (${m.name}) left ${broken.length} broken references`);
        db.pragma(`user_version = ${m.version}`);
      })();
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

/** Escape free text into an FTS5 query of quoted terms joined by OR. */
export function ftsQuery(text: string): string | undefined {
  const terms = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (terms.length === 0) return undefined;
  return terms.map((t) => `"${t}"`).join(' OR ');
}

export class Store {
  constructor(
    readonly db: Db,
    private readonly now: () => Date,
    /** Machine-wide account budgets (src/server/spend-ledger.ts). Absent: every live reservation is refused. */
    readonly spend?: SpendLedger,
  ) {}

  private iso(): string {
    return this.now().toISOString();
  }

  close(): void {
    this.db.close();
  }

  // --- habitats & sessions -------------------------------------------------

  upsertHabitat(h: HabitatSummary): void {
    this.db
      .prepare(
        `INSERT INTO habitats (id, name, data_origin, city, zone, description, created_at)
         VALUES (@id, @name, @dataOrigin, @city, @zone, @description, @createdAt)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name, data_origin=excluded.data_origin,
           city=excluded.city, zone=excluded.zone, description=excluded.description`,
      )
      .run({ ...h, createdAt: this.iso() });
  }

  getHabitat(id: string): HabitatSummary | undefined {
    const row = this.db
      .prepare(`SELECT id, name, data_origin AS dataOrigin, city, zone, description FROM habitats WHERE id = ?`)
      .get(id);
    return row ? HabitatSummary.parse(row) : undefined;
  }

  listHabitats(): HabitatSummary[] {
    return this.db
      .prepare(`SELECT id, name, data_origin AS dataOrigin, city, zone, description FROM habitats ORDER BY id`)
      .all()
      .map((r) => HabitatSummary.parse(r));
  }

  createSession(id: string, habitatId: string): void {
    const at = this.iso();
    this.db
      .prepare(`INSERT INTO sessions (id, habitat_id, created_at, last_seen_at) VALUES (?, ?, ?, ?)`)
      .run(id, habitatId, at, at);
  }

  /** Returns the habitat bound to a session, touching last_seen_at. */
  sessionHabitat(sessionId: string): string | undefined {
    const row = this.db.prepare(`SELECT habitat_id FROM sessions WHERE id = ?`).get(sessionId) as
      | { habitat_id: string }
      | undefined;
    if (!row) return undefined;
    this.db.prepare(`UPDATE sessions SET last_seen_at = ? WHERE id = ?`).run(this.iso(), sessionId);
    return row.habitat_id;
  }

  // --- turns -----------------------------------------------------------------

  startTurn(t: { id: string; habitatId: string; sessionId: string | null; text: string; provider: ProviderInfo }): void {
    const at = this.iso();
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO turns (id, habitat_id, session_id, text, provider_json, status, created_at)
           VALUES (?, ?, ?, ?, ?, 'running', ?)`,
        )
        .run(t.id, t.habitatId, t.sessionId, t.text, JSON.stringify(t.provider), at);
      this.db
        .prepare(`INSERT INTO turn_messages (turn_id, habitat_id, role, text, created_at) VALUES (?, ?, 'person', ?, ?)`)
        .run(t.id, t.habitatId, t.text, at);
    })();
  }

  addCreatureText(turnId: string, habitatId: string, text: string): void {
    this.db
      .prepare(`INSERT INTO turn_messages (turn_id, habitat_id, role, text, created_at) VALUES (?, ?, 'creature', ?, ?)`)
      .run(turnId, habitatId, text, this.iso());
  }

  finishTurn(habitatId: string, turnId: string, status: 'completed' | 'failed' | 'cancelled'): void {
    this.db.prepare(`UPDATE turns SET status = ?, completed_at = ? WHERE habitat_id = ? AND id = ?`).run(status, this.iso(), habitatId, turnId);
  }

  startToolCall(c: { id: string; turnId: string; habitatId: string; capability: string; args: unknown }): void {
    this.db
      .prepare(
        `INSERT INTO tool_calls (id, turn_id, habitat_id, capability, args_json, status, started_at)
         VALUES (?, ?, ?, ?, ?, 'running', ?)`,
      )
      .run(c.id, c.turnId, c.habitatId, c.capability, JSON.stringify(c.args ?? null), this.iso());
  }

  /** Persist a finished call and its artifacts in one transaction. */
  finishToolCall(
    c: { id: string; turnId: string; habitatId: string },
    outcome: { provenance: Provenance; artifacts: Artifact[] } | { failure: Failure },
  ): StoredArtifact[] {
    const at = this.iso();
    const stored: StoredArtifact[] = [];
    this.db.transaction(() => {
      if ('failure' in outcome) {
        this.db
          .prepare(`UPDATE tool_calls SET status='failed', failure_json=?, completed_at=? WHERE habitat_id=? AND id=?`)
          .run(JSON.stringify(outcome.failure), at, c.habitatId, c.id);
        return;
      }
      this.db
        .prepare(`UPDATE tool_calls SET status='completed', provenance_json=?, completed_at=? WHERE habitat_id=? AND id=?`)
        .run(JSON.stringify(outcome.provenance), at, c.habitatId, c.id);
      for (const a of outcome.artifacts) {
        stored.push(this.insertArtifact(a, { habitatId: c.habitatId, turnId: c.turnId, toolCallId: c.id, at }));
      }
    })();
    return stored;
  }

  // --- artifacts (generic: kind + JSON payload, habitat-scoped) --------------

  insertArtifact(
    input: Artifact,
    where: { habitatId: string; turnId?: string | null; toolCallId?: string | null; at?: string; seedKey?: string },
  ): StoredArtifact {
    // The store owns artifact identity: the same upstream object can appear in many turns.
    const a = Artifact.parse({ ...input, id: `art_${randomUUID()}` });
    const at = where.at ?? this.iso();
    this.db
      .prepare(
        `INSERT INTO artifacts (id, habitat_id, turn_id, tool_call_id, kind, title, payload_json, provenance_json, created_at, seed_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(a.id, where.habitatId, where.turnId ?? null, where.toolCallId ?? null, a.kind, a.title, JSON.stringify(a.payload), JSON.stringify(a.provenance), at, where.seedKey ?? null);
    return { artifact: a, habitatId: where.habitatId, turnId: where.turnId ?? null, createdAt: at };
  }

  /** The artifact stored under a stable key (seed_key: fixture seeds, or one result per job). */
  artifactByKey(habitatId: string, key: string): StoredArtifact | undefined {
    const r = this.db.prepare(`SELECT id FROM artifacts WHERE habitat_id = ? AND seed_key = ?`).get(habitatId, key) as { id: string } | undefined;
    return r ? this.getArtifact(habitatId, r.id) : undefined;
  }

  hasSeed(habitatId: string, seedKey: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM artifacts WHERE habitat_id = ? AND seed_key = ?`).get(habitatId, seedKey);
  }

  listArtifacts(habitatId: string, opts: { limit?: number; kind?: string } = {}): StoredArtifact[] {
    const rows = this.db
      .prepare(
        `SELECT id, kind, title, payload_json, provenance_json, habitat_id, turn_id, created_at
         FROM artifacts WHERE habitat_id = ? AND (? IS NULL OR kind = ?) ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(habitatId, opts.kind ?? null, opts.kind ?? null, opts.limit ?? 50) as ArtifactRow[];
    return rows.map(rowToStored);
  }

  // --- encounter history (replay without inference) -------------------------

  getTurnRecord(habitatId: string, turnId: string): TurnRecord | undefined {
    const t = this.db
      .prepare(`SELECT id, habitat_id, status, provider_json, created_at, completed_at FROM turns WHERE habitat_id = ? AND id = ?`)
      .get(habitatId, turnId) as TurnRow | undefined;
    return t ? this.toTurnRecord(t) : undefined;
  }

  /** Most recent `limit` turns, returned oldest first. */
  listTurnRecords(habitatId: string, limit = 50): TurnRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, habitat_id, status, provider_json, created_at, completed_at FROM turns
         WHERE habitat_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(habitatId, limit) as TurnRow[];
    return rows.reverse().map((t) => this.toTurnRecord(t));
  }

  private toTurnRecord(t: TurnRow): TurnRecord {
    const messages = this.db
      .prepare(`SELECT role, text, created_at AS at FROM turn_messages WHERE habitat_id = ? AND turn_id = ? ORDER BY id`)
      .all(t.habitat_id, t.id);
    const calls = (
      this.db
        .prepare(
          `SELECT id, capability, args_json, status, provenance_json, failure_json, started_at, completed_at
           FROM tool_calls WHERE habitat_id = ? AND turn_id = ? ORDER BY started_at, rowid`,
        )
        .all(t.habitat_id, t.id) as { id: string; capability: string; args_json: string; status: string; provenance_json: string | null; failure_json: string | null; started_at: string; completed_at: string | null }[]
    ).map((c) => ({
      id: c.id,
      capability: c.capability,
      args: JSON.parse(c.args_json),
      status: c.status,
      provenance: c.provenance_json ? JSON.parse(c.provenance_json) : null,
      failure: c.failure_json ? JSON.parse(c.failure_json) : null,
      startedAt: c.started_at,
      completedAt: c.completed_at,
    }));
    const artifacts = (
      this.db
        .prepare(
          `SELECT id, kind, title, payload_json, provenance_json, habitat_id, turn_id, created_at
           FROM artifacts WHERE habitat_id = ? AND turn_id = ? ORDER BY created_at, rowid`,
        )
        .all(t.habitat_id, t.id) as ArtifactRow[]
    ).map(rowToStored);
    return TurnRecord.parse({
      id: t.id,
      habitatId: t.habitat_id,
      status: t.status,
      provider: JSON.parse(t.provider_json),
      createdAt: t.created_at,
      completedAt: t.completed_at,
      messages,
      toolCalls: calls,
      artifacts,
    });
  }

  // --- exhibits --------------------------------------------------------------

  /** Compose a sourced exhibit from this habitat's stored image artifacts. Returns undefined items it could not use. */
  saveExhibit(habitatId: string, req: ExhibitSaveRequest): { stored: StoredArtifact } | { missing: string[] } {
    const items: z.infer<typeof ExhibitPayload>['items'] = [];
    const missing: string[] = [];
    for (const id of req.artifactIds) {
      const s = this.getArtifact(habitatId, id);
      if (!s || s.artifact.kind !== 'image') {
        missing.push(id);
        continue;
      }
      const a = s.artifact;
      items.push({
        title: a.title,
        image: a.payload.image,
        embed: a.payload.embed,
        credit: a.provenance.rights.credit,
        source: a.provenance.source,
        sourceArtifactId: id,
        note: req.itemNotes?.[id],
      });
    }
    if (missing.length) return { missing };
    const habitat = this.getHabitat(habitatId)!;
    const allPublicDomain = req.artifactIds.every((id) => this.getArtifact(habitatId, id)?.artifact.provenance.rights.status === 'public_domain');
    const stored = this.insertArtifact(
      {
        id: 'exhibit',
        kind: 'exhibit',
        title: req.title,
        payload: { items, note: req.note },
        provenance: {
          source: { name: `Exhibit saved in ${habitat.name}` },
          retrievedAt: this.iso(),
          rights: {
            status: allPublicDomain ? 'public_domain' : 'unknown',
            credit: `Exhibit of ${items.length} work${items.length === 1 ? '' : 's'}; each item keeps its own credit.`,
          },
          sensitivity: 'personal',
          dataOrigin: habitat.dataOrigin,
          execution: 'local',
        },
      },
      { habitatId },
    );
    return { stored };
  }

  // --- effects ledger --------------------------------------------------------

  /** Ledger bound to one habitat. Claims are atomic via UNIQUE(habitat_id, effect_key). */
  effects(habitatId: string): EffectLedger {
    const db = this.db;
    const iso = () => this.iso();
    const get = (key: string) => {
      const r = db.prepare(`SELECT * FROM effects WHERE habitat_id = ? AND effect_key = ?`).get(habitatId, key) as EffectRow | undefined;
      return r ? rowToEffect(r) : undefined;
    };
    return {
      claim(input) {
        const c = EffectClaim.parse(input);
        const at = iso();
        const inserted = db
          .prepare(
            `INSERT INTO effects (id, habitat_id, effect_key, capability, destination, payload_fingerprint, status, turn_id, job_id, claimed_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'claimed', ?, ?, ?, ?) ON CONFLICT(habitat_id, effect_key) DO NOTHING`,
          )
          .run(`eff_${randomUUID()}`, habitatId, c.effectKey, c.capability, c.destination, c.payloadFingerprint, c.turnId ?? null, c.jobId ?? null, at, at).changes;
        const effect = get(c.effectKey)!;
        if (inserted === 1) return { claimed: true, effect };
        // A reused key must describe the same action: capability, destination and payload.
        const mismatched = (['capability', 'destination', 'payloadFingerprint'] as const).filter((f) => effect[f] !== c[f]);
        return mismatched.length ? { claimed: false, effect, conflict: { mismatched } } : { claimed: false, effect };
      },
      retryAfterProof(key, input) {
        const proof = NonApplicationProof.parse(input);
        return db.transaction(() => {
          const current = get(key);
          if (!current) throw new Error(`No effect ${key} in this habitat`);
          if (current.status !== 'unknown' && current.status !== 'needs_review') {
            throw new Error(`Effect ${key}: retry needs status unknown or needs_review, not ${current.status}`);
          }
          const changed = db
            .prepare(
              `UPDATE effects SET status = 'claimed', detail_json = ?, updated_at = ?, dispatched_at = NULL
               WHERE habitat_id = ? AND effect_key = ? AND status = ?`,
            )
            .run(JSON.stringify({ previous: current.detail, retriedFrom: current.status, nonApplication: proof }), iso(), habitatId, key, current.status).changes;
          if (changed !== 1) throw new Error(`Effect ${key} changed concurrently`);
          return get(key)!;
        })();
      },
      update(key, u) {
        return db.transaction(() => {
          const current = get(key);
          if (!current) throw new Error(`No effect ${key} in this habitat`);
          if (!EFFECT_TRANSITIONS[current.status].includes(u.status)) {
            throw new Error(`Effect ${key}: ${current.status} -> ${u.status} is not allowed`);
          }
          const at = iso();
          const changed = db
            .prepare(
              `UPDATE effects SET status = ?, remote_id = COALESCE(?, remote_id), remote_url = COALESCE(?, remote_url),
                 detail_json = COALESCE(?, detail_json), updated_at = ?,
                 dispatched_at = CASE WHEN ? = 'dispatched' THEN ? ELSE dispatched_at END,
                 confirmed_at = CASE WHEN ? = 'confirmed' THEN ? ELSE confirmed_at END
               WHERE habitat_id = ? AND effect_key = ? AND status = ?`,
            )
            .run(u.status, u.remoteId ?? null, u.remoteUrl ?? null, u.detail === undefined ? null : JSON.stringify(u.detail), at, u.status, at, u.status, at, habitatId, key, current.status).changes;
          if (changed !== 1) throw new Error(`Effect ${key} changed concurrently`);
          return get(key)!;
        })();
      },
      get,
      list(status) {
        const rows = db
          .prepare(`SELECT * FROM effects WHERE habitat_id = ? AND (? IS NULL OR status = ?) ORDER BY updated_at DESC`)
          .all(habitatId, status ?? null, status ?? null) as EffectRow[];
        return rows.map(rowToEffect);
      },
    };
  }

  /**
   * Startup sweep: no process owns a `dispatched` effect after a restart, so
   * its outcome is unknown. boot then runs reconcileUnknownEffects
   * (src/server/reconcile.ts), which asks each organ's reconcile() for a scoped read.
   */
  markInterruptedDispatches(): number {
    return this.db
      .prepare(
        `UPDATE effects SET status = 'unknown', updated_at = ?,
           detail_json = json_object('reason', 'process restarted after dispatch', 'previous', json(COALESCE(detail_json, 'null')))
         WHERE status = 'dispatched'`,
      )
      .run(this.iso()).changes;
  }

  /** Effects in one state across every habitat, oldest first (the startup reconciliation runner reads `unknown`). */
  effectsInState(status: EffectState, limit = 100): EffectRecord[] {
    return (this.db.prepare(`SELECT * FROM effects WHERE status = ? ORDER BY updated_at, rowid LIMIT ?`).all(status, limit) as EffectRow[]).map(rowToEffect);
  }

  // --- memory and work (habitat-bound accessors; see store-memory.ts, store-work.ts) ---

  memory(habitatId: string): MemoryStore {
    return memoryStore(this.db, habitatId, () => this.iso());
  }

  work(habitatId: string): WorkStore {
    return workStore(this.db, habitatId, () => this.iso());
  }

  /** Lease due or lease-expired jobs across habitats for `owner` (see leaseJobs). */
  leaseJobs(owner: string, opts: { leaseMs: number; limit?: number; kinds?: string[] }): JobRecord[] {
    return leaseJobs(this.db, this.iso(), owner, opts);
  }

  dueIntentions(limit?: number): IntentionRecord[] {
    return dueIntentions(this.db, this.iso(), limit);
  }

  expireIntentions(): number {
    return expireIntentions(this.db, this.iso());
  }

  // --- approvals ---------------------------------------------------------------

  createApproval(a: { habitatId: string; actorId: string; capability: string; effect: Effect; target: string; payload: unknown; payloadFingerprint: string; ttlMs: number }): ApprovalRecord {
    const id = `apr_${randomUUID()}`;
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO approvals (id, habitat_id, actor_id, capability, target, payload_fingerprint, payload_json, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(id, a.habitatId, a.actorId, a.capability, a.target, a.payloadFingerprint, JSON.stringify({ effect: a.effect, payload: a.payload }), now.toISOString(), new Date(now.getTime() + a.ttlMs).toISOString());
    return this.getApproval(a.habitatId, a.actorId, id)!;
  }

  getApproval(habitatId: string, actorId: string, id: string): ApprovalRecord | undefined {
    const r = this.db.prepare(`SELECT * FROM approvals WHERE habitat_id = ? AND actor_id = ? AND id = ?`).get(habitatId, actorId, id) as ApprovalRow | undefined;
    return r ? rowToApproval(r) : undefined;
  }

  /** The person approves their own pending, unexpired preview. */
  approve(habitatId: string, actorId: string, id: string): ApprovalRecord | undefined {
    const at = this.iso();
    const changed = this.db
      .prepare(
        `UPDATE approvals SET status = 'approved', approved_at = ?
         WHERE habitat_id = ? AND actor_id = ? AND id = ? AND status = 'pending' AND expires_at > ?`,
      )
      .run(at, habitatId, actorId, id, at).changes;
    return changed === 1 ? this.getApproval(habitatId, actorId, id) : undefined;
  }

  /**
   * Atomically consume one approved, unexpired approval that matches habitat,
   * actor, capability, target and payload fingerprint. Called right before dispatch.
   */
  consumeApproval(m: { habitatId: string; actorId: string; capability: string; target: string; payloadFingerprint: string }): ApprovalRecord | undefined {
    const at = this.iso();
    return this.db.transaction(() => {
      const r = this.db
        .prepare(
          `SELECT * FROM approvals WHERE habitat_id = ? AND actor_id = ? AND capability = ? AND target = ?
             AND payload_fingerprint = ? AND status = 'approved' AND expires_at > ? ORDER BY approved_at LIMIT 1`,
        )
        .get(m.habitatId, m.actorId, m.capability, m.target, m.payloadFingerprint, at) as ApprovalRow | undefined;
      if (!r) return undefined;
      const changed = this.db
        .prepare(`UPDATE approvals SET status = 'consumed', consumed_at = ? WHERE habitat_id = ? AND id = ? AND status = 'approved'`)
        .run(at, m.habitatId, r.id).changes;
      return changed === 1 ? this.getApproval(m.habitatId, m.actorId, r.id) : undefined;
    })();
  }

  // --- inference egress grants and spend ---------------------------------------

  createInferenceGrant(g: { habitatId: string; actorId: string; providerId: string; maxCostUsd: number; hours: number }): InferenceGrant {
    const id = `igr_${randomUUID()}`;
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO inference_grants (id, habitat_id, actor_id, provider_id, max_micros, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
      )
      .run(id, g.habitatId, g.actorId, g.providerId, Math.round(g.maxCostUsd * 1e6), now.toISOString(), new Date(now.getTime() + g.hours * 3_600_000).toISOString());
    return this.listInferenceGrants(g.habitatId).find((x) => x.id === id)!;
  }

  listInferenceGrants(habitatId: string): InferenceGrant[] {
    return (this.db.prepare(`SELECT * FROM inference_grants WHERE habitat_id = ? ORDER BY created_at DESC`).all(habitatId) as GrantRow[]).map(rowToGrant);
  }

  /**
   * Reserve `usd` against an active, unexpired grant for this provider AND the
   * account's row in the machine-wide spend ledger. The ledger reserves
   * atomically first; the grant and usage row follow in one immediate
   * transaction, and the ledger is released if they fail. Either both have
   * room or nothing is reserved. No ledger, no account row, or an exhausted
   * account means no egress.
   */
  reserveInference(habitatId: string, providerId: string, account: string, usd: number, turnId: string | null, preferGrantId?: string): EgressReservation | undefined {
    const micros = Math.round(usd * 1e6);
    const at = this.iso();
    const spend = this.spend;
    if (!spend) return undefined;
    // The grant this turn already charged, else the newest one the person made: never an old leftover first.
    const findGrant = () =>
      this.db
        .prepare(
          `SELECT id FROM inference_grants WHERE habitat_id = ? AND provider_id = ? AND status = 'active' AND expires_at > ?
             AND reserved_micros + spent_micros + ? <= max_micros ORDER BY (id = ?) DESC, created_at DESC, rowid DESC LIMIT 1`,
        )
        .get(habitatId, providerId, at, micros, preferGrantId ?? null) as { id: string } | undefined;
    if (!findGrant()) return undefined;
    // The account ledger first: a crash after this leaves it over-reserved, never under.
    if (!spend.reserve(account, micros)) return undefined;
    try {
      const reserved = this.db.transaction(() => {
        const g = findGrant();
        if (!g) return undefined;
        this.db.prepare(`UPDATE inference_grants SET reserved_micros = reserved_micros + ? WHERE habitat_id = ? AND id = ?`).run(micros, habitatId, g.id);
        const usageId = `use_${randomUUID()}`;
        this.db
          .prepare(`INSERT INTO inference_usage (id, habitat_id, grant_id, turn_id, reserved_micros, status, created_at, account) VALUES (?, ?, ?, ?, ?, 'reserved', ?, ?)`)
          .run(usageId, habitatId, g.id, turnId, micros, at, account);
        return EgressReservation.parse({ grantId: g.id, usageId, providerId, reservedUsd: micros / 1e6 });
      }).immediate();
      if (!reserved) spend.release(account, micros);
      return reserved;
    } catch (err) {
      spend.release(account, micros);
      throw err;
    }
  }

  /** The provider account's machine-wide spending row. */
  providerBudget(account: string): ProviderBudget | undefined {
    return this.spend?.get(account);
  }

  /**
   * Settle one call. With a reported cost, release the reservation and record
   * the spend. Without one, the charge is ambiguous and stays reserved (here
   * and in the account ledger). A cost above the reservation is a breach: the
   * usage row keeps the observed cost, the grant is revoked at its ceiling and
   * the account ledger is exhausted, so no further call is reserved.
   */
  settleInference(habitatId: string, usageId: string, usage: { inputTokens?: number; outputTokens?: number; costUsd?: number }): { breach: boolean } {
    const at = this.iso();
    let toLedger: { account: string; reserved: number; cost: number } | undefined;
    this.db.transaction(() => {
      const u = this.db.prepare(`SELECT grant_id, reserved_micros, status, account FROM inference_usage WHERE habitat_id = ? AND id = ?`).get(habitatId, usageId) as
        | { grant_id: string; reserved_micros: number; status: string; account: string | null }
        | undefined;
      if (!u || u.status !== 'reserved') return;
      if (usage.costUsd === undefined) {
        this.db
          .prepare(`UPDATE inference_usage SET status = 'ambiguous', input_tokens = ?, output_tokens = ?, settled_at = ? WHERE habitat_id = ? AND id = ?`)
          .run(usage.inputTokens ?? null, usage.outputTokens ?? null, at, habitatId, usageId);
        return;
      }
      const cost = Math.round(usage.costUsd * 1e6);
      this.db
        .prepare(`UPDATE inference_usage SET status = 'settled', input_tokens = ?, output_tokens = ?, cost_micros = ?, settled_at = ? WHERE habitat_id = ? AND id = ?`)
        .run(usage.inputTokens ?? null, usage.outputTokens ?? null, cost, at, habitatId, usageId);
      // The grant's CHECK caps it at its ceiling; an overrun spends up to the ceiling and revokes the grant.
      this.db
        .prepare(
          `UPDATE inference_grants SET reserved_micros = reserved_micros - ?,
             spent_micros = MIN(spent_micros + ?, max_micros - (reserved_micros - ?)),
             status = CASE WHEN ? > ? THEN 'revoked' ELSE status END
           WHERE habitat_id = ? AND id = ?`,
        )
        .run(u.reserved_micros, cost, u.reserved_micros, cost, u.reserved_micros, habitatId, u.grant_id);
      if (u.account) toLedger = { account: u.account, reserved: u.reserved_micros, cost };
    }).immediate();
    // After the local commit: a crash in between leaves the ledger reserved (the safe direction).
    if (toLedger && this.spend) return this.spend.settle(toLedger.account, toLedger.reserved, toLedger.cost);
    return { breach: false };
  }

  /** Stop a grant from paying for anything more (e.g. a smoke's own grant when the smoke ends). Holds stay. */
  revokeInferenceGrant(habitatId: string, grantId: string): void {
    this.db.prepare(`UPDATE inference_grants SET status = 'revoked' WHERE habitat_id = ? AND id = ?`).run(habitatId, grantId);
  }

  listInferenceUsage(habitatId: string, status?: InferenceUsageRecord['status']): InferenceUsageRecord[] {
    return (
      this.db
        .prepare(`SELECT * FROM inference_usage WHERE habitat_id = ? AND (? IS NULL OR status = ?) ORDER BY created_at DESC, rowid DESC LIMIT 200`)
        .all(habitatId, status ?? null, status ?? null) as UsageRow[]
    ).map(rowToUsage);
  }

  /**
   * A person releases one ambiguous hold after checking the provider's own usage
   * records: the call settles at cost 0 here and in the account ledger, and the
   * row keeps who released it and when. Only an ambiguous row of this habitat
   * qualifies; nothing calls this automatically.
   */
  releaseInferenceUsage(habitatId: string, usageId: string, releasedBy: string): InferenceUsageRecord | undefined {
    const at = this.iso();
    let toLedger: { account: string; reserved: number } | undefined;
    const done = this.db.transaction(() => {
      const u = this.db.prepare(`SELECT * FROM inference_usage WHERE habitat_id = ? AND id = ?`).get(habitatId, usageId) as UsageRow | undefined;
      if (!u || u.status !== 'ambiguous') return false;
      this.db
        .prepare(`UPDATE inference_usage SET status = 'settled', cost_micros = 0, settled_at = ?, released_at = ?, released_by = ? WHERE habitat_id = ? AND id = ?`)
        .run(at, at, releasedBy, habitatId, usageId);
      this.db.prepare(`UPDATE inference_grants SET reserved_micros = MAX(0, reserved_micros - ?) WHERE habitat_id = ? AND id = ?`).run(u.reserved_micros, habitatId, u.grant_id);
      if (u.account) toLedger = { account: u.account, reserved: u.reserved_micros };
      return true;
    }).immediate();
    if (!done) return undefined;
    if (toLedger && this.spend) this.spend.settle(toLedger.account, toLedger.reserved, 0);
    return this.listInferenceUsage(habitatId).find((r) => r.id === usageId);
  }

  // --- habitat switching and reset ------------------------------------------

  setSessionHabitat(sessionId: string, habitatId: string): void {
    this.db.prepare(`UPDATE sessions SET habitat_id = ?, last_seen_at = ? WHERE id = ?`).run(habitatId, this.iso(), sessionId);
  }

  /** Remove every encounter, artifact, claim and piece of work of one habitat. Effects stay. The caller reseeds it. */
  clearHabitat(habitatId: string): { turns: number; artifacts: number } {
    return this.db.transaction(() => {
      for (const table of ['invitations', 'jobs', 'intentions', 'claims', 'quiet_hours']) {
        this.db.prepare(`DELETE FROM ${table} WHERE habitat_id = ?`).run(habitatId);
      }
      const artifacts = this.db.prepare(`DELETE FROM artifacts WHERE habitat_id = ?`).run(habitatId).changes;
      const turns = this.db.prepare(`DELETE FROM turns WHERE habitat_id = ?`).run(habitatId).changes;
      return { turns, artifacts };
    })();
  }

  getArtifact(habitatId: string, id: string): StoredArtifact | undefined {
    const row = this.db
      .prepare(
        `SELECT id, kind, title, payload_json, provenance_json, habitat_id, turn_id, created_at
         FROM artifacts WHERE habitat_id = ? AND id = ?`,
      )
      .get(habitatId, id) as ArtifactRow | undefined;
    return row ? rowToStored(row) : undefined;
  }

  // --- organ cache -----------------------------------------------------------

  /** Public-only cache shared across habitats (see PublicCache). */
  publicCache(organ: string): PublicCache {
    const db = this.db;
    const iso = () => this.iso();
    const toEntry = <V>(r: { cache_key: string; value_json: string; stored_at: string }): CacheEntry<V> => ({
      key: r.cache_key,
      value: JSON.parse(r.value_json) as V,
      storedAt: r.stored_at,
    });
    return {
      get<V>(key: string) {
        const r = db
          .prepare(`SELECT cache_key, value_json, stored_at FROM organ_cache WHERE organ = ? AND cache_key = ?`)
          .get(organ, key) as { cache_key: string; value_json: string; stored_at: string } | undefined;
        return r ? toEntry<V>(r) : undefined;
      },
      put(key, value, searchText, provenance) {
        const p = Provenance.parse(provenance);
        if (p.dataOrigin !== 'public' || p.sensitivity !== 'public' || !DISPLAYABLE_RIGHTS.has(p.rights.status)) {
          throw new Error(
            `publicCache(${organ}) refuses ${p.dataOrigin}/${p.sensitivity}/${p.rights.status} data: only public, displayable results may be shared across habitats.`,
          );
        }
        db.prepare(
          `INSERT INTO organ_cache (organ, cache_key, value_json, search_text, stored_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(organ, cache_key) DO UPDATE SET value_json=excluded.value_json,
             search_text=excluded.search_text, stored_at=excluded.stored_at`,
        ).run(organ, key, JSON.stringify(value), searchText, iso());
      },
      search<V>(text: string, limit = 5) {
        const q = ftsQuery(text);
        if (!q) return [];
        const rows = db
          .prepare(
            `SELECT c.cache_key, c.value_json, c.stored_at FROM organ_cache_fts f
             JOIN organ_cache c ON c.id = f.rowid
             WHERE organ_cache_fts MATCH ? AND c.organ = ? ORDER BY bm25(organ_cache_fts) LIMIT ?`,
          )
          .all(q, organ, limit) as { cache_key: string; value_json: string; stored_at: string }[];
        return rows.map((r) => toEntry<V>(r));
      },
    };
  }
}

/** Rights under which a public result may be shown to any habitat. */
const DISPLAYABLE_RIGHTS = new Set(['public_domain', 'licensed', 'original']);

interface ApprovalRow {
  id: string;
  habitat_id: string;
  actor_id: string;
  capability: string;
  target: string;
  payload_fingerprint: string;
  payload_json: string;
  status: string;
  created_at: string;
  expires_at: string;
  approved_at: string | null;
  consumed_at: string | null;
}

function rowToApproval(r: ApprovalRow): ApprovalRecord {
  const { effect, payload } = JSON.parse(r.payload_json) as { effect: string; payload: unknown };
  return ApprovalRecord.parse({
    id: r.id,
    habitatId: r.habitat_id,
    capability: r.capability,
    effect,
    target: r.target,
    payload,
    payloadFingerprint: r.payload_fingerprint,
    status: r.status,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    approvedAt: r.approved_at,
    consumedAt: r.consumed_at,
  });
}

interface GrantRow {
  id: string;
  habitat_id: string;
  provider_id: string;
  max_micros: number;
  reserved_micros: number;
  spent_micros: number;
  status: string;
  created_at: string;
  expires_at: string;
}

function rowToGrant(r: GrantRow): InferenceGrant {
  return InferenceGrant.parse({
    id: r.id,
    habitatId: r.habitat_id,
    providerId: r.provider_id,
    maxCostUsd: r.max_micros / 1e6,
    reservedUsd: r.reserved_micros / 1e6,
    spentUsd: r.spent_micros / 1e6,
    status: r.status,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
  });
}

interface UsageRow {
  id: string;
  grant_id: string;
  turn_id: string | null;
  reserved_micros: number;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_micros: number | null;
  status: string;
  created_at: string;
  settled_at: string | null;
  account: string | null;
  released_at: string | null;
  released_by: string | null;
}

function rowToUsage(r: UsageRow): InferenceUsageRecord {
  return InferenceUsageRecord.parse({
    id: r.id,
    grantId: r.grant_id,
    turnId: r.turn_id,
    status: r.status,
    reservedUsd: r.reserved_micros / 1e6,
    costUsd: r.cost_micros === null ? null : r.cost_micros / 1e6,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    createdAt: r.created_at,
    settledAt: r.settled_at,
    releasedAt: r.released_at,
    releasedBy: r.released_by,
  });
}

interface EffectRow {
  id: string;
  habitat_id: string;
  effect_key: string;
  capability: string;
  destination: string;
  payload_fingerprint: string;
  status: string;
  turn_id: string | null;
  job_id: string | null;
  remote_id: string | null;
  remote_url: string | null;
  detail_json: string | null;
  claimed_at: string;
  dispatched_at: string | null;
  confirmed_at: string | null;
  updated_at: string;
}

function rowToEffect(r: EffectRow): EffectRecord {
  return EffectRecord.parse({
    id: r.id,
    habitatId: r.habitat_id,
    effectKey: r.effect_key,
    capability: r.capability,
    destination: r.destination,
    payloadFingerprint: r.payload_fingerprint,
    status: r.status,
    turnId: r.turn_id ?? undefined,
    jobId: r.job_id ?? undefined,
    remoteId: r.remote_id,
    remoteUrl: r.remote_url,
    detail: r.detail_json ? JSON.parse(r.detail_json) : null,
    claimedAt: r.claimed_at,
    dispatchedAt: r.dispatched_at,
    confirmedAt: r.confirmed_at,
    updatedAt: r.updated_at,
  });
}

interface TurnRow {
  id: string;
  habitat_id: string;
  status: string;
  provider_json: string;
  created_at: string;
  completed_at: string | null;
}

interface ArtifactRow {
  id: string;
  kind: string;
  title: string;
  payload_json: string;
  provenance_json: string;
  habitat_id: string;
  turn_id: string | null;
  created_at: string;
}

function rowToStored(r: ArtifactRow): StoredArtifact {
  return StoredArtifact.parse({
    artifact: { id: r.id, kind: r.kind, title: r.title, payload: JSON.parse(r.payload_json), provenance: JSON.parse(r.provenance_json) },
    habitatId: r.habitat_id,
    turnId: r.turn_id,
    createdAt: r.created_at,
  });
}
