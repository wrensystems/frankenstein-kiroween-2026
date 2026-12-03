import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { ApiPaths, EncounterHistory } from '../../shared/contracts';

/** Replay: persisted turns and artifacts, served without any inference call. */
const encounter: FastifyPluginAsync = async (app) => {
  app.get(ApiPaths.encounter, async (req) => {
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    return EncounterHistory.parse({ habitatId: req.habitatId, turns: app.frank.store.listTurnRecords(req.habitatId, limit) });
  });

  app.get<{ Params: { turnId: string } }>(ApiPaths.turn, async (req, reply) => {
    const record = app.frank.store.getTurnRecord(req.habitatId, req.params.turnId);
    return record ?? reply.code(404).send({ error: 'not_found' });
  });

  app.get(ApiPaths.artifacts, async (req) => {
    const { kind, limit } = z.object({ kind: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    return { artifacts: app.frank.store.listArtifacts(req.habitatId, { kind, limit }) };
  });

  app.get<{ Params: { artifactId: string } }>(ApiPaths.artifact, async (req, reply) => {
    const stored = app.frank.store.getArtifact(req.habitatId, req.params.artifactId);
    return stored ?? reply.code(404).send({ error: 'not_found' });
  });
};

export default encounter;
