import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  Artifact,
  HabitatSummary,
  StoredArtifact,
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
    where: { habitatId: string; turnId?: string | null; toolCallId?: string | null; at?: string },
  ): StoredArtifact {
    // The store owns artifact identity: the same upstream object can appear in many turns.
    const a = Artifact.parse({ ...input, id: `art_${randomUUID()}` });
    const at = where.at ?? this.iso();
    this.db
      .prepare(
        `INSERT INTO artifacts (id, habitat_id, turn_id, tool_call_id, kind, title, payload_json, provenance_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(a.id, where.habitatId, where.turnId ?? null, where.toolCallId ?? null, a.kind, a.title, JSON.stringify(a.payload), JSON.stringify(a.provenance), at);
    return { artifact: a, habitatId: where.habitatId, turnId: where.turnId ?? null, createdAt: at };
  }

  listArtifacts(habitatId: string, limit = 50): StoredArtifact[] {
    const rows = this.db
      .prepare(
        `SELECT id, kind, title, payload_json, provenance_json, habitat_id, turn_id, created_at
         FROM artifacts WHERE habitat_id = ? ORDER BY created_at DESC LIMIT ?`,
      )
      .all(habitatId, limit) as ArtifactRow[];
    return rows.map(rowToStored);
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
