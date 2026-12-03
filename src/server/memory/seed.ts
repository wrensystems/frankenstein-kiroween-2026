import type { ClaimInput } from '../../shared/contracts';
import type { Store } from '../store';
import { idaMarrow } from './histories/ida-marrow';
import { tomasVell } from './histories/tomas-vell';
import type { History, HistoryEntry } from './histories/types';

const histories: History[] = [idaMarrow, tomasVell];

const sourceId = (h: History, key: string) => `hist:${h.habitatId}:${key}`;

/** Author by default from how the claim is known: a person says, a model guesses, a tool computes. */
function authorFor(h: History, e: HistoryEntry): ClaimInput['author'] {
  const by = e.by ?? (e.cls === 'user_report' ? 'person' : e.cls === 'model_inference' || e.cls === 'symbolic' ? 'creature' : e.cls === 'imported_measurement' ? 'import' : 'service');
  if (by === 'person') return { kind: 'person', id: h.habitatId };
  if (by === 'creature') return { kind: 'creature', id: 'frankenstein' };
  if (by === 'import') return { kind: 'import', id: 'synthetic-import' };
  return { kind: 'service', id: e.cls };
}

function toInput(h: History, e: HistoryEntry): ClaimInput {
  const sensitivity = e.sensitivity ?? 'personal';
  return {
    text: e.text,
    source: { kind: 'import', id: sourceId(h, e.key), quote: e.cls === 'user_report' ? e.text : undefined },
    author: authorFor(h, e),
    observationClass: e.cls,
    domain: e.domain,
    effective: e.at ? { at: e.at } : e.span ? { from: e.span[0], to: e.span[1] } : null,
    uncertainty: e.uncertainty ?? 'low',
    uncertaintyNote: e.note,
    dataOrigin: e.origin ?? 'fictional',
    sensitivity,
    consentFutureUse: e.consent ?? true,
    // Health-like (sensitive) records stay on this machine unless the person includes them.
    excludedFromModel: e.hidden ?? sensitivity === 'sensitive',
  };
}

/**
 * Seed a synthetic habitat's claim history (dated, with links). Safe to call at every boot and after
 * a habitat reset: entries already stored (any status, even forgotten) are never added again.
 * Returns the number of claims added; 0 for a habitat with no history here.
 * shortcut: createdAt is the store clock (the seed time); the dates the person lived are in `effective`.
 */
export function seed(store: Store, habitatId: string): number {
  const h = histories.find((x) => x.habitatId === habitatId);
  if (!h) return 0;
  const mem = store.memory(habitatId);
  return store.db.transaction(() => {
    const prefix = `hist:${habitatId}:`;
    const ids = new Map<string, string>();
    for (const c of mem.list({ limit: 100_000 })) if (c.source.kind === 'import' && c.source.id.startsWith(prefix)) ids.set(c.source.id.slice(prefix.length), c.id);
    let added = 0;
    for (const e of h.entries) {
      if (ids.has(e.key)) continue;
      const input = toInput(h, e);
      const oldId = e.replaces ? ids.get(e.replaces) : undefined;
      const old = oldId ? mem.get(oldId) : undefined;
      const claim = old?.status === 'active' ? mem.supersede(old.id, input).claim : mem.add(input);
      if (e.withdrawn) mem.setStatus(claim.id, 'withdrawn', e.withdrawn);
      ids.set(e.key, claim.id);
      added++;
    }
    for (const [from, to, kind] of h.links) {
      const a = ids.get(from);
      const b = ids.get(to);
      if (a && b) mem.link({ fromClaimId: a, toClaimId: b, kind });
    }
    return added;
  })();
}
