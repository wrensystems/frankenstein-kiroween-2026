/**
 * Ordered SQLite migrations. Append only: never edit a shipped migration.
 * Owned by the foundation builder. Artifacts are generic (kind + JSON payload),
 * so a new artifact kind needs no new table.
 */
export const migrations: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: 'init',
    sql: `
      CREATE TABLE habitats (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        data_origin TEXT NOT NULL CHECK (data_origin IN ('fictional','owner','public')),
        city TEXT NOT NULL,
        zone TEXT NOT NULL,
        description TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        habitat_id TEXT NOT NULL REFERENCES habitats(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );

      CREATE TABLE turns (
        id TEXT PRIMARY KEY,
        habitat_id TEXT NOT NULL REFERENCES habitats(id) ON DELETE CASCADE,
        session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        text TEXT NOT NULL,
        provider_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('running','completed','failed')),
        created_at TEXT NOT NULL,
        completed_at TEXT
      );
      CREATE INDEX turns_habitat ON turns(habitat_id, created_at);

      CREATE TABLE turn_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
        habitat_id TEXT NOT NULL REFERENCES habitats(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('person','creature')),
        text TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE turn_messages_fts USING fts5(text, content='turn_messages', content_rowid='id');
      CREATE TRIGGER turn_messages_ai AFTER INSERT ON turn_messages BEGIN
        INSERT INTO turn_messages_fts(rowid, text) VALUES (new.id, new.text);
      END;
      CREATE TRIGGER turn_messages_ad AFTER DELETE ON turn_messages BEGIN
        INSERT INTO turn_messages_fts(turn_messages_fts, rowid, text) VALUES ('delete', old.id, old.text);
      END;

      CREATE TABLE tool_calls (
        id TEXT PRIMARY KEY,
        turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
        habitat_id TEXT NOT NULL REFERENCES habitats(id) ON DELETE CASCADE,
        capability TEXT NOT NULL,
        args_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('running','completed','failed')),
        provenance_json TEXT,
        failure_json TEXT,
        started_at TEXT NOT NULL,
        completed_at TEXT
      );

      CREATE TABLE artifacts (
        id TEXT PRIMARY KEY,
        habitat_id TEXT NOT NULL REFERENCES habitats(id) ON DELETE CASCADE,
        turn_id TEXT REFERENCES turns(id) ON DELETE SET NULL,
        tool_call_id TEXT REFERENCES tool_calls(id) ON DELETE SET NULL,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        provenance_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX artifacts_habitat ON artifacts(habitat_id, created_at);

      -- Dated cache of rights-cleared public organ results, shared across habitats.
      CREATE TABLE organ_cache (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        organ TEXT NOT NULL,
        cache_key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        search_text TEXT NOT NULL,
        stored_at TEXT NOT NULL,
        UNIQUE (organ, cache_key)
      );
      CREATE VIRTUAL TABLE organ_cache_fts USING fts5(search_text, content='organ_cache', content_rowid='id');
      CREATE TRIGGER organ_cache_ai AFTER INSERT ON organ_cache BEGIN
        INSERT INTO organ_cache_fts(rowid, search_text) VALUES (new.id, new.search_text);
      END;
      CREATE TRIGGER organ_cache_ad AFTER DELETE ON organ_cache BEGIN
        INSERT INTO organ_cache_fts(organ_cache_fts, rowid, search_text) VALUES ('delete', old.id, old.search_text);
      END;
      CREATE TRIGGER organ_cache_au AFTER UPDATE ON organ_cache BEGIN
        INSERT INTO organ_cache_fts(organ_cache_fts, rowid, search_text) VALUES ('delete', old.id, old.search_text);
        INSERT INTO organ_cache_fts(rowid, search_text) VALUES (new.id, new.search_text);
      END;
    `,
  },
  {
    version: 2,
    name: 'seeded artifacts',
    sql: `
      -- Stable key for artifacts seeded from a habitat fixture (null for everything else).
      ALTER TABLE artifacts ADD COLUMN seed_key TEXT;
      CREATE UNIQUE INDEX artifacts_seed ON artifacts(habitat_id, seed_key) WHERE seed_key IS NOT NULL;
      CREATE INDEX artifacts_kind ON artifacts(habitat_id, kind, created_at);
    `,
  },
  {
    version: 3,
    name: 'effects ledger',
    sql: `
      -- One row per logical external write. Claimed atomically before the remote call;
      -- never deleted by a habitat reset, so a retry cannot write twice.
      CREATE TABLE effects (
        id TEXT PRIMARY KEY,
        habitat_id TEXT NOT NULL REFERENCES habitats(id) ON DELETE CASCADE,
        effect_key TEXT NOT NULL,
        capability TEXT NOT NULL,
        destination TEXT NOT NULL,
        payload_fingerprint TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('claimed','dispatched','confirmed','unknown','needs_review')),
        turn_id TEXT REFERENCES turns(id) ON DELETE SET NULL,
        job_id TEXT,
        remote_id TEXT,
        remote_url TEXT,
        detail_json TEXT,
        claimed_at TEXT NOT NULL,
        dispatched_at TEXT,
        confirmed_at TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE (habitat_id, effect_key)
      );
      CREATE INDEX effects_status ON effects(habitat_id, status, updated_at);
    `,
  },
];
