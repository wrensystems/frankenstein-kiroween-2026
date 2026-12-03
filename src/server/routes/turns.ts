import type { FastifyPluginAsync } from 'fastify';
import { randomUUID } from 'node:crypto';
import { ApiPaths, InferenceStep, TurnEvent, TurnRequest, type HostContext, type InferenceItem } from '../../shared/contracts';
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
        for await (const rawStep of provider.propose(
          { text: turn.text, items: [...items], evidence: [], tools, invoke: round === 0 ? turn.invoke : undefined, round },
          abort.signal,
        )) {
          const step = InferenceStep.parse(rawStep);
          if (step.type === 'usage') continue; // shortcut: spend settlement arrives with live qualification.
          if (step.type === 'text') {
            store.addCreatureText(turnId, habitatId, step.text);
            items.push({ type: 'message', role: 'creature', text: step.text });
            send({ type: 'text', text: step.text });
            continue;
          }
          if (++calls > MAX_CALLS) break;
          proposedThisRound++;
          const callId = `call_${randomUUID()}`;
          items.push({ type: 'tool_call', callId, capability: step.capability, args: step.args });
          send({ type: 'tool.proposed', callId, capability: step.capability, args: step.args });
          store.startToolCall({ id: callId, turnId, habitatId, capability: step.capability, args: step.args });
          send({ type: 'tool.started', callId });
          const outcome = await execute(app.frank, { capability: step.capability, args: step.args }, host, abort.signal);
          if (!outcome.ok) {
            store.finishToolCall({ id: callId, turnId, habitatId }, { failure: outcome.failure });
            items.push({ type: 'tool_result', callId, capability: step.capability, ok: false, output: outcome.failure });
            send({ type: 'tool.failed', callId, failure: outcome.failure });
            continue;
          }
          const { result } = outcome;
          const stored = store.finishToolCall({ id: callId, turnId, habitatId }, result);
          items.push({ type: 'tool_result', callId, capability: step.capability, ok: true, output: { content: result.content, provenance: result.provenance } });
          send({ type: 'tool.completed', callId, provenance: result.provenance });
          for (const s of stored) send({ type: 'artifact', callId, stored: s });
          const summary = describeOutcome(stored.length, result.provenance.source.name, result.provenance.execution, result.provenance.note);
          store.addCreatureText(turnId, habitatId, summary);
          send({ type: 'text', text: summary });
        }
        if (proposedThisRound === 0 || calls >= MAX_CALLS) break;
      }
      store.finishTurn(turnId, 'completed');
      send({ type: 'turn.completed', turnId, at: now().toISOString() });
    } catch (err) {
      store.finishTurn(turnId, 'failed');
      req.log.error({ err, turnId }, 'turn failed');
      send({ type: 'turn.failed', turnId, message: 'The turn failed on the server. Your draft is kept.' });
    } finally {
      reply.raw.end();
    }
  });
};

function describeOutcome(count: number, source: string, execution: string, note?: string): string {
  const what = count === 0 ? `Nothing came back from ${source}.` : `${count} result${count === 1 ? '' : 's'} from ${source} (${execution}).`;
  return note ? `${what} ${note}` : what;
}

export default turns;
