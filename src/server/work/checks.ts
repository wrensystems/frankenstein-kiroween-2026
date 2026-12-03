import type { ClaimRecord, IntentionRecord, InvitationInput, JobRecord, OrganResult } from '../../shared/contracts';
import { changeKey, offerOnce } from './invite';
import { localParts } from './time';
import { jobHost, type JobContext, type JobOutcome } from './types';

/**
 * intention.check: one check of one standing intention.
 *
 * 1. The intention must still be active, and every claim it rests on must still
 *    be active (a withdrawn, superseded or forgotten claim pauses it).
 * 2. With a `watch`, run that one compute/read capability through the
 *    foreground executor and read its result (by capability). Without one, a
 *    `change` trigger looks for a motif returning in the habitat's own claims.
 * 3. A material change becomes at most one invitation (see invite.ts).
 */
export async function intentionCheck(job: JobRecord, ctx: JobContext): Promise<JobOutcome> {
  const work = ctx.store.work(job.habitatId);
  const intention = job.intentionId ? work.getIntention(job.intentionId) : undefined;
  if (!intention || intention.status !== 'active') return { status: 'succeeded', result: { skipped: `intention is ${intention?.status ?? 'missing'}` } };
  if (Date.parse(intention.expiresAt) <= ctx.now().getTime()) return { status: 'succeeded', result: { skipped: 'intention expired' } };

  const memory = ctx.store.memory(job.habitatId);
  const gone = pauseIfEvidenceGone(ctx, intention);
  if (gone) return { status: 'succeeded', result: { paused: gone } };

  let offer: Offer | undefined;
  let observed: unknown;
  if (intention.watch) {
    const w = await runWatch(job, intention, ctx);
    if (w === 'aborted') return { status: 'abandoned' };
    if ('refused' in w) return { status: 'failed', error: w.refused };
    observed = w.observed;
    offer = w.offer;
  } else if (intention.trigger.kind === 'change') {
    const m = returningMotif(memory.list({ status: ['active'], domain: intention.trigger.domain, limit: 200 }), intention);
    observed = m ? { motif: m.term, entries: m.claims.length } : { motif: null };
    offer = m ? { input: m.offer } : undefined;
  }
  if (!ctx.checkpoint({ checkedAt: ctx.now().toISOString(), observed })) return { status: 'abandoned' };
  if (!offer) return { status: 'succeeded', result: { observed, invitation: null } };
  const r = offerOnce(ctx.store, job.habitatId, { ...offer.input, jobId: job.id }, { at: ctx.now(), supersedes: offer.supersedes });
  return { status: 'succeeded', result: { observed, invitation: r.invitation?.id ?? null, offered: r.offered, why: r.why } };
}

/**
 * The current-evidence rule shared by every job of an intention: if any claim
 * it rests on is no longer active (withdrawn, superseded, forgotten), the
 * intention is paused and the job stops. Returns why, or undefined when all hold.
 */
export function pauseIfEvidenceGone(ctx: Pick<JobContext, 'store'>, intention: IntentionRecord): string | undefined {
  const memory = ctx.store.memory(intention.habitatId);
  const gone = intention.evidenceRefs.filter((id) => id.startsWith('clm_')).filter((id) => memory.get(id)?.status !== 'active');
  if (!gone.length) return undefined;
  ctx.store.work(intention.habitatId).setIntentionStatus(intention.id, 'paused');
  return `evidence no longer active: ${gone.join(', ')}`;
}

type Offer = { input: InvitationInput; supersedes?: string };
type WatchResult = 'aborted' | { refused: string } | { observed: unknown; offer?: Offer };

async function runWatch(job: JobRecord, intention: IntentionRecord, ctx: JobContext): Promise<WatchResult> {
  const watch = intention.watch!;
  const organ = ctx.registry.get(watch.capability);
  if (!organ || !intention.allowedCapabilities.includes(watch.capability)) return { refused: `${watch.capability} is not allowed for this intention` };
  // Background work never writes: a write needs a person's approval of the exact payload, in the foreground.
  if (organ.effect !== 'compute' && organ.effect !== 'read') return { refused: `${watch.capability} is a ${organ.effect}; background checks only read` };
  const zone = typeof watch.args.zone === 'string' ? watch.args.zone : (ctx.store.getHabitat(job.habitatId)?.zone ?? 'UTC');
  const args = watch.localDate ? { ...watch.args, date: localParts(ctx.now(), zone).date } : watch.args;
  const host = jobHost(job, intention, ctx.now(), intention.bound.maxDurationMs, { maxCalls: intention.bound.maxCalls, maxCostUsd: intention.bound.maxCostUsd });
  const out = await ctx.execute({ capability: watch.capability, args }, host, ctx.signal);
  if (ctx.signal.aborted) return 'aborted';
  if (!out.ok) return { observed: { failure: out.failure.state } };
  const read = READERS[watch.capability];
  return read ? read(out.result, intention, ctx.now()) : { observed: { ok: true } };
}

/** How to read a watched capability's result. Routed by capability name only. */
const READERS: Record<string, (r: OrganResult, i: IntentionRecord, now: Date) => { observed: unknown; offer?: Offer }> = {
  'sky.viewing': (r, i, now) => {
    const c = r.content as {
      place: string;
      date: string;
      conditions: 'known' | 'unknown';
      forecast: { status: string; retrievedAt?: string };
      windows: { start: string; end: string; hours: number; meanCloudCoverPct: number; moonless: boolean }[];
    };
    // A window that has already ended is never offered (missed while the server was down, or simply past).
    const w = c.windows.find((x) => Date.parse(x.end) > now.getTime());
    const observed = { date: c.date, conditions: c.conditions, windows: c.windows.length, open: Boolean(w) };
    if (c.conditions !== 'known' || !w) return { observed };
    const from = w.start.slice(11, 16);
    const to = w.end.slice(11, 16);
    const moon = w.moonless ? 'with no Moon up' : 'with the Moon up for part of it';
    // The window's own signature: an identical forecast is the same change; a moved or changed window is new
    // and replaces that night's earlier invitation.
    const signature = `${c.date}@${from}-${to}${w.moonless ? ':moonless' : ''}`;
    return {
      observed,
      offer: { supersedes: changeKey('clear-window', `${c.date}@`), input: {
        intentionId: i.id,
        subject: `intention:${i.id}`,
        changeKey: changeKey('clear-window', signature),
        question: `The sky over ${c.place} looks clear from ${from} to ${to} tonight, ${moon}. Is this the night you wanted to look up?`,
        reason: clip(`You asked: "${i.outcome}". ${r.provenance.source.name} (${c.forecast.status}, retrieved ${c.forecast.retrievedAt ?? 'unknown'}) gives ${w.hours} hours at about ${Math.round(w.meanCloudCoverPct)}% cloud.`),
        evidenceRefs: i.evidenceRefs,
        expiresAt: new Date(w.end).toISOString(),
      } },
    };
  },
};

// shortcut: a small English stop list; motifs in other languages need a per-habitat list.
const STOP = new Set('about after again also because been before being came come could dream dreamed dreams every from have here into just like more most much never only other over really same some still than that their them then there these they thing this those through very want was were what when where which while with would your'.split(' '));

/** Words people use to ask for a watch; they say what to do, not what to look for. */
const ASKING = new Set('tell let know told notice watch keep keeps kept keeping coming comes back returns return returning appears show tells whether the and for you are but not has had her his him its our out she who why how can did get got may now off one own say see set too two use way yet any all if'.split(' '));

/** Words of at least four letters (or a shorter one the intention itself names) that appear in two or more of the person's own entries on different days. */
export function returningMotif(claims: ClaimRecord[], i: IntentionRecord): { term: string; claims: ClaimRecord[]; offer: InvitationInput } | undefined {
  // Only what the person reported (directly or by importing their own records) is "your entries".
  const own = claims.filter((c) => c.consentFutureUse && c.observationClass === 'user_report' && (c.author.kind === 'person' || c.author.kind === 'import') && c.text);
  const day = (c: ClaimRecord) => (c.effective ? ('at' in c.effective ? c.effective.at : c.effective.from) : c.createdAt).slice(0, 10);
  // The person's own words in the intention come first: "the owl keeps coming back" looks for "owl" (even though it
  // is short) before any other word that happens to repeat. A plural matches its singular.
  // shortcut: English-only, a plural is just a trailing "s"; other languages need real stemming.
  const stem = (w: string) => w.replace(/s$/, '');
  const asked = new Set((i.outcome.toLowerCase().match(/\p{L}{3,}/gu) ?? []).filter((w) => !STOP.has(w) && !ASKING.has(w)).map(stem));
  const byTerm = new Map<string, ClaimRecord[]>();
  for (const c of own) {
    const words = new Set((c.text.toLowerCase().match(/\p{L}{3,}/gu) ?? []).filter((w) => !STOP.has(w) && (w.length >= 4 || asked.has(stem(w)))));
    for (const w of words) byTerm.set(w, [...(byTerm.get(w) ?? []), c]);
  }
  const named = (term: string) => asked.has(stem(term));
  const candidates = [...byTerm.entries()]
    .map(([term, cs]) => ({ term, cs: [...cs].sort((a, b) => day(a).localeCompare(day(b))) }))
    .filter(({ cs }) => new Set(cs.map(day)).size >= 2)
    .sort((a, b) => Number(named(b.term)) - Number(named(a.term)) || day(b.cs.at(-1)!).localeCompare(day(a.cs.at(-1)!)) || b.cs.length - a.cs.length || a.term.localeCompare(b.term));
  const best = candidates[0];
  if (!best) return undefined;
  const latest = best.cs.at(-1)!;
  return {
    term: best.term,
    claims: best.cs,
    offer: {
      intentionId: i.id,
      subject: `intention:${i.id}`,
      changeKey: changeKey(`motif:${best.term}`, latest.id),
      question: `"${best.term}" is back: ${best.cs.length} of your entries since ${day(best.cs[0]!)}, the latest on ${day(latest)}. Is it the same ${best.term}, or a different one?`,
      reason: clip(`You asked me to watch for: "${i.outcome}". These are your own entries; I have not interpreted them.`),
      evidenceRefs: best.cs.slice(-10).map((c) => c.id),
    },
  };
}

const clip = (s: string) => (s.length > 500 ? `${s.slice(0, 497)}...` : s);
