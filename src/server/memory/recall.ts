import {
  RetrievalQuery,
  RetrievalResult,
  type ClaimLink,
  type ClaimLinkKind,
  type ClaimRecord,
  type Recall,
  type RetrievalWhy,
  type RetrievedClaim,
  type WithheldReason,
} from '../../shared/contracts';
import { ftsQuery, type Store } from '../store';

const STOP = new Set('a an and are as at be but by do does for from had has have he her his i if in is it its me my of on or our she so that the their them they this to up was we were what when where which who why will with would you your tonight today something should shall could can might'.split(' '));

/** Content words of a query, in order, without repeats. */
export const queryTerms = (text: string): string[] => [...new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((t) => !STOP.has(t) && (t.length > 1 || /\d/.test(t))))];

const day = (iso: string) => iso.slice(0, 10);
const short = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const startMs = (c: ClaimRecord): number | undefined => (!c.effective ? undefined : Date.parse('at' in c.effective ? c.effective.at : c.effective.from));
const whenOf = (c: ClaimRecord): string => (!c.effective ? 'undated' : 'at' in c.effective ? `on ${day(c.effective.at)}` : `from ${day(c.effective.from)}`);

/** A model's or tool's claim can never be labelled as the person's own report. */
const trusted = (c: ClaimRecord): ClaimRecord => (c.observationClass === 'user_report' && (c.author.kind === 'creature' || c.author.kind === 'service') ? { ...c, observationClass: 'model_inference' } : c);

const KNOWN_AS: Record<ClaimRecord['observationClass'], (when: string) => string> = {
  user_report: (w) => `You told me this (${w}).`,
  observation: (w) => `The app observed this (${w}); you did not say it.`,
  imported_measurement: (w) => `An imported measurement (${w}).`,
  computed: (w) => `Computed on this machine (${w}).`,
  external_fact: () => 'From a public record.',
  model_inference: (w) => `A model's guess (${w}), not something you said.`,
  symbolic: (w) => `A symbolic reading (${w}), not a fact about you.`,
};

/** One plain sentence on how a claim is known: class, date and any doubt. */
export function knownAs(c: ClaimRecord): string {
  const doubt = c.uncertainty === 'low' ? '' : ` Not certain: ${(c.uncertaintyNote ?? c.uncertainty).replace(/[.]+$/, '')}.`;
  return `${KNOWN_AS[c.observationClass](whenOf(c))}${doubt}`;
}

const VERB: Record<ClaimLinkKind, string> = { supports: 'backs up', contradicts: 'disagrees with', inspired: 'inspired', supersedes: 'corrects' };

interface Candidate {
  claim: ClaimRecord;
  score: number;
  why: RetrievalWhy;
}

/** Recall for one store. `now` is injectable; callers in tests pass a fixed clock. */
export function createRecall(store: Store, now: () => Date = () => new Date()): Recall {
  return {
    ready: true,
    retrieve(habitatId, raw) {
      const q = RetrievalQuery.parse(raw);
      const retrievedAt = now().toISOString();
      const at = q.at ?? retrievedAt;
      const atMs = Date.parse(at);
      const mem = store.memory(habitatId);

      const withheld = new Map<string, WithheldReason>();
      const found = new Map<string, Candidate>();

      /** The person's rules for this query: consent, scope, time, status, then model use. */
      const gate = (c: ClaimRecord): WithheldReason | undefined => {
        if (c.status !== 'active') return c.status === 'superseded' ? 'superseded' : c.status;
        if (!c.consentFutureUse) return 'no_consent';
        if (q.domains && !q.domains.includes(c.domain)) return 'out_of_scope';
        const start = startMs(c);
        // shortcut: only claims that begin after the query time are out of time. A finished interval stays retrievable as history; upgrade if a turn needs what was true on that date.
        if (start !== undefined && start > atMs) return 'out_of_time';
        if (q.forProvider && c.excludedFromModel) return 'excluded_from_model';
        return undefined;
      };
      const keep = (c: ClaimRecord, score: number, why: RetrievalWhy) => {
        const prev = found.get(c.id);
        if (!prev || score > prev.score) found.set(c.id, { claim: trusted(c), score, why: prev && prev.why.reason === 'correction' ? prev.why : why });
      };

      // 1. Words in claims, and words in earlier encounters that claims came from.
      const terms = queryTerms(q.text);
      const quote = (c: ClaimRecord) => (q.forProvider && (c.excludedFromModel || !c.consentFutureUse) ? 'an earlier note' : `"${short(c.text)}"`);
      const direct: { claim: ClaimRecord; score: number; why: RetrievalWhy }[] = [];
      if (terms.length) {
        for (const h of mem.search(terms.join(' '), { status: ['active', 'superseded', 'withdrawn'], limit: 50 })) {
          const words = terms.filter((t) => h.claim.text.toLowerCase().includes(t));
          direct.push({ claim: h.claim, score: -h.bm25, why: { reason: 'text_match', matchedTerms: words, explanation: `Your words ${words.map((w) => `"${w}"`).join(', ')} match something you let me keep.` } });
        }
        const msgs = store.db
          .prepare(`SELECT m.id, m.turn_id AS turnId, m.text FROM turn_messages_fts f JOIN turn_messages m ON m.id = f.rowid WHERE turn_messages_fts MATCH ? AND m.habitat_id = ? AND m.role = 'person' ORDER BY bm25(turn_messages_fts) LIMIT 20`)
          .all(ftsQuery(terms.join(' ')) ?? '', habitatId) as { id: number; turnId: string; text: string }[];
        for (const m of msgs) {
          const words = terms.filter((t) => m.text.toLowerCase().includes(t));
          for (const sid of [m.turnId, String(m.id), `msg_${m.id}`])
            for (const c of mem.list({ sourceId: sid, limit: 20 }))
              direct.push({ claim: c, score: 0.5, why: { reason: 'text_match', matchedTerms: words, explanation: `An earlier conversation mentioned ${words.map((w) => `"${w}"`).join(', ')}, and this was kept from it.` } });
        }
      }
      for (const d of direct) {
        const r = gate(d.claim);
        if (r && r !== 'superseded') withheld.set(d.claim.id, r);
        else if (r === 'superseded') {
          withheld.set(d.claim.id, r);
          // 2. A correction replaces what it corrects: bring the newest active one in, citing the old claim.
          let cur: ClaimRecord | undefined = d.claim;
          for (let i = 0; i < 5 && cur && cur.status === 'superseded'; i++) {
            const l: ClaimLink | undefined = mem.links([cur.id]).find((x) => x.kind === 'supersedes' && x.toClaimId === cur!.id);
            cur = l ? mem.get(l.fromClaimId) : undefined;
          }
          if (cur && cur.status === 'active' && !gate(cur)) {
            keep(cur, d.score + 1, { reason: 'correction', matchedTerms: d.why.matchedTerms, via: { claimId: d.claim.id, link: 'supersedes' }, explanation: '' });
          }
        } else keep(d.claim, d.score, d.why);
      }

      // 3. No content words: an open opening ("what shall we do?") falls back to what is newest or still open.
      // shortcut: contracts have no 'recent' reason, so these carry reason text_match with no matched terms and say so in the explanation.
      if (terms.length === 0 && found.size === 0) {
        const open = (c: ClaimRecord) => (c.effective && 'to' in c.effective && c.effective.to !== null && Date.parse(c.effective.to) > atMs ? 1 : 0);
        const pool = mem.list({ status: ['active'], limit: 500 }).filter((c) => c.observationClass !== 'model_inference' && c.observationClass !== 'symbolic' && !gate(c));
        pool.sort((a, b) => open(b) - open(a) || (startMs(b) ?? 0) - (startMs(a) ?? 0));
        pool.slice(0, Math.min(q.limit, 5)).forEach((c, i) => keep(c, 1 - i * 0.01, { reason: 'text_match', matchedTerms: [], explanation: 'Your words named nothing in particular, so I looked at what is newest or still open among what you let me keep.' }));
      }

      // A corrected claim lives on as its newest replacement: a link to the old claim is a link to the correction.
      const newest = new Map<string, string>();
      const resolve = (id: string): string => {
        const hit = newest.get(id);
        if (hit) return hit;
        let cur = id;
        for (let i = 0; i < 8; i++) {
          const c = mem.get(cur);
          if (!c || c.status !== 'superseded') break;
          const l = mem.links([cur]).find((x) => x.kind === 'supersedes' && x.toClaimId === cur);
          if (!l) break;
          cur = l.fromClaimId;
        }
        newest.set(id, cur);
        return cur;
      };
      /** Claims this one replaced, directly or through earlier corrections. */
      const replaced = (id: string): string[] => {
        const out: string[] = [];
        for (let frontier = [id]; frontier.length && out.length < 20; ) {
          frontier = mem.links(frontier).filter((l) => l.kind === 'supersedes' && frontier.includes(l.fromClaimId)).map((l) => l.toClaimId);
          out.push(...frontier);
        }
        return out;
      };
      /** Non-correction links touching these claims or what they replaced, with both ends moved to the newest active replacement. */
      const edgesFor = (ids: string[]) => {
        const scope = [...new Set([...ids, ...ids.flatMap(replaced)])];
        return mem
          .links(scope)
          .filter((l) => l.kind !== 'supersedes')
          .map((link) => ({ link, a: resolve(link.fromClaimId), b: resolve(link.toClaimId) }))
          .filter((e) => e.a !== e.b);
      };

      // 4. One hop of links from what was found.
      const primary = [...found.values()];
      for (const e of edgesFor(primary.map((p) => p.claim.id))) {
        for (const [selfId, otherId, outgoing] of [[e.a, e.b, true] as const, [e.b, e.a, false] as const]) {
          const via = found.get(selfId);
          if (!via || !primary.some((p) => p.claim.id === selfId) || found.has(otherId) || withheld.has(otherId)) continue;
          const other = mem.get(otherId);
          if (!other || other.status === 'forgotten') continue;
          if (gate(other)) continue;
          const v = quote(via.claim);
          keep(other, via.score * 0.5, {
            reason: 'linked',
            matchedTerms: [],
            via: { claimId: selfId, link: e.link.kind },
            explanation: outgoing ? `${v} ${VERB[e.link.kind]} this.` : `This ${VERB[e.link.kind]} ${v}.`,
          });
        }
      }

      // 5. Name each correction's old claim; an explicit correction beats what it replaced.
      const all = mem.links([...found.keys()]);
      for (const c of found.values()) {
        const l = all.find((x) => x.kind === 'supersedes' && x.fromClaimId === c.claim.id);
        const old = l && mem.get(l.toClaimId);
        if (!l || !old || old.status === 'forgotten') continue;
        c.why = { reason: 'correction', matchedTerms: c.why.matchedTerms, via: { claimId: old.id, link: 'supersedes' }, explanation: '' };
        c.score += 1;
      }
      for (const c of found.values()) {
        if (c.why.reason === 'correction' && c.why.via) {
          const old = mem.get(c.why.via.claimId);
          c.why.explanation = `You corrected this. Before, I had ${old ? quote(old) : 'an earlier note'} and your correction replaced it.`;
        }
      }

      // 6. Conflicts: an explicit account beats a model guess or a symbolic reading it disagrees with; two firm accounts are both cited.
      const conflicts: { a: string; b: string }[] = [];
      const seen = new Set<string>();
      for (const e of edgesFor([...found.keys()])) {
        if (e.link.kind !== 'contradicts' || seen.has([e.a, e.b].sort().join())) continue;
        seen.add([e.a, e.b].sort().join());
        const a = found.get(e.a);
        const b = found.get(e.b);
        if (!a || !b) continue;
        const firm = (c: ClaimRecord) => c.observationClass !== 'model_inference' && c.observationClass !== 'symbolic';
        if (firm(a.claim) && !firm(b.claim)) (found.delete(b.claim.id), withheld.set(b.claim.id, 'superseded'));
        else if (firm(b.claim) && !firm(a.claim)) (found.delete(a.claim.id), withheld.set(a.claim.id, 'superseded'));
        else conflicts.push({ a: a.claim.id, b: b.claim.id });
      }

      // 7. Rank, keep conflict partners together, and filter once more for model use.
      const ranked = [...found.values()].sort((x, y) => y.score - x.score);
      const take = new Set(ranked.slice(0, q.limit).map((c) => c.claim.id));
      for (const k of conflicts) if (take.has(k.a) || take.has(k.b)) (take.add(k.a), take.add(k.b));
      const out: Candidate[] = [];
      for (const c of ranked) {
        if (!take.has(c.claim.id)) continue;
        if (q.forProvider && c.claim.excludedFromModel) withheld.set(c.claim.id, 'excluded_from_model');
        else out.push(c);
      }
      const ids = new Set(out.map((c) => c.claim.id));
      // A link goes out only when both ends are in the result (its endpoints are the newest replacements).
      // The person's own view (not a provider call) also keeps the "corrects" link to what a correction replaced.
      const kept = new Map<string, ClaimLink>();
      for (const e of edgesFor([...ids])) if (ids.has(e.a) && ids.has(e.b)) kept.set(`${e.a}|${e.b}|${e.link.kind}`, { ...e.link, fromClaimId: e.a, toClaimId: e.b });
      if (!q.forProvider) for (const l of mem.links([...ids])) if (l.kind === 'supersedes' && ids.has(l.fromClaimId)) kept.set(l.id, l);
      const links = [...kept.values()];
      // For a provider, a pointer to a claim the provider may not see is dropped too.
      const viaUsable = (id: string) => {
        if (ids.has(id)) return true;
        const o = mem.get(id);
        return !!o && !o.excludedFromModel && o.consentFutureUse;
      };
      const claims: RetrievedClaim[] = out.map((c) => {
        const note = c.why.explanation ? `${c.why.explanation} ` : '';
        const { via, ...rest } = c.why;
        const why = { ...rest, ...(via && (!q.forProvider || viaUsable(via.claimId)) ? { via } : {}), explanation: `${note}${knownAs(c.claim)}` };
        return { claim: c.claim, why, links: links.filter((l) => l.fromClaimId === c.claim.id || l.toClaimId === c.claim.id), rank: Math.round(c.score * 1000) / 1000 };
      });

      return RetrievalResult.parse({
        habitatId,
        query: { text: q.text, at, forProvider: q.forProvider },
        claims,
        withheld: [...withheld].filter(([id]) => !ids.has(id)).map(([claimId, reason]) => ({ claimId, reason })),
        conflicts: conflicts.filter((k) => ids.has(k.a) && ids.has(k.b)),
        retrievedAt,
      });
    },
  };
}
