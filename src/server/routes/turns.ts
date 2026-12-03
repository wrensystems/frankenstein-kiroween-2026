import type { FastifyPluginAsync } from 'fastify';
import { randomUUID } from 'node:crypto';
import { ApiPaths, InferenceStep, TurnEvent, TurnRequest, type StoredArtifact, type EgressReservation, type HostContext, type InferenceItem, type Provenance } from '../../shared/contracts';
import { execute } from '../executor';

const TURN_DEADLINE_MS = 30_000;
const MAX_CALLS = 3;
const MAX_ROUNDS = 3;
const HISTORY_TURNS = 8;

/**
 * POST /api/turns streams NDJSON TurnEvents. The server derives the habitat
 * from the session, asks the provider for steps, runs proposed calls through
 * the executor, feeds results back for another round, and persists every
 * message, call and artifact before reporting completion. The turn ID is
 * durable: GET /api/turns/:turnId recovers it after a reconnect.
 */
const turns: FastifyPluginAsync = async (app) => {
  app.post(ApiPaths.turns, async (req, reply) => {
    const parsed = TurnRequest.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_turn', issues: parsed.error.issues });
    const turn = parsed.data;
    const { store, registry, provider, now } = app.frank;
    const turnId = `turn_${randomUUID()}`;
    const habitatId = req.habitatId;

    const abort = new AbortController();
    reply.raw.on('close', () => {
      if (!reply.raw.writableFinished) abort.abort(new Error('client disconnected'));
    });

    // Prior conversation, oldest first. shortcut: messages only; consent filtering arrives with cognition (005).
    const items: InferenceItem[] = store
      .listTurnRecords(habitatId, HISTORY_TURNS)
      .flatMap((t) => t.messages.map((m): InferenceItem => ({ type: 'message', role: m.role, text: m.text })));

    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    const send = (e: TurnEvent) => {
      if (!reply.raw.writableEnded) reply.raw.write(JSON.stringify(TurnEvent.parse(e)) + '\n');
    };

    store.startTurn({ id: turnId, habitatId, sessionId: req.sessionId, text: turn.text, provider: provider.info });
    send({ type: 'turn.accepted', turnId, habitatId, at: now().toISOString() });
    send({ type: 'inference', provider: provider.info });
    items.push({ type: 'message', role: 'person', text: turn.text });

    try {
      const described = await registry.describe();
      const tools = described.map((d) => ({
        name: d.name,
        title: d.title,
        description: d.description,
        effect: d.effect,
        argsSchema: d.argsSchema,
        ready: d.connection.state === 'ready',
      }));
      const host: HostContext = {
        habitatId,
        actor: { kind: 'person', id: req.sessionId },
        turnId,
        deadline: new Date(now().getTime() + TURN_DEADLINE_MS).toISOString(),
        budget: { maxCalls: MAX_CALLS },
      };
      let calls = 0;
      for (let round = 0; round < MAX_ROUNDS; round++) {
        let proposedThisRound = 0;
        // A provider that sends data off the machine needs a server-issued grant and a reserved cost cap per call.
        const input = { text: turn.text, items: [...items], evidence: [], tools, invoke: round === 0 ? turn.invoke : undefined, round };
        let egress: EgressReservation | undefined;
        if (provider.info.egress) {
          // Reserve this call's conservative maximum cost before anything leaves the machine, or refuse.
          const bound = provider.maxCost ? provider.maxCost(input) : { ok: false as const, reason: 'The provider gives no cost bound.' };
          // The global account budget is reserved in the same transaction; no account row means no egress.
          const account = provider.info.budgetAccount;
          egress = bound.ok && account ? store.reserveInference(habitatId, provider.info.id, account, bound.maxUsd, turnId) : undefined;
          if (!egress) {
            const why = !bound.ok
              ? `refused this call: ${bound.reason}`
              : !account
                ? 'names no provider account with a spending budget'
                : "is not approved for this habitat, or this call's maximum cost exceeds what is left of its ceiling or of the account's global budget";
            const text = `${provider.info.label} ${why}. Nothing was sent.`;
            store.addCreatureText(turnId, habitatId, text);
            send({ type: 'text', text });
            break;
          }
        }
        let usage: { inputTokens?: number; outputTokens?: number; costUsd?: number } = {};
        try {
        for await (const rawStep of provider.propose({ ...input, egress }, abort.signal)) {
          const step = InferenceStep.parse(rawStep);
          if (step.type === 'usage') {
            usage = { inputTokens: step.inputTokens, outputTokens: step.outputTokens, costUsd: step.costUsd };
            continue;
          }
          if (step.type === 'text') {
            store.addCreatureText(turnId, habitatId, step.text);
            items.push({ type: 'message', role: 'creature', text: step.text });
            send({ type: 'text', text: step.text });
            continue;
          }
          if (++calls > MAX_CALLS) break;
          proposedThisRound++;
          const callId = `call_${randomUUID()}`;
          // providerState stays in this turn's in-memory items only; events and the store get capability and args.
          items.push({ type: 'tool_call', callId, capability: step.capability, args: step.args, providerState: step.providerState });
          send({ type: 'tool.proposed', callId, capability: step.capability, args: step.args });
          store.startToolCall({ id: callId, turnId, habitatId, capability: step.capability, args: step.args });
          send({ type: 'tool.started', callId });
          // The call record and artifacts are stored in the executor's transaction that settles confirmed effects.
          let stored: StoredArtifact[] = [];
          const outcome = await execute(app.frank, { capability: step.capability, args: step.args }, host, abort.signal, (r) => {
            stored = store.finishToolCall({ id: callId, turnId, habitatId }, r);
          });
          if (!outcome.ok) {
            store.finishToolCall({ id: callId, turnId, habitatId }, { failure: outcome.failure });
            items.push({ type: 'tool_result', callId, capability: step.capability, ok: false, output: outcome.failure });
            send({ type: 'tool.failed', callId, failure: outcome.failure });
            continue;
          }
          const { result } = outcome;
          items.push({ type: 'tool_result', callId, capability: step.capability, ok: true, output: { content: result.content, provenance: result.provenance } });
          send({ type: 'tool.completed', callId, provenance: result.provenance });
          for (const s of stored) send({ type: 'artifact', callId, stored: s });
          const summary = describeOutcome(stored.map((s) => s.artifact.provenance), result.provenance);
          store.addCreatureText(turnId, habitatId, summary);
          send({ type: 'text', text: summary });
        }
        } finally {
          // Reported cost settles the reservation; no reported cost keeps it reserved as ambiguous.
          if (egress) store.settleInference(habitatId, egress.usageId, usage);
        }
        if (proposedThisRound === 0 || calls >= MAX_CALLS) break;
      }
      store.finishTurn(habitatId, turnId, 'completed');
      send({ type: 'turn.completed', turnId, at: now().toISOString() });
    } catch (err) {
      store.finishTurn(habitatId, turnId, 'failed');
      req.log.error({ err, turnId }, 'turn failed');
      send({ type: 'turn.failed', turnId, message: 'The turn failed on the server. Your draft is kept.' });
    } finally {
      reply.raw.end();
    }
  });

  // shortcut: stub until the streaming loop lands (C005 A2): it will abort the running turn and emit turn.cancelled.
  app.post(ApiPaths.cancelTurn, async (_req, reply) =>
    reply.code(501).send({ error: 'not_implemented', message: 'Cancelling a running turn arrives with the streaming turn loop.' }),
  );
};

/** One clause per source and execution, so a mixed live/cache result never reads as all live. */
export function describeOutcome(items: Provenance[], overall: Provenance): string {
  if (items.length === 0) {
    return [`Nothing came back from ${overall.source.name}.`, overall.note].filter(Boolean).join(' ');
  }
  const groups = new Map<string, { source: string; execution: string; asOf?: string; count: number }>();
  for (const p of items) {
    const label = p.execution === 'cache' && p.asOf ? `cache, ${p.asOf.slice(0, 10)}` : p.execution;
    const key = `${p.source.name}|${label}`;
    const g = groups.get(key) ?? { source: p.source.name, execution: label, count: 0 };
    g.count++;
    groups.set(key, g);
  }
  const parts = [...groups.values()].map((g) => `${g.count} from ${g.source} (${g.execution})`);
  return [`${parts.join('; ')}.`, overall.note].filter(Boolean).join(' ');
}

export default turns;
