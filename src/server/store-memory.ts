import { randomUUID } from 'node:crypto';
import {
  CLAIM_TRANSITIONS,
  ClaimInput,
  ClaimLink,
  ClaimRecord,
  type ClaimHit,
  type ClaimLinkKind,
  type ClaimStatus,
} from '../shared/contracts';
import type { Db } from './store';

/**
 * Claims, links and FTS5 for one habitat (Store.memory(habitatId)). The store
 * only stores and searches; consent, time, scope and provider filtering, the
 * one-hop expansion and "why" explanations belong to src/server/memory/**.
 */
export interface MemoryStore {
  add(input: ClaimInput): ClaimRecord;
  get(id: string): ClaimRecord | undefined;
  list(filter?: { status?: ClaimStatus[]; domain?: string; sourceId?: string; limit?: number }): ClaimRecord[];
  /** FTS5 over claim text, best first. Default statuses: active only. No other filtering. */
  search(text: string, opts?: { status?: ClaimStatus[]; limit?: number }): ClaimHit[];
  /**
   * Compare-and-set along CLAIM_TRANSITIONS; throws on an illegal move. `forgotten`
   * purges text, quote, uncertainty note and reason, and deletes every link touching the claim.
   */
  setStatus(id: string, status: ClaimStatus, reason?: string): ClaimRecord;
  setFlags(id: string, flags: { consentFutureUse?: boolean; excludedFromModel?: boolean }): ClaimRecord;
  link(l: { fromClaimId: string; toClaimId: string; kind: ClaimLinkKind; note?: string }): ClaimLink;
  /** Links touching any of these claims, both directions. */
  links(claimIds: string[]): ClaimLink[];
  /** One transaction: add the correction, link it `supersedes` the old claim, mark the old one superseded. */
  supersede(oldId: string, correction: ClaimInput, reason?: string): { claim: ClaimRecord; link: ClaimLink; superseded: ClaimRecord };
}

const ftsTerms = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map((t) => `"${t}"`).join(' OR ');

export function memoryStore(db: Db, habitatId: string, iso: () => string): MemoryStore {
  const get = (id: string) => {
    const r = db.prepare(`SELECT * FROM claims WHERE habitat_id = ? AND id = ?`).get(habitatId, id) as ClaimRow | undefined;
    return r ? rowToClaim(r) : undefined;
  };

  const add = (input: ClaimInput): ClaimRecord => {
    const c = ClaimInput.parse(input);
    // Only the person (or an import of the person's own records) can report something as a user_report.
    // A creature or service guess is model_inference, external_fact, computed and so on. Enforced here,
    // at the one write boundary, so no list or detail view can ever show such a row as the person's word.
    if (c.observationClass === 'user_report' && c.author.kind !== 'person' && c.author.kind !== 'import') {
      throw new Error(`A ${c.author.kind} cannot write a user_report; store it as model_inference or the class that matches how it is known.`);
    }
    const id = `clm_${randomUUID()}`;
    const at = iso();
    const eff = c.effective;
    const [from, to] = !eff ? [null, null] : 'at' in eff ? [eff.at, eff.at] : [eff.from, eff.to];
    db.prepare(
      `INSERT INTO claims (id, habitat_id, text, source_kind, source_id, source_quote, author_kind, author_id, observation_class, domain,
         effective_from, effective_to, uncertainty, uncertainty_note, data_origin, sensitivity, consent_future_use, excluded_from_model,
         status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    ).run(
      id, habitatId, c.text, c.source.kind, c.source.id, c.source.quote ?? null, c.author.kind, c.author.id, c.observationClass, c.domain,
      from, to, c.uncertainty, c.uncertaintyNote ?? null, c.dataOrigin, c.sensitivity, c.consentFutureUse ? 1 : 0, c.excludedFromModel ? 1 : 0, at, at,
    );
    return get(id)!;
  };

  const setStatus = (id: string, status: ClaimStatus, reason?: string): ClaimRecord =>
    db.transaction(() => {
      const current = get(id);
      if (!current) throw new Error(`No claim ${id} in this habitat`);
      if (!CLAIM_TRANSITIONS[current.status].includes(status)) throw new Error(`Claim ${id}: ${current.status} -> ${status} is not allowed`);
      const purge = status === 'forgotten';
      const changed = db
        .prepare(
          `UPDATE claims SET status = ?, status_reason = ?, updated_at = ?,
             text = CASE WHEN ? THEN '' ELSE text END, source_quote = CASE WHEN ? THEN NULL ELSE source_quote END,
             uncertainty_note = CASE WHEN ? THEN NULL ELSE uncertainty_note END
           WHERE habitat_id = ? AND id = ? AND status = ?`,
        )
        // Forgetting keeps no free text at all, not even the caller's reason.
        .run(status, purge ? null : (reason ?? null), iso(), purge ? 1 : 0, purge ? 1 : 0, purge ? 1 : 0, habitatId, id, current.status).changes;
      if (changed !== 1) throw new Error(`Claim ${id} changed concurrently`);
      // Links carry free-text notes and point at the purged content: remove every link touching it.
      if (purge) db.prepare(`DELETE FROM claim_links WHERE habitat_id = ? AND (from_claim_id = ? OR to_claim_id = ?)`).run(habitatId, id, id);
      return get(id)!;
    })();

  const link = (l: { fromClaimId: string; toClaimId: string; kind: ClaimLinkKind; note?: string }): ClaimLink => {
    const id = `cln_${randomUUID()}`;
    db.prepare(
      `INSERT INTO claim_links (id, habitat_id, from_claim_id, to_claim_id, kind, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(habitat_id, from_claim_id, to_claim_id, kind) DO NOTHING`,
    ).run(id, habitatId, l.fromClaimId, l.toClaimId, l.kind, l.note ?? null, iso());
    const r = db
      .prepare(`SELECT * FROM claim_links WHERE habitat_id = ? AND from_claim_id = ? AND to_claim_id = ? AND kind = ?`)
      .get(habitatId, l.fromClaimId, l.toClaimId, l.kind) as LinkRow;
    return rowToLink(r);
  };

  return {
    add,
    get,
    list(filter = {}) {
      const statuses = filter.status ?? null;
      const rows = db
        .prepare(
          `SELECT * FROM claims WHERE habitat_id = ?
             AND (? IS NULL OR status IN (SELECT value FROM json_each(?)))
             AND (? IS NULL OR domain = ?) AND (? IS NULL OR source_id = ?)
           ORDER BY created_at DESC, rowid DESC LIMIT ?`,
        )
        .all(habitatId, statuses ? 1 : null, JSON.stringify(statuses ?? []), filter.domain ?? null, filter.domain ?? null, filter.sourceId ?? null, filter.sourceId ?? null, filter.limit ?? 100) as ClaimRow[];
      return rows.map(rowToClaim);
    },
    search(text, opts = {}) {
      const q = ftsTerms(text);
      if (!q) return [];
      const rows = db
        .prepare(
          `SELECT c.*, bm25(claims_fts) AS rank FROM claims_fts f JOIN claims c ON c.rowid = f.rowid
           WHERE claims_fts MATCH ? AND c.habitat_id = ? AND c.status IN (SELECT value FROM json_each(?))
           ORDER BY rank LIMIT ?`,
        )
        .all(q, habitatId, JSON.stringify(opts.status ?? ['active']), opts.limit ?? 20) as (ClaimRow & { rank: number })[];
      return rows.map((r) => ({ claim: rowToClaim(r), bm25: r.rank }));
    },
    setStatus,
    setFlags(id, flags) {
      const changed = db
        .prepare(
          `UPDATE claims SET consent_future_use = COALESCE(?, consent_future_use), excluded_from_model = COALESCE(?, excluded_from_model), updated_at = ?
           WHERE habitat_id = ? AND id = ? AND status <> 'forgotten'`,
        )
        .run(flags.consentFutureUse === undefined ? null : +flags.consentFutureUse, flags.excludedFromModel === undefined ? null : +flags.excludedFromModel, iso(), habitatId, id).changes;
      if (changed !== 1) throw new Error(`No changeable claim ${id} in this habitat`);
      return get(id)!;
    },
    link,
    links(claimIds) {
      if (claimIds.length === 0) return [];
      const ids = JSON.stringify(claimIds);
      return (
        db
          .prepare(
            `SELECT * FROM claim_links WHERE habitat_id = ?
               AND (from_claim_id IN (SELECT value FROM json_each(?)) OR to_claim_id IN (SELECT value FROM json_each(?)))
             ORDER BY created_at, rowid`,
          )
          .all(habitatId, ids, ids) as LinkRow[]
      ).map(rowToLink);
    },
    supersede(oldId, correction, reason) {
      return db.transaction(() => {
        if (!get(oldId)) throw new Error(`No claim ${oldId} in this habitat`);
        const claim = add(correction);
        const l = link({ fromClaimId: claim.id, toClaimId: oldId, kind: 'supersedes', note: reason });
        const superseded = setStatus(oldId, 'superseded', reason ?? `corrected by ${claim.id}`);
        return { claim, link: l, superseded };
      })();
    },
  };
}

interface ClaimRow {
  id: string;
  habitat_id: string;
  text: string;
  source_kind: string;
  source_id: string;
  source_quote: string | null;
  author_kind: string;
  author_id: string;
  observation_class: string;
  domain: string;
  effective_from: string | null;
  effective_to: string | null;
  uncertainty: string;
  uncertainty_note: string | null;
  data_origin: string;
  sensitivity: string;
  consent_future_use: number;
  excluded_from_model: number;
  status: string;
  status_reason: string | null;
  created_at: string;
  updated_at: string;
}

function rowToClaim(r: ClaimRow): ClaimRecord {
  const effective = r.effective_from === null ? null : r.effective_from === r.effective_to ? { at: r.effective_from } : { from: r.effective_from, to: r.effective_to };
  return ClaimRecord.parse({
    id: r.id,
    habitatId: r.habitat_id,
    text: r.text,
    source: { kind: r.source_kind, id: r.source_id, quote: r.source_quote ?? undefined },
    author: { kind: r.author_kind, id: r.author_id },
    observationClass: r.observation_class,
    domain: r.domain,
    effective,
    uncertainty: r.uncertainty,
    uncertaintyNote: r.uncertainty_note ?? undefined,
    dataOrigin: r.data_origin,
    sensitivity: r.sensitivity,
    consentFutureUse: r.consent_future_use === 1,
    excludedFromModel: r.excluded_from_model === 1,
    status: r.status,
    statusReason: r.status_reason,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  });
}

interface LinkRow {
  id: string;
  habitat_id: string;
  from_claim_id: string;
  to_claim_id: string;
  kind: string;
  note: string | null;
  created_at: string;
}

function rowToLink(r: LinkRow): ClaimLink {
  return ClaimLink.parse({ id: r.id, habitatId: r.habitat_id, fromClaimId: r.from_claim_id, toClaimId: r.to_claim_id, kind: r.kind, note: r.note, createdAt: r.created_at });
}
