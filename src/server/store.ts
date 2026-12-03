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
  EffectClaim,
  EffectRecord,
  type EffectLedger,
  type ExhibitPayload,
  type ExhibitSaveRequest,
  type CacheEntry,
  type Failure,
  type OrganCache,
  type Provenance,
  type ProviderInfo,
} from '../shared/contracts';
import { migrations } from './migrations';

export type Db = Database.Database;

/** Open (or create) the deployment database, enable foreign keys and WAL, and migrate. */
export function openStore(file: string, now: () => Date = () => new Date()): Store {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return new Store(db, now);
}

export function migrate(db: Db): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (const m of migrations) {
    if (m.version <= current) continue;
    db.transaction(() => {
      db.exec(m.sql);
      db.pragma(`user_version = ${m.version}`);
    })();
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

  finishTurn(turnId: string, status: 'completed' | 'failed'): void {
    this.db.prepare(`UPDATE turns SET status = ?, completed_at = ? WHERE id = ?`).run(status, this.iso(), turnId);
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
          .prepare(`UPDATE tool_calls SET status='failed', failure_json=?, completed_at=? WHERE id=?`)
          .run(JSON.stringify(outcome.failure), at, c.id);
        return;
      }
      this.db
        .prepare(`UPDATE tool_calls SET status='completed', provenance_json=?, completed_at=? WHERE id=?`)
        .run(JSON.stringify(outcome.provenance), at, c.id);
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
      .prepare(`SELECT role, text, created_at AS at FROM turn_messages WHERE turn_id = ? ORDER BY id`)
      .all(t.id);
    const calls = (
      this.db
        .prepare(
          `SELECT id, capability, args_json, status, provenance_json, failure_json, started_at, completed_at
           FROM tool_calls WHERE turn_id = ? ORDER BY started_at, rowid`,
        )
        .all(t.id) as { id: string; capability: string; args_json: string; status: string; provenance_json: string | null; failure_json: string | null; started_at: string; completed_at: string | null }[]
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
           FROM artifacts WHERE turn_id = ? ORDER BY created_at, rowid`,
        )
        .all(t.id) as ArtifactRow[]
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
        return effect.payloadFingerprint === c.payloadFingerprint
          ? { claimed: false, effect }
          : { claimed: false, effect, conflict: 'payload_fingerprint_mismatch' };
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

  // --- habitat switching and reset ------------------------------------------

  setSessionHabitat(sessionId: string, habitatId: string): void {
    this.db.prepare(`UPDATE sessions SET habitat_id = ?, last_seen_at = ? WHERE id = ?`).run(habitatId, this.iso(), sessionId);
  }

  /** Remove every encounter and artifact of one habitat. The caller reseeds it. */
  clearHabitat(habitatId: string): { turns: number; artifacts: number } {
    return this.db.transaction(() => {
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

  organCache(organ: string): OrganCache {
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
      put(key, value, searchText) {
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
