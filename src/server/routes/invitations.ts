import type { FastifyPluginAsync } from 'fastify';
import { ApiPaths, InvitationAction, InvitationList, QuietHours } from '../../shared/contracts';
import { visibleInvitations } from '../work/invite';

/** Invitations offered by background work, and the habitat's quiet hours. */
const invitations: FastifyPluginAsync = async (app) => {
  app.get<{ Querystring: { asked?: string } }>(ApiPaths.invitations, async (req) =>
    InvitationList.parse(visibleInvitations(app.frank.store, req.habitatId, app.frank.now(), req.query.asked === '1')),
  );

  app.post<{ Params: { invitationId: string } }>(ApiPaths.invitation, async (req, reply) => {
    const parsed = InvitationAction.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request', issues: parsed.error.issues });
    const w = app.frank.store.work(req.habitatId);
    if (!w.getInvitation(req.params.invitationId)) return reply.code(404).send({ error: 'not_found' });
    const a = parsed.data;
    const status = a.action === 'dismiss' ? 'dismissed' : a.action === 'snooze' ? 'snoozed' : a.action === 'accept' ? 'accepted' : a.action === 'reopen' ? 'pending' : 'shown';
    return w.setInvitationStatus(req.params.invitationId, status, a.action === 'snooze' ? a.until : undefined);
  });

  app.get(ApiPaths.quietHours, async (req) => app.frank.store.work(req.habitatId).getQuietHours() ?? null);

  app.put(ApiPaths.quietHours, async (req, reply) => {
    if (req.body === null) {
      app.frank.store.work(req.habitatId).setQuietHours(null);
      return null;
    }
    const parsed = QuietHours.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request', issues: parsed.error.issues });
    app.frank.store.work(req.habitatId).setQuietHours(parsed.data);
    return parsed.data;
  });
};

export default invitations;
