import type { FastifyPluginAsync } from 'fastify';
import { ApiPaths, IntentionAction, IntentionInput, JobStatus, ResearchAssignmentRequest } from '../../shared/contracts';
import { assignResearch } from '../work/research';

/**
 * Standing intentions and background jobs for the session's habitat. A person
 * creates intentions; background work may only call the compute/read
 * capabilities an intention allows, and never writes.
 */
const work: FastifyPluginAsync = async (app) => {
  const bad = (issues: unknown, message?: string) => ({ error: 'invalid_request', message, issues });

  app.get(ApiPaths.intentions, async (req) => ({ intentions: app.frank.store.work(req.habitatId).listIntentions() }));

  app.post(ApiPaths.intentions, async (req, reply) => {
    const parsed = IntentionInput.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(bad(parsed.error.issues));
    const i = parsed.data;
    for (const cap of i.allowedCapabilities) {
      const organ = app.frank.registry.get(cap);
      if (!organ) return reply.code(400).send(bad([], `No organ provides ${cap}.`));
      if (organ.effect !== 'compute' && organ.effect !== 'read') return reply.code(400).send(bad([], `${cap} is a ${organ.effect}: background work only reads. Writes need your approval in the conversation.`));
    }
    if (i.watch && !i.allowedCapabilities.includes(i.watch.capability)) return reply.code(400).send(bad([], `The watched capability ${i.watch.capability} must be in allowedCapabilities.`));
    if (i.trigger.kind === 'time' && !i.nextCheckAt) return reply.code(400).send(bad([], 'A time trigger needs nextCheckAt.'));
    if (Date.parse(i.expiresAt) <= app.frank.now().getTime()) return reply.code(400).send(bad([], 'expiresAt is already past.'));
    // A change trigger is looked at from now on.
    const input = i.trigger.kind === 'change' && !i.nextCheckAt ? { ...i, nextCheckAt: app.frank.now().toISOString() } : i;
    return reply.code(201).send(app.frank.store.work(req.habitatId).addIntention(req.sessionId, input));
  });

  app.get<{ Params: { intentionId: string } }>(ApiPaths.intention, async (req, reply) => {
    const i = app.frank.store.work(req.habitatId).getIntention(req.params.intentionId);
    return i ?? reply.code(404).send({ error: 'not_found' });
  });

  app.post<{ Params: { intentionId: string } }>(ApiPaths.intention, async (req, reply) => {
    const parsed = IntentionAction.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(bad(parsed.error.issues));
    const w = app.frank.store.work(req.habitatId);
    const i = w.getIntention(req.params.intentionId);
    if (!i) return reply.code(404).send({ error: 'not_found' });
    if (i.status === 'expired' || i.status === 'cancelled' || i.status === 'fulfilled') return reply.code(409).send({ error: 'not_changeable', message: `The intention is ${i.status}.` });
    const status = parsed.data.action === 'pause' ? 'paused' : parsed.data.action === 'resume' ? 'active' : 'cancelled';
    // Cancelling stops its queued and running work too; a running job loses its lease.
    if (status === 'cancelled') for (const j of w.listJobs(['queued', 'leased'])) if (j.intentionId === i.id) w.cancel(j.id);
    return w.setIntentionStatus(i.id, status);
  });

  app.get<{ Querystring: { status?: string } }>(ApiPaths.jobs, async (req, reply) => {
    const status = req.query.status ? JobStatus.safeParse(req.query.status) : undefined;
    if (status && !status.success) return reply.code(400).send(bad(status.error.issues));
    return { jobs: app.frank.store.work(req.habitatId).listJobs(status ? [status.data!] : undefined) };
  });

  app.post(ApiPaths.jobs, async (req, reply) => {
    const parsed = ResearchAssignmentRequest.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(bad(parsed.error.issues));
    const r = assignResearch(app.frank.store, app.frank.registry, req.habitatId, parsed.data);
    if (!r.ok) return reply.code(400).send(bad([], r.message));
    return reply.code(r.created ? 201 : 200).send(r.job);
  });
};

export default work;
