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
  {
    version: 4,
    name: 'habitat-composite keys, approvals, inference grants',
    // Rebuilds child tables so every parent reference includes habitat_id.
    // migrate() runs this with foreign_keys OFF and checks them afterwards.
    sql: `
      CREATE TABLE turns_v4 (
        id TEXT PRIMARY KEY,
        habitat_id TEXT NOT NULL REFERENCES habitats(id) ON DELETE CASCADE,
        session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        text TEXT NOT NULL,
        provider_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('running','completed','failed')),
        created_at TEXT NOT NULL,
        completed_at TEXT,
        UNIQUE (habitat_id, id)
      );
      INSERT INTO turns_v4 SELECT id, habitat_id, session_id, text, provider_json, status, created_at, completed_at FROM turns;

      CREATE TABLE turn_messages_v4 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        habitat_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('person','creature')),
        text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (habitat_id, turn_id) REFERENCES turns(habitat_id, id) ON DELETE CASCADE
      );
      INSERT INTO turn_messages_v4 (id, habitat_id, turn_id, role, text, created_at)
        SELECT id, habitat_id, turn_id, role, text, created_at FROM turn_messages;

      CREATE TABLE tool_calls_v4 (
        id TEXT PRIMARY KEY,
        habitat_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        capability TEXT NOT NULL,
        args_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('running','completed','failed')),
        provenance_json TEXT,
        failure_json TEXT,
        started_at TEXT NOT NULL,
        completed_at TEXT,
        UNIQUE (habitat_id, id),
        FOREIGN KEY (habitat_id, turn_id) REFERENCES turns(habitat_id, id) ON DELETE CASCADE
      );
      INSERT INTO tool_calls_v4 SELECT id, habitat_id, turn_id, capability, args_json, status, provenance_json, failure_json, started_at, completed_at FROM tool_calls;

      -- Composite references without SET NULL (it would null habitat_id); the store deletes artifacts before turns.
      CREATE TABLE artifacts_v4 (
        id TEXT PRIMARY KEY,
        habitat_id TEXT NOT NULL REFERENCES habitats(id) ON DELETE CASCADE,
        turn_id TEXT,
        tool_call_id TEXT,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        provenance_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        seed_key TEXT,
        FOREIGN KEY (habitat_id, turn_id) REFERENCES turns(habitat_id, id),
        FOREIGN KEY (habitat_id, tool_call_id) REFERENCES tool_calls(habitat_id, id)
      );
      INSERT INTO artifacts_v4 SELECT id, habitat_id, turn_id, tool_call_id, kind, title, payload_json, provenance_json, created_at, seed_key FROM artifacts;

      -- Effects outlive turns (a reset keeps them), so turn_id is a plain record, not a reference.
      CREATE TABLE effects_v4 (
        id TEXT PRIMARY KEY,
        habitat_id TEXT NOT NULL REFERENCES habitats(id) ON DELETE CASCADE,
        effect_key TEXT NOT NULL,
        capability TEXT NOT NULL,
        destination TEXT NOT NULL,
        payload_fingerprint TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('claimed','dispatched','confirmed','unknown','needs_review')),
        turn_id TEXT,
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
      INSERT INTO effects_v4 SELECT id, habitat_id, effect_key, capability, destination, payload_fingerprint, status, turn_id, job_id,
        remote_id, remote_url, detail_json, claimed_at, dispatched_at, confirmed_at, updated_at FROM effects;

      DROP TABLE artifacts;
      DROP TABLE tool_calls;
      DROP TABLE turn_messages;
      DROP TABLE turns;
      DROP TABLE effects;
      ALTER TABLE turns_v4 RENAME TO turns;
      ALTER TABLE turn_messages_v4 RENAME TO turn_messages;
      ALTER TABLE tool_calls_v4 RENAME TO tool_calls;
      ALTER TABLE artifacts_v4 RENAME TO artifacts;
      ALTER TABLE effects_v4 RENAME TO effects;

      CREATE INDEX turns_habitat ON turns(habitat_id, created_at);
      CREATE INDEX turn_messages_turn ON turn_messages(habitat_id, turn_id);
      CREATE INDEX tool_calls_turn ON tool_calls(habitat_id, turn_id);
      CREATE INDEX artifacts_habitat ON artifacts(habitat_id, created_at);
      CREATE INDEX artifacts_turn ON artifacts(habitat_id, turn_id);
      CREATE UNIQUE INDEX artifacts_seed ON artifacts(habitat_id, seed_key) WHERE seed_key IS NOT NULL;
      CREATE INDEX artifacts_kind ON artifacts(habitat_id, kind, created_at);
      CREATE INDEX effects_status ON effects(habitat_id, status, updated_at);
      CREATE TRIGGER turn_messages_ai AFTER INSERT ON turn_messages BEGIN
        INSERT INTO turn_messages_fts(rowid, text) VALUES (new.id, new.text);
      END;
      CREATE TRIGGER turn_messages_ad AFTER DELETE ON turn_messages BEGIN
        INSERT INTO turn_messages_fts(turn_messages_fts, rowid, text) VALUES ('delete', old.id, old.text);
      END;

      -- A person's approval of one exact write or delegation. Created only by the preview route
      -- from server-validated arguments; consumed atomically right before dispatch.
      CREATE TABLE approvals (
        id TEXT PRIMARY KEY,
        habitat_id TEXT NOT NULL REFERENCES habitats(id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL,
        capability TEXT NOT NULL,
        target TEXT NOT NULL,
        payload_fingerprint TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending','approved','consumed','revoked')),
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        approved_at TEXT,
        consumed_at TEXT,
        UNIQUE (habitat_id, id)
      );
      CREATE INDEX approvals_match ON approvals(habitat_id, actor_id, capability, payload_fingerprint, status);

      -- Approved egress to a live inference provider with a spending ceiling (micro-USD).
      CREATE TABLE inference_grants (
        id TEXT PRIMARY KEY,
        habitat_id TEXT NOT NULL REFERENCES habitats(id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        max_micros INTEGER NOT NULL CHECK (max_micros > 0),
        reserved_micros INTEGER NOT NULL DEFAULT 0,
        spent_micros INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL CHECK (status IN ('active','revoked')),
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        UNIQUE (habitat_id, id),
        CHECK (reserved_micros >= 0 AND spent_micros >= 0 AND reserved_micros + spent_micros <= max_micros)
      );
      -- One row per provider call: reserved before, settled from reported usage, or kept ambiguous.
      CREATE TABLE inference_usage (
        id TEXT PRIMARY KEY,
        habitat_id TEXT NOT NULL,
        grant_id TEXT NOT NULL,
        turn_id TEXT,
        reserved_micros INTEGER NOT NULL,
        input_tokens INTEGER,
        output_tokens INTEGER,
        cost_micros INTEGER,
        status TEXT NOT NULL CHECK (status IN ('reserved','settled','ambiguous')),
        created_at TEXT NOT NULL,
        settled_at TEXT,
        FOREIGN KEY (habitat_id, grant_id) REFERENCES inference_grants(habitat_id, id) ON DELETE CASCADE
      );
    `,
  },
  {
    version: 5,
    name: 'cognition and agency: claims, work, invitations, global provider budget, cancelled turns',
    sql: `
      -- Turns may now end cancelled. Children reference turns by name, so a rebuild keeps them.
      CREATE TABLE turns_v5 (
        id TEXT PRIMARY KEY,
        habitat_id TEXT NOT NULL REFERENCES habitats(id) ON DELETE CASCADE,
        session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        text TEXT NOT NULL,
        provider_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('running','completed','failed','cancelled')),
        created_at TEXT NOT NULL,
        completed_at TEXT,
        UNIQUE (habitat_id, id)
      );
      INSERT INTO turns_v5 SELECT id, habitat_id, session_id, text, provider_json, status, created_at, completed_at FROM turns;
      DROP TABLE turns;
      ALTER TABLE turns_v5 RENAME TO turns;
      CREATE INDEX turns_habitat ON turns(habitat_id, created_at);

      -- Memory: one row per claim. Forgetting purges text and quote; the row keeps non-content metadata.
      CREATE TABLE claims (
        id TEXT PRIMARY KEY,
        habitat_id TEXT NOT NULL REFERENCES habitats(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        source_kind TEXT NOT NULL,
        source_id TEXT NOT NULL,
        source_quote TEXT,
        author_kind TEXT NOT NULL CHECK (author_kind IN ('person','creature','service','import')),
        author_id TEXT NOT NULL,
        observation_class TEXT NOT NULL CHECK (observation_class IN
          ('user_report','observation','imported_measurement','computed','external_fact','model_inference','symbolic')),
        domain TEXT NOT NULL,
        effective_from TEXT,
        effective_to TEXT,
        uncertainty TEXT NOT NULL CHECK (uncertainty IN ('low','medium','high')),
        uncertainty_note TEXT,
        data_origin TEXT NOT NULL CHECK (data_origin IN ('fictional','owner','public')),
        sensitivity TEXT NOT NULL CHECK (sensitivity IN ('public','personal','sensitive')),
        consent_future_use INTEGER NOT NULL CHECK (consent_future_use IN (0,1)),
        excluded_from_model INTEGER NOT NULL CHECK (excluded_from_model IN (0,1)),
        status TEXT NOT NULL CHECK (status IN ('active','superseded','withdrawn','forgotten')),
        status_reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (habitat_id, id)
      );
      CREATE INDEX claims_habitat ON claims(habitat_id, status, domain, created_at);
      CREATE INDEX claims_source ON claims(habitat_id, source_kind, source_id);
      CREATE VIRTUAL TABLE claims_fts USING fts5(text, content='claims', content_rowid='rowid');
      CREATE TRIGGER claims_ai AFTER INSERT ON claims BEGIN
        INSERT INTO claims_fts(rowid, text) VALUES (new.rowid, new.text);
      END;
      CREATE TRIGGER claims_ad AFTER DELETE ON claims BEGIN
        INSERT INTO claims_fts(claims_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
      END;
      CREATE TRIGGER claims_au AFTER UPDATE OF text ON claims BEGIN
        INSERT INTO claims_fts(claims_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
        INSERT INTO claims_fts(rowid, text) VALUES (new.rowid, new.text);
      END;

      CREATE TABLE claim_links (
        id TEXT PRIMARY KEY,
        habitat_id TEXT NOT NULL,
        from_claim_id TEXT NOT NULL,
        to_claim_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('supports','supersedes','contradicts','inspired')),
        note TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (habitat_id, from_claim_id, to_claim_id, kind),
        CHECK (from_claim_id <> to_claim_id),
        FOREIGN KEY (habitat_id, from_claim_id) REFERENCES claims(habitat_id, id) ON DELETE CASCADE,
        FOREIGN KEY (habitat_id, to_claim_id) REFERENCES claims(habitat_id, id) ON DELETE CASCADE
      );
      CREATE INDEX claim_links_to ON claim_links(habitat_id, to_claim_id);

      -- Work: standing intentions, leased jobs with checkpoints, invitations and quiet hours.
      CREATE TABLE intentions (
        id TEXT PRIMARY KEY,
        habitat_id TEXT NOT NULL REFERENCES habitats(id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL,
        outcome TEXT NOT NULL,
        evidence_json TEXT NOT NULL,
        trigger_json TEXT NOT NULL,
        next_check_at TEXT,
        expires_at TEXT NOT NULL,
        allowed_capabilities_json TEXT NOT NULL,
        bound_json TEXT NOT NULL,
        interruption TEXT NOT NULL CHECK (interruption IN ('invite','respect_quiet_hours','only_when_asked')),
        status TEXT NOT NULL CHECK (status IN ('active','paused','fulfilled','expired','cancelled')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (habitat_id, id)
      );
      CREATE INDEX intentions_due ON intentions(status, next_check_at);

      CREATE TABLE jobs (
        id TEXT PRIMARY KEY,
        habitat_id TEXT NOT NULL REFERENCES habitats(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        intention_id TEXT,
        parent_job_id TEXT,
        dedupe_key TEXT,
        status TEXT NOT NULL CHECK (status IN ('queued','leased','succeeded','failed','cancelled')),
        run_after TEXT NOT NULL,
        lease_owner TEXT,
        lease_expires_at TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL CHECK (max_attempts > 0),
        checkpoint_json TEXT,
        result_json TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (habitat_id, id),
        CHECK ((status = 'leased') = (lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)),
        FOREIGN KEY (habitat_id, intention_id) REFERENCES intentions(habitat_id, id),
        FOREIGN KEY (habitat_id, parent_job_id) REFERENCES jobs(habitat_id, id)
      );
      CREATE UNIQUE INDEX jobs_dedupe ON jobs(habitat_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
      CREATE INDEX jobs_due ON jobs(status, run_after);
      CREATE INDEX jobs_lease ON jobs(status, lease_expires_at);

      CREATE TABLE invitations (
        id TEXT PRIMARY KEY,
        habitat_id TEXT NOT NULL REFERENCES habitats(id) ON DELETE CASCADE,
        intention_id TEXT,
        job_id TEXT,
        subject TEXT NOT NULL,
        change_key TEXT NOT NULL,
        question TEXT NOT NULL,
        reason TEXT NOT NULL,
        evidence_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending','shown','dismissed','snoozed','accepted')),
        snoozed_until TEXT,
        created_at TEXT NOT NULL,
        shown_at TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE (habitat_id, id),
        UNIQUE (habitat_id, subject, change_key),
        FOREIGN KEY (habitat_id, intention_id) REFERENCES intentions(habitat_id, id),
        FOREIGN KEY (habitat_id, job_id) REFERENCES jobs(habitat_id, id)
      );
      CREATE INDEX invitations_status ON invitations(habitat_id, status, created_at);

      CREATE TABLE quiet_hours (
        habitat_id TEXT PRIMARY KEY REFERENCES habitats(id) ON DELETE CASCADE,
        start_local TEXT NOT NULL,
        end_local TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- The account budget itself lives in the machine-wide spend ledger (src/server/spend-ledger.ts).
      ALTER TABLE inference_usage ADD COLUMN account TEXT;
    `,
  },
  {
    version: 6,
    name: 'intention watch, invitation expiry',
    sql: `
      ALTER TABLE intentions ADD COLUMN watch_json TEXT;
      ALTER TABLE invitations ADD COLUMN expires_at TEXT;
    `,
  },
  {
    version: 7,
    name: 'person-released inference holds',
    sql: `
      -- Who released an ambiguous hold at cost 0, and when (POST /api/inference/usage/:usageId/release).
      ALTER TABLE inference_usage ADD COLUMN released_at TEXT;
      ALTER TABLE inference_usage ADD COLUMN released_by TEXT;
    `,
  },
];
