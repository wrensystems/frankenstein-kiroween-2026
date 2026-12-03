import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { ProviderBudget } from '../shared/contracts';

/** Account ceilings seeded into a new ledger (micro-USD). */
export const ACCOUNT_CEILINGS: Record<string, number> = { openai: 10_000_000 };

/**
 * One spending ledger per provider account, in its own SQLite file shared by
 * every habitat database on this machine (all checkouts, worktrees and
 * qualification databases), so the US$10 cap is not per database file. The
 * provider-side project limit stays the final hard stop.
 *
 * Reserve before anything leaves; the habitat store records its grant and
 * usage after. A crash in between leaves the ledger over-reserved, never under.
 * A charge above its reservation exhausts the account: nothing more is reserved
 * until a person reviews it.
 *
 * shortcut: one CREATE IF NOT EXISTS schema, no migrations; add versioning when the ledger changes shape.
 */
export class SpendLedger {
  constructor(
    readonly db: Database.Database,
    private readonly now: () => Date,
  ) {}

  private iso() {
    return this.now().toISOString();
  }

  /** Atomically reserve against the account, or refuse (no row, exhausted, or over the ceiling). */
  reserve(account: string, micros: number): boolean {
    return (
      this.db
        .prepare(
          `UPDATE provider_budgets SET reserved_micros = reserved_micros + ?, updated_at = ?
           WHERE account = ? AND exhausted = 0 AND reserved_micros + spent_micros + ? <= max_micros`,
        )
        .run(micros, this.iso(), account, micros).changes === 1
    );
  }

  /** Give back a reservation that never left the machine. */
  release(account: string, micros: number): void {
    this.db.prepare(`UPDATE provider_budgets SET reserved_micros = MAX(0, reserved_micros - ?), updated_at = ? WHERE account = ?`).run(micros, this.iso(), account);
  }

  /**
   * Settle a reported charge. Above its reservation is a breach: record the
   * observed cost in full and exhaust the account in the same statement.
   */
  settle(account: string, reservedMicros: number, costMicros: number): { breach: boolean } {
    const breach = costMicros > reservedMicros;
    this.db
      .prepare(
        `UPDATE provider_budgets SET reserved_micros = MAX(0, reserved_micros - ?), spent_micros = spent_micros + ?,
           exhausted = CASE WHEN ? THEN 1 ELSE exhausted END,
           breach_json = CASE WHEN ? THEN json_object('reservedMicros', ?, 'costMicros', ?, 'at', ?) ELSE breach_json END,
           updated_at = ?
         WHERE account = ?`,
      )
      .run(reservedMicros, costMicros, breach ? 1 : 0, breach ? 1 : 0, reservedMicros, costMicros, this.iso(), this.iso(), account);
    return { breach };
  }

  get(account: string): ProviderBudget | undefined {
    const r = this.db.prepare(`SELECT * FROM provider_budgets WHERE account = ?`).get(account) as
      | { account: string; max_micros: number; reserved_micros: number; spent_micros: number; exhausted: number; updated_at: string }
      | undefined;
    return r
      ? ProviderBudget.parse({
          account: r.account,
          maxUsd: r.max_micros / 1e6,
          reservedUsd: r.reserved_micros / 1e6,
          spentUsd: r.spent_micros / 1e6,
          exhausted: r.exhausted === 1,
          updatedAt: r.updated_at,
        })
      : undefined;
  }

  close(): void {
    this.db.close();
  }
}

export function openSpendLedger(file: string, now: () => Date = () => new Date()): SpendLedger {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS provider_budgets (
      account TEXT PRIMARY KEY,
      max_micros INTEGER NOT NULL CHECK (max_micros > 0),
      reserved_micros INTEGER NOT NULL DEFAULT 0 CHECK (reserved_micros >= 0),
      spent_micros INTEGER NOT NULL DEFAULT 0 CHECK (spent_micros >= 0),
      exhausted INTEGER NOT NULL DEFAULT 0 CHECK (exhausted IN (0,1)),
      breach_json TEXT,
      updated_at TEXT NOT NULL,
      -- Only an exhausted (breached) account may show more than its ceiling.
      CHECK (exhausted = 1 OR reserved_micros + spent_micros <= max_micros)
    );
  `);
  const seed = db.prepare(`INSERT OR IGNORE INTO provider_budgets (account, max_micros, updated_at) VALUES (?, ?, ?)`);
  for (const [account, max] of Object.entries(ACCOUNT_CEILINGS)) seed.run(account, max, now().toISOString());
  return new SpendLedger(db, now);
}
