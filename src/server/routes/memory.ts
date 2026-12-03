import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import { ApiPaths, ClaimAction, ClaimDetail, ClaimInput, ClaimStatus, RetrievalQuery, type ClaimRecord, type RetrievalWhy } from '../../shared/contracts';
import { assertClaimHonest, createRecall, knownAs } from '../memory';

const ListQuery = z.object({
  status: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(',') : undefined))
    .pipe(z.array(ClaimStatus).optional()),
  domain: z.string().optional(),
});

/** Claims a person can see, correct and take back. Habitat and author come from the session, never from the body. */
const memory: FastifyPluginAsync = async (app) => {
  const { store } = app.frank;
  const now = () => app.frank.now();
  const recall = app.frank.recall ?? createRecall(store, now);

  const missing = (reply: FastifyReply) => reply.code(404).send({ error: 'not_found', message: 'No such claim in this habitat.' });
  const refused = (reply: FastifyReply, err: unknown) => reply.code(409).send({ error: 'claim_conflict', message: err instanceof Error ? err.message : String(err) });

  /** The claim, its links and one hop of linked claims. */
  const detail = (habitatId: string, claim: ClaimRecord) => {
    const mem = store.memory(habitatId);
    const links = mem.links([claim.id]);
    const linked = [...new Set(links.map((l) => (l.fromClaimId === claim.id ? l.toClaimId : l.fromClaimId)))].flatMap((id) => mem.get(id) ?? []);
    return ClaimDetail.parse({ claim, links, linked });
  };

  app.post(ApiPaths.recall, async (req, reply) => {
    const q = RetrievalQuery.safeParse(req.body);
    if (!q.success) return reply.code(400).send({ error: 'invalid_query', issues: q.error.issues });
    return recall.retrieve(req.habitatId, q.data);
  });

  app.get(ApiPaths.claims, async (req, reply) => {
    const q = ListQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: 'invalid_query', issues: q.error.issues });
    return { claims: store.memory(req.habitatId).list({ status: q.data.status, domain: q.data.domain, limit: 200 }) };
  });

  // The person remembers something new. It is always their own report; the session says who they are.
  app.post(ApiPaths.claims, async (req, reply) => {
    const parsed = ClaimInput.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_claim', issues: parsed.error.issues });
    if (parsed.data.observationClass !== 'user_report') {
      return reply.code(422).send({ error: 'not_a_user_report', message: 'Only what the person says is saved here. A guess or a tool result is stored with the class that matches how it is known.' });
    }
    const input: ClaimInput = { ...parsed.data, author: { kind: 'person', id: req.sessionId }, dataOrigin: store.getHabitat(req.habitatId)?.dataOrigin ?? parsed.data.dataOrigin };
    assertClaimHonest(input);
    return reply.code(201).send(store.memory(req.habitatId).add(input));
  });

  // Inspect a claim. With ?q=<words> the answer to "Why did you bring that up?" is the retrieval's own reason for those words.
  app.get<{ Params: { claimId: string }; Querystring: { q?: string } }>(ApiPaths.claim, async (req, reply) => {
    const claim = store.memory(req.habitatId).get(req.params.claimId);
    if (!claim) return missing(reply);
    const found = req.query.q?.trim() ? await recall.retrieve(req.habitatId, { text: req.query.q, limit: 50 }) : undefined;
    const hit = found?.claims.find((c) => c.claim.id === claim.id);
    const why: RetrievalWhy = hit?.why ?? {
      reason: 'text_match',
      matchedTerms: [],
      explanation: found ? `It did not come up for "${req.query.q}". ${claim.status === 'active' ? knownAs(claim) : `It is ${claim.status}.`}` : claim.status === 'forgotten' ? 'Forgotten: the content is gone.' : knownAs(claim),
    };
    return { ...detail(req.habitatId, claim), why };
  });

  app.post<{ Params: { claimId: string } }>(ApiPaths.claimAction, async (req, reply) => {
    const action = ClaimAction.safeParse(req.body);
    if (!action.success) return reply.code(400).send({ error: 'invalid_action', issues: action.error.issues });
    const mem = store.memory(req.habitatId);
    const claim = mem.get(req.params.claimId);
    if (!claim) return missing(reply);
    try {
      const a = action.data;
      switch (a.action) {
        case 'remember':
          return detail(req.habitatId, mem.setFlags(claim.id, { consentFutureUse: true }));
        case 'exclude_from_model':
          return detail(req.habitatId, mem.setFlags(claim.id, { excludedFromModel: true }));
        case 'include_in_model':
          return detail(req.habitatId, mem.setFlags(claim.id, { excludedFromModel: false }));
        case 'withdraw':
          return detail(req.habitatId, mem.setStatus(claim.id, 'withdrawn', a.reason));
        case 'forget':
          return detail(req.habitatId, mem.setStatus(claim.id, 'forgotten'));
        case 'correct': {
          // The person's new words replace the old claim; the old one is kept as superseded and linked.
          const input: ClaimInput = {
            text: a.text,
            source: { kind: 'claim', id: claim.id, quote: a.text },
            author: { kind: 'person', id: req.sessionId },
            observationClass: 'user_report',
            domain: claim.domain,
            effective: claim.effective,
            dataOrigin: claim.dataOrigin,
            sensitivity: claim.sensitivity,
            consentFutureUse: true,
            excludedFromModel: claim.excludedFromModel,
          };
          assertClaimHonest(input);
          return detail(req.habitatId, mem.supersede(claim.id, input, 'corrected by the person').claim);
        }
      }
    } catch (err) {
      return refused(reply, err);
    }
  });
};

export default memory;
