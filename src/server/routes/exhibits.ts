import type { FastifyPluginAsync } from 'fastify';
import { ApiPaths, ExhibitList, ExhibitSaveRequest } from '../../shared/contracts';

/** Save and reopen sourced exhibits. Items are copied from the habitat's own stored image artifacts. */
const exhibits: FastifyPluginAsync = async (app) => {
  app.post(ApiPaths.exhibits, async (req, reply) => {
    const parsed = ExhibitSaveRequest.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_exhibit', issues: parsed.error.issues });
    const out = app.frank.store.saveExhibit(req.habitatId, parsed.data);
    if ('missing' in out) {
      return reply.code(422).send({ error: 'unknown_items', message: `Not image artifacts of this habitat: ${out.missing.join(', ')}` });
    }
    return reply.code(201).send(out.stored);
  });

  app.get(ApiPaths.exhibits, async (req) =>
    ExhibitList.parse({ exhibits: app.frank.store.listArtifacts(req.habitatId, { kind: 'exhibit', limit: 100 }) }),
  );

  app.get<{ Params: { artifactId: string } }>(ApiPaths.exhibit, async (req, reply) => {
    const stored = app.frank.store.getArtifact(req.habitatId, req.params.artifactId);
    if (!stored || stored.artifact.kind !== 'exhibit') return reply.code(404).send({ error: 'not_found' });
    return stored;
  });
};

export default exhibits;
