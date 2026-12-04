import type { FastifyPluginAsync } from 'fastify';
import { ApiPaths, ApprovalPreviewRequest, InferenceGrantRequest, InferenceUsageRecord, ReleaseUsageRequest } from '../../shared/contracts';
import { isLoopbackHost } from '../app';
import { plainIssues } from '../../shared/plain';
import { requiresApproval, resolveTarget } from '../executor';
import { payloadFingerprint } from '../fingerprint';

const APPROVAL_TTL_MS = 10 * 60_000;

/**
 * Preview -> approve for writes and delegations, and egress grants for live
 * inference. Only these person-facing routes create authority; the turn loop,
 * providers and tool results cannot. Actor = this session.
 */
const approvals: FastifyPluginAsync = async (app) => {
  app.post(ApiPaths.approvals, async (req, reply) => {
    const parsed = ApprovalPreviewRequest.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request', issues: parsed.error.issues });
    const organ = app.frank.registry.get(parsed.data.capability);
    if (!organ) return reply.code(404).send({ error: 'unknown_capability' });
    if (!requiresApproval(organ.effect)) return reply.code(400).send({ error: 'no_approval_needed', message: `${organ.name} is a ${organ.effect}.` });
    const args = organ.args.safeParse(parsed.data.args);
    if (!args.success) return reply.code(400).send({ error: 'invalid_arguments', message: plainIssues(args.error.issues), issues: args.error.issues });
    const target = resolveTarget(organ, args.data);
    if (!target.ok) return reply.code(403).send({ error: 'target_not_allowed', message: target.message });
    const record = app.frank.store.createApproval({
      habitatId: req.habitatId,
      actorId: req.sessionId,
      capability: organ.name,
      effect: organ.effect,
      target: target.target,
      payload: args.data,
      payloadFingerprint: payloadFingerprint(organ.name, target.target, args.data),
      ttlMs: APPROVAL_TTL_MS,
    });
    return reply.code(201).send(record);
  });

  app.get<{ Params: { approvalId: string } }>(ApiPaths.approval, async (req, reply) => {
    const r = app.frank.store.getApproval(req.habitatId, req.sessionId, req.params.approvalId);
    return r ?? reply.code(404).send({ error: 'not_found' });
  });

  app.post<{ Params: { approvalId: string } }>(ApiPaths.approve, async (req, reply) => {
    const r = app.frank.store.approve(req.habitatId, req.sessionId, req.params.approvalId);
    return r ?? reply.code(409).send({ error: 'not_approvable', message: 'Only your own pending, unexpired preview can be approved.' });
  });

  app.get(ApiPaths.inferenceGrants, async (req) => ({ grants: app.frank.store.listInferenceGrants(req.habitatId) }));

  // The account-wide spending row (all habitats). shortcut: with a provider that names no account
  // (the fixture) this shows the only seeded account, openai; take ?account when there are several.
  app.get(ApiPaths.inferenceBudget, async (_req, reply) => {
    const budget = app.frank.store.providerBudget(app.frank.provider.info.budgetAccount ?? 'openai');
    return budget ?? reply.code(404).send({ error: 'not_found', message: 'No spending budget for this provider account.' });
  });

  app.get<{ Querystring: { status?: string } }>(ApiPaths.inferenceUsage, async (req, reply) => {
    const status = InferenceUsageRecord.shape.status.optional().safeParse(req.query.status || undefined);
    if (!status.success) return reply.code(400).send({ error: 'invalid_query' });
    return { usage: app.frank.store.listInferenceUsage(req.habitatId, status.data) };
  });

  // A person releases one ambiguous hold after checking the provider's own usage page. Local only:
  // refused in hosted mode and on a non-loopback Host; the app's origin checks already refuse cross-site
  // requests. The model and tools have no route here, and nothing calls it automatically.
  app.post<{ Params: { usageId: string } }>(ApiPaths.releaseUsage, async (req, reply) => {
    const host = (() => {
      try {
        return new URL(`http://${req.headers.host ?? ''}`).hostname;
      } catch {
        return '';
      }
    })();
    if (process.env.FRANKENSTEIN_HOSTED === '1' || !isLoopbackHost(host)) {
      return reply.code(403).send({ error: 'local_only', message: 'Held spend can only be released on this computer.' });
    }
    const parsed = ReleaseUsageRequest.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'confirm_required', message: 'Confirm that you checked the provider usage and nothing was charged.' });
    const released = app.frank.store.releaseInferenceUsage(req.habitatId, req.params.usageId, req.sessionId);
    if (!released) return reply.code(409).send({ error: 'not_ambiguous', message: 'Only a held call of this habitat with no reported usage can be released.' });
    req.log.info({ usageId: released.id, releasedBy: req.sessionId, reservedUsd: released.reservedUsd }, 'a person released a held inference reservation');
    return released;
  });

  app.post(ApiPaths.inferenceGrants, async (req, reply) => {
    const parsed = InferenceGrantRequest.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request', issues: parsed.error.issues });
    const grant = app.frank.store.createInferenceGrant({ habitatId: req.habitatId, actorId: req.sessionId, ...parsed.data });
    return reply.code(201).send(grant);
  });
};

export default approvals;
