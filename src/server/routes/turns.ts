import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import {
  ApiPaths,
  InferenceStep,
  MEDIA_LIMITS,
  MediaPayload,
  TurnEvent,
  TurnRequest,
  type EgressReservation,
  type HostContext,
  type InferenceInput,
  type InferenceItem,
  type Provenance,
  type RetrievalResult,
  type StoredArtifact,
  type ToolDescription,
  type TurnRecord,
} from '../../shared/contracts';
import { execute, requiresApproval, resolveTarget } from '../executor';
import { payloadFingerprint } from '../fingerprint';
import { ProviderError, usageAfterFailure } from '../inference/openai-responses';
import { sniff } from '../media/sniff';

/** Per tool call: the host deadline the executor enforces. */
const TOOL_DEADLINE_MS = 30_000;
/** Tool calls per turn, provider rounds per turn, and retries of a provider call that produced nothing. */
const MAX_CALLS = 4;
const MAX_ROUNDS = 4;
const MAX_PROVIDER_RETRIES = 1;
const HISTORY_TURNS = 8;
const RECALL_LIMIT = 8;
const APPROVAL_TTL_MS = 10 * 60_000;
const MEDIA_REF = /^\/api\/media\/[A-Za-z0-9_-]{1,100}$/;

class TurnCancelled extends Error {}

/**
 * POST /api/turns streams NDJSON TurnEvents. The server derives the habitat
 * from the session, resolves selected pictures inside it, recalls authorized
 * notes before every provider call, reserves each call's maximum cost against
 * the habitat's grant and the global provider budget, streams text deltas,
 * runs read/compute calls through the executor and feeds results back for
 * another bounded round. A write or delegation proposed by the model becomes
 * an approval preview (approval.required) and never runs here. Every whole
 * message, call and artifact is persisted before the turn completes; a
 * cancelled turn keeps no half-written message. GET /api/turns/:turnId
 * recovers the turn after a reconnect.
 */
const turns: FastifyPluginAsync = async (app) => {
  /** Turns running in this process, so POST /api/turns/:turnId/cancel can stop them. */
  const running = new Map<string, { abort: AbortController; habitatId: string }>();
  /** Turn IDs each session started in this process, newest last: the only turns an egress provider may see again. */
  const sessionTurns = new Map<string, string[]>();

  app.post(ApiPaths.turns, async (req, reply) => {
    const parsed = TurnRequest.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_turn', issues: parsed.error.issues });
    const turn = parsed.data;
    const { store, registry, provider, now } = app.frank;
    const habitatId = req.habitatId;

    // Pictures are resolved before anything starts: another habitat's media looks exactly like missing media.
    const images = await resolveImages(app, req, turn.mediaIds);
    if (!images.ok) return reply.code(400).send({ error: 'media_unavailable', message: images.message });
    const canSee = provider.info.modalities.includes('image');

    const turnId = `turn_${randomUUID()}`;
    const abort = new AbortController();
    running.set(turnId, { abort, habitatId });
    reply.raw.on('close', () => {
      if (!reply.raw.writableFinished) abort.abort(new TurnCancelled('The connection closed.'));
    });

    // Prior conversation, oldest first (read before this turn is recorded), filtered for egress by replayHistory.
    const items: InferenceItem[] = replayHistory(app, habitatId, sessionTurns.get(req.sessionId));
    const own = sessionTurns.get(req.sessionId) ?? [];
    own.push(turnId);
    sessionTurns.set(req.sessionId, own.slice(-HISTORY_TURNS));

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

    /** The creature's message in progress: streamed as deltas, persisted only when whole. */
    let draft = '';
    const say = (text: string) => {
      store.addCreatureText(turnId, habitatId, text);
      items.push({ type: 'message', role: 'creature', text });
      send({ type: 'text', text });
    };
    const flush = () => {
      const text = draft.trim();
      draft = '';
      if (text) say(text);
    };
    const checkCancelled = () => {
      if (abort.signal.aborted) throw abort.signal.reason instanceof TurnCancelled ? abort.signal.reason : new TurnCancelled('Stopped.');
    };

    try {
      if (images.items.length) {
        if (canSee) items.push(...images.items);
        else say(`${provider.info.label} cannot look at pictures, so I did not send yours.`);
      }
      const tools = await offeredTools(app);
      let calls = 0;
      let breached = false;
      let turnGrantId: string | undefined;
      for (let round = 0; round < MAX_ROUNDS; round++) {
        let proposedThisRound = 0;
        let stop = false;
        for (let attempt = 0; ; attempt++) {
          checkCancelled();
          const recall = await recallForProvider(app, habitatId, turn.text, provider.info.egress);
          if (recall.sent.length) req.log.info({ turnId, round, claimIds: recall.sent, withheld: recall.withheld }, 'recalled claims sent to the provider');
          const input: Omit<InferenceInput, 'egress'> = {
            text: turn.text,
            items: [...items],
            evidence: recall.evidence,
            tools,
            invoke: round === 0 ? turn.invoke : undefined,
            round,
          };
          let egress: EgressReservation | undefined;
          if (provider.info.egress) {
            const reserved = reserve(app, habitatId, turnId, input, turnGrantId);
            if (!reserved.ok) {
              say(reserved.refusal);
              stop = true;
              break;
            }
            egress = reserved.egress;
            // Later calls of this turn charge the same grant while it has room.
            turnGrantId = egress.grantId;
          }
          let usage: { inputTokens?: number; outputTokens?: number; costUsd?: number } = {};
          let produced = false;
          try {
            for await (const rawStep of provider.propose({ ...input, egress }, abort.signal)) {
              const step = InferenceStep.parse(rawStep);
              // Usage the provider already delivered settles even when the turn was just cancelled.
              if (step.type === 'usage') {
                usage = { inputTokens: step.inputTokens, outputTokens: step.outputTokens, costUsd: step.costUsd };
                continue;
              }
              checkCancelled();
              produced = true;
              if (step.type === 'text') {
                draft += step.text;
                send({ type: 'text.delta', delta: step.text });
                continue;
              }
              flush();
              if (++calls > MAX_CALLS) {
                stop = true;
                break;
              }
              proposedThisRound++;
              await runCall(step, round === 0 ? turn.invoke : undefined);
            }
          } catch (err) {
            // A refusal before any model work cost nothing: settle it at zero instead of holding it.
            usage = usageAfterFailure(err) ?? usage;
            const retry = !abort.signal.aborted && !produced && err instanceof ProviderError && err.retryable && attempt < MAX_PROVIDER_RETRIES;
            if (!retry) throw err;
            req.log.warn({ turnId, round, attempt }, 'provider call produced nothing; retrying once with a new reservation');
            continue;
          } finally {
            // Reported cost settles the reservation; no reported cost keeps it reserved as ambiguous.
            // A charge above its reservation exhausts the account ledger: no further call this turn.
            if (egress && store.settleInference(habitatId, egress.usageId, usage).breach) stop = breached = true;
          }
          break;
        }
        checkCancelled();
        flush();
        if (breached) say('The model reported a cost above what was reserved for it, so live calls are paused until someone reviews the spending ledger.');
        if (stop || proposedThisRound === 0 || calls >= MAX_CALLS) break;
      }
      store.finishTurn(habitatId, turnId, 'completed');
      send({ type: 'turn.completed', turnId, at: now().toISOString() });
    } catch (err) {
      if (abort.signal.aborted) {
        // The unfinished message is dropped, not persisted.
        draft = '';
        store.finishTurn(habitatId, turnId, 'cancelled');
        const reason = abort.signal.reason instanceof TurnCancelled ? abort.signal.reason.message : 'Stopped.';
        send({ type: 'turn.cancelled', turnId, at: now().toISOString(), reason });
      } else {
        store.finishTurn(habitatId, turnId, 'failed');
        req.log.error({ err: err instanceof ProviderError ? err.message : err, turnId }, 'turn failed');
        const why = err instanceof ProviderError ? `${err.message} ` : '';
        send({ type: 'turn.failed', turnId, message: `${why}The turn failed on the server. Your draft is kept.` });
      }
    } finally {
      running.delete(turnId);
      reply.raw.end();
    }

    /** Run one proposed call: reads and computes through the executor, writes and delegations as approval previews. */
    async function runCall(step: Extract<InferenceStep, { type: 'tool_call' }>, invoke: { capability: string; args: unknown } | undefined) {
      const callId = `call_${randomUUID()}`;
      items.push({ type: 'tool_call', callId, capability: step.capability, args: step.args, providerState: step.providerState });
      send({ type: 'tool.proposed', callId, capability: step.capability, args: step.args });
      store.startToolCall({ id: callId, turnId, habitatId, capability: step.capability, args: step.args });
      const organ = registry.get(step.capability);
      // Only the person's own control (pressed after approving its preview) may reach a write; the model's proposal never does.
      const pressed = !!invoke && invoke.capability === step.capability && JSON.stringify(invoke.args) === JSON.stringify(step.args);
      if (organ && requiresApproval(organ.effect) && !pressed) {
        const preview = propose(organ, step.args);
        const failure = preview.ok
          ? { state: 'permission_missing' as const, message: `Waiting for your approval of this exact ${organ.effect}. Nothing was sent.`, nextStep: 'Approve the preview to run it.' }
          : { state: preview.state, message: preview.message };
        store.finishToolCall({ id: callId, turnId, habitatId }, { failure });
        if (preview.ok) send({ type: 'approval.required', callId, approval: preview.record });
        else send({ type: 'tool.failed', callId, failure });
        items.push({
          type: 'tool_result',
          callId,
          capability: step.capability,
          ok: false,
          output: preview.ok ? { status: 'awaiting_approval', approvalId: preview.record.id, message: failure.message } : failure,
        });
        return;
      }
      send({ type: 'tool.started', callId });
      const host: HostContext = {
        habitatId,
        actor: { kind: 'person', id: req.sessionId },
        turnId,
        deadline: new Date(now().getTime() + TOOL_DEADLINE_MS).toISOString(),
        budget: { maxCalls: MAX_CALLS },
      };
      // The call record and artifacts are stored in the executor's transaction that settles confirmed effects.
      let stored: StoredArtifact[] = [];
      const outcome = await execute(app.frank, { capability: step.capability, args: step.args }, host, abort.signal, (r) => {
        stored = store.finishToolCall({ id: callId, turnId, habitatId }, r);
      });
      if (!outcome.ok) {
        // The call row is always closed, also when the turn was cancelled while it ran.
        store.finishToolCall({ id: callId, turnId, habitatId }, { failure: outcome.failure });
        checkCancelled();
        items.push({ type: 'tool_result', callId, capability: step.capability, ok: false, output: outcome.failure });
        send({ type: 'tool.failed', callId, failure: outcome.failure });
        return;
      }
      const { result } = outcome;
      checkCancelled();
      items.push({ type: 'tool_result', callId, capability: step.capability, ok: true, output: { content: result.content, provenance: result.provenance } });
      send({ type: 'tool.completed', callId, provenance: result.provenance });
      for (const s of stored) send({ type: 'artifact', callId, stored: s });
      say(describeOutcome(stored.map((s) => s.artifact.provenance), result.provenance));
    }

    /** A pending preview bound to this session, habitat, target and payload. It grants nothing until the person approves it. */
    function propose(organ: NonNullable<ReturnType<typeof registry.get>>, rawArgs: unknown) {
      const args = organ.args.safeParse(rawArgs);
      if (!args.success) return { ok: false as const, state: 'invalid_arguments' as const, message: `${organ.title} got arguments it cannot use.` };
      const target = resolveTarget(organ, args.data);
      if (!target.ok) return { ok: false as const, state: 'permission_missing' as const, message: target.message };
      const record = store.createApproval({
        habitatId,
        actorId: req.sessionId,
        capability: organ.name,
        effect: organ.effect,
        target: target.target,
        payload: args.data,
        payloadFingerprint: payloadFingerprint(organ.name, target.target, args.data),
        ttlMs: APPROVAL_TTL_MS,
      });
      return { ok: true as const, record };
    }
  });

  app.post<{ Params: { turnId: string } }>(ApiPaths.cancelTurn, async (req, reply) => {
    const r = running.get(req.params.turnId);
    if (!r || r.habitatId !== req.habitatId) {
      const record = app.frank.store.getTurnRecord(req.habitatId, req.params.turnId);
      if (!record) return reply.code(404).send({ error: 'not_found' });
      return reply.code(409).send({ error: 'not_running', message: `This turn is already ${record.status}.` });
    }
    r.abort.abort(new TurnCancelled('You stopped it.'));
    return reply.code(202).send({ turnId: req.params.turnId });
  });
};

/**
 * Earlier messages to replay. A provider that keeps data on the machine gets
 * the habitat's last few turns. An egress provider gets only turns this
 * session started in this process, and only messages newer than the habitat's
 * latest forget, withdraw or exclude-from-model action: an old message may
 * quote a claim the person has since taken back, and whole messages cannot be
 * filtered claim by claim.
 */
export function replayHistory(app: FastifyInstance, habitatId: string, ownTurnIds: readonly string[] | undefined): InferenceItem[] {
  const { store, provider } = app.frank;
  const toItems = (t: TurnRecord, keep: (m: TurnRecord['messages'][number]) => boolean = () => true) =>
    t.messages.filter(keep).map((m): InferenceItem => ({ type: 'message', role: m.role, text: m.text }));
  const recent = store.listTurnRecords(habitatId, HISTORY_TURNS);
  if (!provider.info.egress) return recent.flatMap((t) => toItems(t));
  const own = new Set(ownTurnIds ?? []);
  if (own.size === 0) return [];
  const cutoff = latestRestriction(store, habitatId);
  return recent.filter((t) => own.has(t.id)).flatMap((t) => toItems(t, (m) => cutoff === undefined || m.at > cutoff));
}

/**
 * When this habitat last restricted a claim: forgotten, withdrawn or excluded
 * from model use (updatedAt moves with each of those actions). shortcut: reads
 * every claim row per turn; add an indexed store query if habitats grow large.
 */
function latestRestriction(store: FastifyInstance['frank']['store'], habitatId: string): string | undefined {
  let latest: string | undefined;
  for (const c of store.memory(habitatId).list({ limit: Number.MAX_SAFE_INTEGER })) {
    if ((c.status === 'forgotten' || c.status === 'withdrawn' || c.excludedFromModel) && (!latest || c.updatedAt > latest)) latest = c.updatedAt;
  }
  return latest;
}

/** Ready organs only, with their effect, so the model can tell a lookup from a write. Chosen by readiness, never by words. */
async function offeredTools(app: FastifyInstance): Promise<ToolDescription[]> {
  return (await app.frank.registry.describe())
    .filter((d) => d.connection.state === 'ready')
    .map((d) => ({ name: d.name, title: d.title, description: d.description, effect: d.effect, argsSchema: d.argsSchema, ready: true }));
}

/**
 * Recall before a provider call. Only active claims the person allowed for
 * future use and did not exclude from model use are sent, whatever the recall
 * service returned. Returns the IDs sent and how many were withheld.
 */
export async function recallForProvider(app: FastifyInstance, habitatId: string, text: string, forProvider: boolean) {
  const recall = app.frank.recall;
  if (!recall) return { evidence: [], sent: [] as string[], withheld: 0 };
  let result: RetrievalResult;
  try {
    result = await recall.retrieve(habitatId, { text: text.slice(0, 4000), forProvider, limit: RECALL_LIMIT });
  } catch {
    return { evidence: [], sent: [] as string[], withheld: 0 };
  }
  const allowed = result.claims.filter(
    (r) => r.claim.habitatId === habitatId && r.claim.status === 'active' && r.claim.consentFutureUse && !r.claim.excludedFromModel && r.claim.text.trim(),
  );
  const evidence = allowed.map((r) => ({
    id: r.claim.id,
    text: `${r.claim.text} (${r.claim.observationClass.replace(/_/g, ' ')}, ${r.claim.domain}, noted ${r.claim.createdAt.slice(0, 10)}${r.claim.uncertainty !== 'low' ? `, ${r.claim.uncertainty} uncertainty` : ''})`,
  }));
  return { evidence, sent: allowed.map((r) => r.claim.id), withheld: result.claims.length - allowed.length + result.withheld.length };
}

/** Reserve the call's maximum cost against the grant and the global budget, or return the refusal to say. */
function reserve(
  app: FastifyInstance,
  habitatId: string,
  turnId: string,
  input: Omit<InferenceInput, 'egress'>,
  grantId?: string,
): { ok: true; egress: EgressReservation } | { ok: false; refusal: string } {
  const { store, provider } = app.frank;
  const refuse = (refusal: string) => ({ ok: false as const, refusal });
  const bound = provider.maxCost ? provider.maxCost(input) : { ok: false as const, reason: 'The provider gives no cost bound.' };
  const account = provider.info.budgetAccount;
  if (!bound.ok) return refuse(`${provider.info.label} refused this call: ${bound.reason} Nothing was sent.`);
  if (!account) return refuse(`${provider.info.label} names no provider account with a spending budget. Nothing was sent.`);
  const egress = store.reserveInference(habitatId, provider.info.id, account, bound.maxUsd, turnId, grantId);
  if (egress) return { ok: true, egress };
  const budget = store.providerBudget(account);
  if (budget?.exhausted) return refuse(`Live calls on the shared ${account} budget are paused: a charge exceeded its reservation and needs review. Nothing was sent.`);
  const left = budget ? budget.maxUsd - budget.reservedUsd - budget.spentUsd : 0;
  if (left < bound.maxUsd) {
    return refuse(`The shared ${account} budget has US$${Math.max(0, left).toFixed(4)} left, less than this call's maximum of US$${bound.maxUsd.toFixed(4)}. Nothing was sent.`);
  }
  return refuse(`${provider.info.label} is not approved for this habitat, or this call's maximum cost exceeds what is left of its grant (US$${bound.maxUsd.toFixed(4)}). Nothing was sent.`);
}

type Resolved = { ok: true; items: Extract<InferenceItem, { type: 'image' }>[] } | { ok: false; message: string };

/**
 * Resolve selected media artifact IDs inside the session's habitat: kind media,
 * a still of an accepted type and size, still held by the media route. The
 * bytes come through that route with this request's own session, so its
 * habitat check applies twice. shortcut: in-process inject; switch to a media
 * store seam if the media lane adds one.
 */
async function resolveImages(app: FastifyInstance, req: FastifyRequest, mediaIds: string[]): Promise<Resolved> {
  const items: Extract<InferenceItem, { type: 'image' }>[] = [];
  const refuse = { ok: false as const, message: 'One of the selected pictures is not available here any more. Choose it again or send without it.' };
  for (const id of new Set(mediaIds)) {
    const stored = app.frank.store.getArtifact(req.habitatId, id);
    if (!stored || stored.artifact.kind !== 'media') return refuse;
    const payload = MediaPayload.safeParse(stored.artifact.payload);
    if (!payload.success || payload.data.mediaKind !== 'still') return { ok: false, message: 'Only pictures can be shown to the model; recordings are not sent.' };
    const mimes: readonly string[] = MEDIA_LIMITS.still.mimes;
    if (!mimes.includes(payload.data.mime) || !MEDIA_REF.test(payload.data.ref)) return refuse;
    const res = await app.inject({ method: 'GET', url: payload.data.ref, headers: { cookie: req.headers.cookie ?? '', host: req.headers.host ?? 'localhost' } });
    if (res.statusCode !== 200) return refuse;
    const bytes = res.rawPayload;
    if (bytes.length > MEDIA_LIMITS.still.maxBytes) return { ok: false, message: 'That picture is too large to send.' };
    const s = sniff(bytes);
    if (!s || s.mediaKind !== 'still' || s.mime !== payload.data.mime) return refuse;
    items.push({ type: 'image', mediaId: id, mime: s.mime, url: `data:${s.mime};base64,${bytes.toString('base64')}` });
  }
  return { ok: true, items };
}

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
