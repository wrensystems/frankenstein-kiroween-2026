import type { FastifyPluginAsync } from 'fastify';
import { SessionInfo } from '../../shared/contracts';

const session: FastifyPluginAsync = async (app) => {
  app.get('/api/health', async () => ({ ok: true }));

  app.get('/api/session', async (req, reply) => {
    const { store, registry, provider } = app.frank;
    const habitat = store.getHabitat(req.habitatId);
    if (!habitat) return reply.code(500).send({ error: 'habitat_missing' });
    return SessionInfo.parse({ habitat, habitats: store.listHabitats(), provider: provider.info, organs: await registry.describe() });
  });

  app.get('/api/artifacts', async (req) => ({ artifacts: app.frank.store.listArtifacts(req.habitatId) }));
};

export default session;
