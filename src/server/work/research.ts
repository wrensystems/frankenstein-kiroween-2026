import { createHash } from 'node:crypto';
import { z } from 'zod';
import { CapabilityName, ResearchAssignmentRequest, SourceIdentity, type JobRecord } from '../../shared/contracts';
import type { Registry } from '../registry';
import type { Store } from '../store';
import { pauseIfEvidenceGone } from './checks';
import { changeKey, offerOnce } from './invite';
import { LeaseLost, jobHost, type JobContext, type JobOutcome } from './types';

/**
 * research.assignment: a bounded, persistent research job, the child of one
 * standing intention. It asks two or more public read organs the same
 * question, checkpoints after each answer, and ends in a `research` artifact
 * with citations, offered later as an invitation.
 *
 * It is its own job in this app's background work lane, through the same
 * executor, with no separate model or runtime. No model is called, so it spends
 * nothing; it resumes from its checkpoint without any provider conversation.
 */

const Done = z.object({
  capability: CapabilityName,
  ok: z.boolean(),
  failure: z.string().optional(),
  source: z.string(),
  execution: z.string(),
  retrievedAt: z.string(),
  items: z.array(z.object({ title: z.string(), source: SourceIdentity })),
});
type Done = z.infer<typeof Done>;

export const ResearchCheckpoint = z.object({
  question: z.string(),
  steps: z.array(z.object({ capability: CapabilityName, args: z.record(z.string(), z.unknown()) })),
  done: z.array(Done),
  budget: z.object({ maxCalls: z.number().int().positive(), maxDurationMs: z.number().int().positive(), maxCostUsd: z.literal(0) }),
  startedAt: z.string().nullable(),
});
export type ResearchCheckpoint = z.infer<typeof ResearchCheckpoint>;

/** Create the child job, refusing any scope or budget wider than the intention's. */
export function assignResearch(store: Store, registry: Registry, habitatId: string, input: ResearchAssignmentRequest): { ok: true; job: JobRecord; created: boolean } | { ok: false; message: string } {
  const req = ResearchAssignmentRequest.parse(input);
  const work = store.work(habitatId);
  const intention = work.getIntention(req.intentionId);
  if (!intention || intention.status !== 'active') return { ok: false, message: 'Research needs an active standing intention in this habitat.' };
  const caps = [...new Set(req.capabilities)];
  if (caps.length < 2) return { ok: false, message: 'Research compares at least two different sources.' };
  const steps: ResearchCheckpoint['steps'] = [];
  for (const cap of caps) {
    if (!intention.allowedCapabilities.includes(cap)) return { ok: false, message: `${cap} is outside this intention's allowed capabilities.` };
    const organ = registry.get(cap);
    if (!organ) return { ok: false, message: `No organ provides ${cap}.` };
    if (organ.effect !== 'read' && organ.effect !== 'compute') return { ok: false, message: `${cap} is a ${organ.effect}; research only reads.` };
    // Public sources only: the question may leave the machine as a public query, nothing else, and no private grant.
    if (!organ.dataClasses.length || organ.dataClasses.some((d) => d !== 'public_query') || organ.requiredGrants.length) {
      return { ok: false, message: `${cap} is not a public source (it sends ${organ.dataClasses.join(', ') || 'nothing'}${organ.requiredGrants.length ? ` and needs ${organ.requiredGrants.join(', ')}` : ''}).` };
    }
    const schema = z.toJSONSchema(organ.args, { io: 'input', unrepresentable: 'any' }) as { properties?: Record<string, { type?: string }> };
    if (schema.properties?.query?.type !== 'string') return { ok: false, message: `${cap} cannot be asked a free-text question.` };
    const args = { query: req.question };
    if (!organ.args.safeParse(args).success) return { ok: false, message: `${cap} does not accept this question.` };
    steps.push({ capability: cap, args });
  }
  const maxCalls = req.maxCalls ?? Math.min(intention.bound.maxCalls, steps.length);
  const maxDurationMs = req.maxDurationMs ?? intention.bound.maxDurationMs;
  if (maxCalls > intention.bound.maxCalls) return { ok: false, message: `At most ${intention.bound.maxCalls} calls are allowed by the intention.` };
  if (maxCalls < steps.length) return { ok: false, message: `${steps.length} sources need at least ${steps.length} calls.` };
  if (maxDurationMs > intention.bound.maxDurationMs) return { ok: false, message: `At most ${intention.bound.maxDurationMs} ms is allowed by the intention.` };
  const checkpoint: ResearchCheckpoint = { question: req.question, steps, done: [], budget: { maxCalls, maxDurationMs, maxCostUsd: 0 }, startedAt: null };
  const key = createHash('sha256').update(JSON.stringify([req.question.toLowerCase(), caps.sort()])).digest('hex').slice(0, 24);
  const { created, job } = work.enqueue({ kind: 'research.assignment', intentionId: intention.id, dedupeKey: `research:${intention.id}:${key}`, checkpoint, maxAttempts: 5 });
  return { ok: true, job, created };
}

export async function researchAssignment(job: JobRecord, ctx: JobContext): Promise<JobOutcome> {
  const parsed = ResearchCheckpoint.safeParse(job.checkpoint);
  if (!parsed.success) return { status: 'failed', error: 'research checkpoint is unreadable' };
  const cp = parsed.data;
  const work = ctx.store.work(job.habitatId);
  const intention = job.intentionId ? work.getIntention(job.intentionId) : undefined;
  if (!intention || intention.status !== 'active') return { status: 'failed', error: `parent intention is ${intention?.status ?? 'missing'}` };
  // The parent's scope may have narrowed since the assignment; the child never exceeds it.
  const outside = cp.steps.find((s) => !intention.allowedCapabilities.includes(s.capability));
  if (outside) return { status: 'failed', error: `${outside.capability} is no longer allowed by the intention` };
  const gone = pauseIfEvidenceGone(ctx, intention);
  if (gone) return { status: 'failed', error: gone };

  const startedAt = cp.startedAt ?? ctx.now().toISOString();
  if (!cp.startedAt && !ctx.checkpoint({ ...cp, startedAt })) return { status: 'abandoned' };
  cp.startedAt = startedAt;
  const deadline = Date.parse(startedAt) + cp.budget.maxDurationMs;

  for (const step of cp.steps) {
    if (cp.done.some((d) => d.capability === step.capability)) continue; // resumed: already answered before the restart
    if (cp.done.length >= cp.budget.maxCalls || ctx.now().getTime() >= deadline) break;
    if (!ctx.heartbeat()) return { status: 'abandoned' };
    // Grant and evidence are checked again right before every call, including after a resume.
    const current = work.getIntention(intention.id);
    if (!current || current.status !== 'active') return { status: 'failed', error: `parent intention is ${current?.status ?? 'missing'}` };
    const goneNow = pauseIfEvidenceGone(ctx, current);
    if (goneNow) return { status: 'failed', error: goneNow };
    const host = jobHost(job, intention, ctx.now(), Math.max(1, deadline - ctx.now().getTime()), { maxCalls: 1, maxCostUsd: 0 });
    const out = await ctx.execute({ capability: step.capability, args: step.args }, host, ctx.signal);
    if (ctx.signal.aborted) return { status: 'abandoned' }; // stopped mid-call: nothing is recorded, the step runs again
    const at = ctx.now().toISOString();
    const done: Done = out.ok
      ? {
          capability: step.capability,
          ok: true,
          source: out.result.provenance.source.name,
          execution: out.result.provenance.execution,
          retrievedAt: out.result.provenance.retrievedAt,
          items: (out.result.artifacts.length ? out.result.artifacts.map((a) => ({ title: a.title, source: a.provenance.source })) : [{ title: out.result.provenance.source.name, source: out.result.provenance.source }]).slice(0, 5),
        }
      : { capability: step.capability, ok: false, failure: out.failure.state, source: step.capability, execution: 'local', retrievedAt: at, items: [] };
    cp.done.push(done);
    if (!ctx.checkpoint(cp)) return { status: 'abandoned' };
  }
  return finish(job, cp, ctx);
}

/** Honest label for how this job ran. */
export const RESEARCH_RUN_NOTE = "Ran in this app's background work lane, as its own job through the same executor, with no separate model or runtime. No model was used.";

/**
 * Store the result, offer it and finish the job in ONE transaction under the
 * current lease. A stale worker (lease lost) writes nothing. The artifact has a
 * stable key derived from the job ID, so a retried finalize reuses it instead
 * of storing a second one.
 */
function finish(job: JobRecord, cp: ResearchCheckpoint, ctx: JobContext): JobOutcome {
  const answered = cp.done.filter((d) => d.ok && d.items.length);
  const habitat = ctx.store.getHabitat(job.habitatId)!;
  const status = answered.length >= 2 ? 'done' : 'failed';
  const summary = compare(cp, answered);
  const work = ctx.store.work(job.habitatId);
  const key = `research:${job.id}`;
  try {
    return ctx.store.db.transaction((): JobOutcome => {
      if (!ctx.heartbeat()) throw new LeaseLost();
      const stored =
        ctx.store.artifactByKey(job.habitatId, key) ??
        ctx.store.insertArtifact(
          {
            id: 'research',
            kind: 'research',
            title: `Research: ${cp.question}`,
            payload: {
              question: cp.question,
              status,
              jobId: job.id,
              summary,
              findings: answered.map((d) => ({ text: `${d.source} (${d.execution}, ${d.retrievedAt}): ${d.items.map((i) => i.title).join('; ')}`, citations: d.items.map((i) => i.source) })),
            },
            provenance: {
              source: { name: 'Frankenstein research job', upstreamId: job.id },
              retrievedAt: ctx.now().toISOString(),
              rights: { status: 'original', credit: 'Side-by-side written by Frankenstein; each finding cites its own source.' },
              sensitivity: 'personal',
              dataOrigin: habitat.dataOrigin,
              execution: 'local',
              note: RESEARCH_RUN_NOTE,
            },
          },
          { habitatId: job.habitatId, seedKey: key },
        );
      const offer = offerOnce(
        ctx.store,
        job.habitatId,
        {
          intentionId: job.intentionId,
          jobId: job.id,
          subject: `research:${job.id}`,
          changeKey: changeKey('research-done', job.id),
          question: status === 'done' ? `The research on "${cp.question}" is back: ${answered.map((d) => d.source).join(' and ')} side by side. Want to open it?` : `The research on "${cp.question}" ran out before two sources answered. Shall I try again later?`,
          reason: `You asked me to look into "${cp.question}". It ran as its own background job in this app, with ${cp.done.length} of ${cp.budget.maxCalls} calls and no model.`,
          evidenceRefs: [stored.artifact.id],
        },
        { at: ctx.now() },
      );
      const outcome = status === 'done'
        ? ({ status: 'succeeded', result: { artifactId: stored.artifact.id, invitationId: offer.invitation?.id ?? null } } as const)
        : ({ status: 'failed', error: `fewer than two sources answered (artifact ${stored.artifact.id})` } as const);
      if (!work.finish(job.id, ctx.lease, outcome)) throw new LeaseLost();
      return { status: 'finished', as: outcome.status };
    })();
  } catch (err) {
    if (err instanceof LeaseLost) return { status: 'abandoned' };
    throw err;
  }
}

/** A plain comparison, no model: what each source returned and which title words they share. */
function compare(cp: ResearchCheckpoint, answered: Done[]): string {
  const words = (d: Done) => new Set(d.items.flatMap((i) => i.title.toLowerCase().match(/\p{L}{4,}/gu) ?? []));
  const parts = answered.map((d) => `${d.source} returned ${d.items.length}`);
  const failed = cp.done.filter((d) => !d.ok).map((d) => `${d.capability} failed (${d.failure})`);
  let shared: string[] = [];
  if (answered.length >= 2) {
    const [first, ...rest] = answered.map(words);
    shared = [...first!].filter((w) => rest.every((s) => s.has(w))).slice(0, 6);
  }
  const overlap = answered.length < 2 ? '' : shared.length ? ` Both mention: ${shared.join(', ')}.` : ' They share no title words, so they may be answering different senses of the question.';
  return `${[...parts, ...failed].join('; ')}.${overlap}`;
}
