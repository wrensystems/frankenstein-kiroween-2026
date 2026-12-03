import type { FastifyPluginAsync } from 'fastify';
import { ApiPaths, ResetResponse, SelectHabitatRequest, SessionInfo } from '../../shared/contracts';
import { habitatFixtures, resetHabitat } from '../seed';

const session: FastifyPluginAsync = async (app) => {
  const info = async (habitatId: string) => {
    const { store, registry, provider } = app.frank;
    const stored = store.getHabitat(habitatId);
    if (!stored) return undefined;
    const habitat = { ...stored, place: habitatFixtures().find((f) => f.id === habitatId)?.place };
    return SessionInfo.parse({ habitat, habitats: store.listHabitats(), provider: provider.info, organs: await registry.describe() });
  };

  app.get(ApiPaths.health, async () => ({ ok: true }));

  app.get(ApiPaths.session, async (req, reply) => {
    const body = await info(req.habitatId);
    return body ?? reply.code(500).send({ error: 'habitat_missing' });
  });

  app.post(ApiPaths.selectHabitat, async (req, reply) => {
    const parsed = SelectHabitatRequest.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request', issues: parsed.error.issues });
    const { store } = app.frank;
    // Only seeded synthetic habitats can be selected; the ID grants nothing else.
    const habitat = store.getHabitat(parsed.data.habitatId);
    if (!habitat || habitat.dataOrigin !== 'fictional') return reply.code(404).send({ error: 'not_found' });
    store.setSessionHabitat(req.sessionId, habitat.id);
    return info(habitat.id);
  });

  app.post(ApiPaths.resetHabitat, async (req, reply) => {
    const { store } = app.frank;
    const habitat = store.getHabitat(req.habitatId);
    if (!habitat || habitat.dataOrigin !== 'fictional') return reply.code(403).send({ error: 'reset_only_synthetic' });
    const removed = resetHabitat(store, habitat.id);
    if (!removed) return reply.code(404).send({ error: 'not_found' });
    return ResetResponse.parse({ habitat, removed });
  });
};

export default session;
