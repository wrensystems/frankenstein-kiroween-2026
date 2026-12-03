import { z } from 'zod';
import {
  EffectStatus,
  OrganFailure,
  type Artifact,
  type Connection,
  type Failure,
  type OrganContext,
  type OrganResult,
} from '../../shared/contracts';
import { EffectHandle, blockedMessage, runEffect } from './effects';
import { readFailure, writeFailure, type WriteFailure } from './errors';
import { McpConnector, type CallResult, type OperationSpec } from './mcp';
import { connectorProvenance, type ConnectorEnv } from './provenance';

/**
 * UnderSelf adapter: dream capabilities over its remote MCP server.
 * Documented at https://underself.io/docs/connectors/any-mcp-client/ and
 * https://underself.io/docs/connectors/tools/ (see fixtures/connectors/README.md).
 */

export const UNDERSELF_ENDPOINT = 'https://api.underself.io/mcp';
/** Exact destinations an approval binds to (the organ's `target`). */
export const RECORD_TARGET = 'underself:journal';
export const ANALYZE_TARGET_PREFIX = 'underself:dream/';
export const analyzeTarget = (dreamId: string) => `${ANALYZE_TARGET_PREFIX}${dreamId}`;
const RECONNECT = 'Reconnect UnderSelf and approve access again.';
const READ_MS = 15_000;
const WRITE_MS = 30_000;
const ANALYZE_MS = 130_000; // a reading can take about two minutes (documented)

const needWrite = 'Reconnect UnderSelf with a connection that can read and record dreams.';
const needRead = 'Reconnect UnderSelf and approve dream access.';

export const UNDERSELF_OPERATIONS: OperationSpec[] = [
  { capability: 'dream.list', tool: 'list_dreams', missingNextStep: needRead, expected: { type: 'object', always: [], properties: { limit: { type: 'integer' }, page: { type: 'integer' }, date: { type: 'string' } } } },
  { capability: 'dream.search', tool: 'search_dreams', missingNextStep: needRead, expected: { type: 'object', always: ['q'], properties: { q: { type: 'string' }, limit: { type: 'integer' } } } },
  { capability: 'dream.get', tool: 'get_dream', missingNextStep: needRead, expected: { type: 'object', always: ['dream_id'], properties: { dream_id: { type: 'string' } } } },
  { capability: 'dream.patterns', tool: 'get_patterns', missingNextStep: needRead, expected: { type: 'object', always: [], properties: { language: { type: 'string' } } } },
  { capability: 'dream.record', tool: 'record_dream', missingNextStep: needWrite, expected: { type: 'object', always: ['text', 'analyze'], properties: { text: { type: 'string' }, date: { type: 'string' }, analyze: { type: 'boolean' } } } },
  { capability: 'dream.analyze', tool: 'analyze_dream', missingNextStep: needWrite, expected: { type: 'object', always: ['dream_id'], properties: { dream_id: { type: 'string' }, length: { type: 'string', enum: ['short', 'long'] } } } },
];

// -- capability arguments and results (organs import these) -------------------

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD');
const DreamId = z.uuid();

export const ListArgs = z.object({ limit: z.number().int().min(1).max(50).default(20), page: z.number().int().min(1).default(1), date: Day.optional() });
export const SearchArgs = z.object({ query: z.string().trim().min(1).max(100), limit: z.number().int().min(1).max(50).default(20) });
export const GetArgs = z.object({ dreamId: DreamId });
export const PatternsArgs = z.object({ language: z.string().regex(/^[a-z]{2}$/, 'ISO 639-1 code such as en').optional() });
export const RecordArgs = z.object({ text: z.string().trim().min(20, 'A dream needs at least 20 characters.').max(20_000), date: Day.optional() });
export const AnalyzeArgs = z.object({ dreamId: DreamId, length: z.enum(['short', 'long']).default('short') });

const DreamRow = z.object({ dreamId: z.string(), date: z.string(), summary: z.string().nullable(), hasReading: z.boolean() });
export const ListContent = z.object({ dreams: z.array(DreamRow), page: z.number().int(), total: z.number().int(), totalPages: z.number().int() });
export const SearchContent = z.object({ query: z.string(), dreams: z.array(DreamRow), total: z.number().int() });
const ReadingView = z.object({ mood: z.string().optional(), phase: z.string().optional(), essence: z.string().optional(), interpretation: z.string(), archetypes: z.array(z.string()).default([]) });
export const GetContent = z.object({ dreamId: z.string(), date: z.string(), text: z.string(), summary: z.string().nullable(), reading: ReadingView.nullable(), readingCount: z.number().int() });
export const PatternsContent = z.object({
  headline: z.string().optional(),
  body: z.string().optional(),
  reflectiveQuestion: z.string().optional(),
  activity: z.object({ last7Days: z.number(), last30Days: z.number(), last90Days: z.number() }).optional(),
  innerMapLead: z.string().optional(),
  notes: z.array(z.string()),
});
const ReadBack = z.enum(['matched', 'mismatch', 'not_found', 'failed', 'skipped']);
export const RecordContent = z.object({
  status: EffectStatus,
  dreamId: z.string().optional(),
  duplicate: z.boolean().optional(),
  readBack: ReadBack,
  message: z.string(),
});
export const AnalyzeContent = z.object({
  status: EffectStatus,
  dreamId: z.string(),
  reading: ReadingView.optional(),
  readBack: ReadBack,
  message: z.string(),
});
type ListContent = z.infer<typeof ListContent>;
type SearchContent = z.infer<typeof SearchContent>;
type GetContent = z.infer<typeof GetContent>;
type PatternsContent = z.infer<typeof PatternsContent>;
type RecordContent = z.infer<typeof RecordContent>;
type AnalyzeContent = z.infer<typeof AnalyzeContent>;

// -- upstream shapes, validated at the connector boundary --------------------

const Reading = z.looseObject({
  mood: z.string().nullish(),
  phase: z.string().nullish(),
  essenceText: z.string().nullish(),
  interpretation: z.string(),
  archetypes: z.array(z.string()).nullish(),
});
const UpRow = z.looseObject({ dream_id: z.string(), date: z.string(), summary: z.string().nullable().optional(), has_reading: z.boolean().optional() });
const UpList = z.looseObject({ dreams: z.array(UpRow), page: z.number().int(), total: z.number().int(), total_pages: z.number().int() });
const UpSearch = z.looseObject({ query: z.string(), dreams: z.array(UpRow), total: z.number().int() });
const UpGet = z.looseObject({ dream_id: z.string(), date: z.string(), text: z.string(), summary: z.string().nullable(), reading: Reading.nullable(), reading_count: z.number().int() });
const UpPatterns = z.looseObject({
  chapter: z.looseObject({ headline: z.string(), body: z.string(), reflectiveQuestion: z.string().nullish() }).nullish(),
  activity: z.looseObject({ last_7_days: z.number(), last_30_days: z.number(), last_90_days: z.number() }).nullish(),
  inner_map: z.looseObject({ lead: z.string().nullish() }).nullish(),
  notes: z.array(z.string()).default([]),
});
const UpRecord = z.looseObject({ dream_id: z.string().optional(), status: z.string(), duplicate: z.boolean().optional(), note: z.string().optional(), reason: z.string().optional(), answer: z.string().optional() });
const UpAnalyze = z.looseObject({ dream_id: z.string(), status: z.string(), reading: Reading.optional(), answer: z.string().optional(), reason: z.string().optional() });

function readingView(r: z.infer<typeof Reading>): z.infer<typeof ReadingView> {
  return { mood: r.mood ?? undefined, phase: r.phase ?? undefined, essence: r.essenceText ?? undefined, interpretation: r.interpretation, archetypes: r.archetypes ?? [] };
}

// -- the documented error sentences -------------------------------------------

interface SentenceMeaning {
  failure: Failure;
  /** On a write: the request may have had an effect even though it reports failure. */
  uncertain: boolean;
}

/** Map the one-sentence tool failures from the vendor's error table. */
export function underselfSentence(text: string): SentenceMeaning {
  const plans = 'See the UnderSelf plans page: https://underself.io/plans';
  if (/connection to UnderSelf has expired/i.test(text)) return { failure: { state: 'auth_expired', message: text, nextStep: RECONNECT }, uncertain: false };
  if (/reached its dream (reading |message )?limit/i.test(text)) return { failure: { state: 'quota', message: text, nextStep: plans }, uncertain: false };
  if (/not allowed to do that/i.test(text)) return { failure: { state: 'permission_missing', message: text, nextStep: needWrite }, uncertain: false };
  if (/No dream with that id/i.test(text)) return { failure: { state: 'not_found', message: text }, uncertain: false };
  if (/too many requests/i.test(text)) return { failure: { state: 'quota', message: text, retryAfterMs: 60_000, nextStep: 'Wait a minute, then try again.' }, uncertain: false };
  if (/cannot use UnderSelf right now/i.test(text)) return { failure: { state: 'unavailable', message: text, nextStep: 'Contact UnderSelf support about the account.' }, uncertain: false };
  if (/Give a word or phrase|could not accept that/i.test(text)) return { failure: { state: 'invalid_arguments', message: text }, uncertain: false };
  if (/took too long|taking longer than expected/i.test(text)) return { failure: { state: 'timeout', message: text }, uncertain: true };
  return { failure: { state: 'unavailable', message: text || 'UnderSelf reported a failure without a message.' }, uncertain: true };
}

// -- adapter -----------------------------------------------------------------

type WriteOutcome = { kind: 'ok'; structured: unknown } | WriteFailure;

export class UnderSelfAdapter {
  constructor(
    readonly connector: McpConnector,
    private readonly env: ConnectorEnv,
  ) {}

  connection(): Connection {
    return this.connector.connection();
  }

  // Reads ---------------------------------------------------------------------

  async list(a: z.infer<typeof ListArgs>, ctx: OrganContext): Promise<OrganResult<ListContent>> {
    const up = await this.read('dream.list', { limit: a.limit, page: a.page, ...(a.date ? { date: a.date } : {}) }, UpList, ctx);
    const dreams = up.dreams.map(rowView);
    return this.textResult(
      { dreams, page: up.page, total: up.total, totalPages: up.total_pages },
      `Dreams, newest first (page ${up.page} of ${up.total_pages}, ${up.total} in all)`,
      dreams.map((d) => `- ${d.date}: ${d.summary ?? '(no summary yet)'} (${d.hasReading ? 'has a reading' : 'no reading'})`).join('\n') || '(no dreams)',
    );
  }

  async search(a: z.infer<typeof SearchArgs>, ctx: OrganContext): Promise<OrganResult<SearchContent>> {
    const up = await this.read('dream.search', { q: a.query, limit: a.limit }, UpSearch, ctx);
    const dreams = up.dreams.map(rowView);
    return this.textResult(
      { query: up.query, dreams, total: up.total },
      `Dreams mentioning "${up.query}" (${up.total})`,
      dreams.map((d) => `- ${d.date}: ${d.summary ?? '(no summary yet)'}`).join('\n') || '(no matches)',
    );
  }

  async get(a: z.infer<typeof GetArgs>, ctx: OrganContext): Promise<OrganResult<GetContent>> {
    const d = await this.fetchDream(a.dreamId, ctx);
    return {
      content: d,
      artifacts: [this.dreamArtifact(d, undefined)],
      provenance: this.provenance(d.dreamId),
    };
  }

  async patterns(a: z.infer<typeof PatternsArgs>, ctx: OrganContext): Promise<OrganResult<PatternsContent>> {
    const up = await this.read('dream.patterns', a.language ? { language: a.language } : {}, UpPatterns, ctx);
    const content: PatternsContent = {
      headline: up.chapter?.headline,
      body: up.chapter?.body,
      reflectiveQuestion: up.chapter?.reflectiveQuestion ?? undefined,
      activity: up.activity ? { last7Days: up.activity.last_7_days, last30Days: up.activity.last_30_days, last90Days: up.activity.last_90_days } : undefined,
      innerMapLead: up.inner_map?.lead ?? undefined,
      notes: up.notes,
    };
    const lines = [
      content.headline ? `**${content.headline}**` : undefined,
      content.body,
      content.reflectiveQuestion ? `_${content.reflectiveQuestion}_` : undefined,
      content.activity ? `Recorded: ${content.activity.last7Days} in 7 days, ${content.activity.last30Days} in 30 days, ${content.activity.last90Days} in 90 days.` : undefined,
      content.innerMapLead ? `Inner Map lead: ${content.innerMapLead}.` : undefined,
      ...content.notes,
    ].filter(Boolean);
    return this.textResult(content, 'Patterns across the dream journal', lines.join('\n\n') || '(nothing to show yet)', 'A symbolic reading by UnderSelf, to think with. It is not advice.');
  }

  // Writes --------------------------------------------------------------------
  // Each write goes through runEffect (effects.ts): connection, discovery and the
  // read-back capability are checked first, then the effect is claimed once and
  // written once. An unknown outcome is never sent again.

  /** Save a dream with analyze:false, then read it back by ID and compare. */
  record(a: z.infer<typeof RecordArgs>, ctx: OrganContext): Promise<OrganResult<RecordContent>> {
    return runEffect<RecordContent>(ctx, { capability: 'dream.record', destination: RECORD_TARGET }, {
      prepare: () => this.prepare('dream.record', ctx),
      blocked: (status) => this.recordResult(a, undefined, 'needs_review', 'skipped', blockedMessage(status, 'UnderSelf journal')),
      replay: async (id) => {
        const back = id ? await this.readBack(id, ctx) : ({ kind: 'failed', reason: 'no remote ID was kept' } as const);
        const same = back.kind === 'ok' && back.dream.text.trim() === a.text;
        return this.recordResult(a, id ?? undefined, same ? 'verified' : 'written', same ? 'matched' : 'failed', 'This approved dream was already saved once. It was read back from UnderSelf again and nothing was sent a second time.', back.kind === 'ok' ? back.dream : undefined);
      },
      proceed: (fx) => this.proceedRecord(a, fx, ctx),
    });
  }

  private async proceedRecord(a: z.infer<typeof RecordArgs>, fx: EffectHandle, ctx: OrganContext): Promise<OrganResult<RecordContent>> {
    const sent = await this.write('dream.record', { text: a.text, analyze: false, ...(a.date ? { date: a.date } : {}) }, WRITE_MS, ctx);
    if (sent.kind === 'rejected') {
      fx.released(sent.failure.message);
      throw new OrganFailure(sent.failure);
    }
    const unresolved = (why: string, id?: string, state: 'unknown' | 'needs_review' = 'unknown') => {
      if (state === 'unknown') fx.unknown(why, id);
      else fx.needsReview(why, id);
      return this.recordResult(a, id, 'needs_review', 'skipped', `${why} Check your UnderSelf journal before saving this dream again; it may already be there.`);
    };
    if (sent.kind === 'uncertain') return unresolved(sent.reason);

    const up = UpRecord.safeParse(sent.structured);
    if (!up.success) return unresolved('UnderSelf answered in a shape this adapter does not recognise.');
    if (up.data.status !== 'recorded' || !up.data.dream_id) {
      const why = up.data.status === 'incomplete' ? 'UnderSelf started the dream but its text did not save.' : `UnderSelf answered "${up.data.status}" instead of "recorded".`;
      return unresolved(why, up.data.dream_id, 'needs_review');
    }

    const id = up.data.dream_id;
    const back = await this.readBack(id, ctx);
    let status: z.infer<typeof EffectStatus>;
    let readBack: z.infer<typeof ReadBack>;
    let message: string;
    if (back.kind === 'ok') {
      const same = back.dream.text.trim() === a.text && (!a.date || back.dream.date === a.date);
      status = same ? 'verified' : 'needs_review';
      readBack = same ? 'matched' : 'mismatch';
      message = same ? 'Saved and read back from UnderSelf by its ID; text and date match.' : 'Saved, but the dream read back from UnderSelf differs from what was approved.';
    } else if (back.kind === 'not_found') {
      status = 'needs_review';
      readBack = 'not_found';
      message = 'UnderSelf said it saved the dream, but reading it back by ID found nothing.';
    } else {
      status = 'written';
      readBack = 'failed';
      message = `UnderSelf said it saved the dream. Reading it back failed (${back.reason}), so it is not verified yet.`;
    }
    if (up.data.duplicate) message += ' UnderSelf recognised the same text from the last 10 minutes and returned that dream instead of a second one.';
    if (status === 'verified') fx.confirmed(id, { readBack: 'matched', compared: ['text', 'date'], readAt: ctx.now().toISOString() });
    else if (status === 'needs_review') fx.needsReview(message, id);
    else fx.unknown(message, id); // saved but unverified: no second write before someone checks
    return this.recordResult(a, id, status, readBack, message, back.kind === 'ok' ? back.dream : undefined, up.data.duplicate);
  }

  private recordResult(
    a: z.infer<typeof RecordArgs>,
    id: string | undefined,
    status: z.infer<typeof EffectStatus>,
    readBack: z.infer<typeof ReadBack>,
    message: string,
    dream?: GetContent,
    duplicate?: boolean,
  ): OrganResult<RecordContent> {
    return {
      content: { status, dreamId: id, duplicate, readBack, message },
      artifacts: [this.dreamArtifact({ dreamId: id ?? 'unconfirmed', date: dream?.date ?? a.date ?? this.today(), text: dream?.text ?? a.text, reading: dream?.reading ?? null }, status, message)],
      provenance: this.provenance(id, message),
    };
  }

  /** Request a reading of a saved dream, then read it back. Uses its own quota. */
  analyze(a: z.infer<typeof AnalyzeArgs>, ctx: OrganContext): Promise<OrganResult<AnalyzeContent>> {
    return runEffect<AnalyzeContent>(ctx, { capability: 'dream.analyze', destination: analyzeTarget(a.dreamId) }, {
      prepare: () => this.prepare('dream.analyze', ctx),
      blocked: (status) => this.analyzeResult(a, 'needs_review', 'skipped', blockedMessage(status, 'dream in UnderSelf')),
      replay: async () => {
        const back = await this.readBack(a.dreamId, ctx);
        const read = back.kind === 'ok' && back.dream.reading !== null;
        return this.analyzeResult(a, read ? 'verified' : 'written', read ? 'matched' : 'failed', 'This reading was already requested once. The dream was read back from UnderSelf again and nothing was sent a second time.', back.kind === 'ok' ? back.dream.reading ?? undefined : undefined, back.kind === 'ok' ? back.dream : undefined);
      },
      proceed: (fx) => this.proceedAnalyze(a, fx, ctx),
    });
  }

  private async proceedAnalyze(a: z.infer<typeof AnalyzeArgs>, fx: EffectHandle, ctx: OrganContext): Promise<OrganResult<AnalyzeContent>> {
    const sent = await this.write('dream.analyze', { dream_id: a.dreamId, length: a.length }, ANALYZE_MS, ctx);
    if (sent.kind === 'rejected') {
      fx.released(sent.failure.message);
      throw new OrganFailure(sent.failure);
    }
    const unresolved = (why: string) => {
      fx.unknown(why, a.dreamId);
      return this.analyzeResult(a, 'needs_review', 'skipped', `${why} A reading may or may not exist; check the dream in UnderSelf before asking again.`);
    };
    if (sent.kind === 'uncertain') return unresolved(sent.reason);
    const up = UpAnalyze.safeParse(sent.structured);
    if (!up.success) return unresolved('UnderSelf answered in a shape this adapter does not recognise.');
    if (up.data.status !== 'analyzed' || !up.data.reading) {
      // needs_more_info and similar: the service declined to read. Nothing was written.
      const why = up.data.answer ?? up.data.reason ?? `UnderSelf did not produce a reading (${up.data.status}).`;
      fx.released(why);
      return this.analyzeResult(a, 'failed', 'skipped', why);
    }

    const reading = readingView(up.data.reading);
    const back = await this.readBack(a.dreamId, ctx);
    const verified = back.kind === 'ok' && back.dream.reading !== null;
    const message = verified ? "The reading was created and read back from UnderSelf by dream ID. It is UnderSelf's symbolic interpretation, not advice." : 'UnderSelf returned a reading, but reading the dream back did not confirm it yet.';
    if (verified) fx.confirmed(a.dreamId, { readBack: 'matched', compared: ['reading'], readAt: ctx.now().toISOString() });
    else fx.unknown(message, a.dreamId);
    const readBack = verified ? 'matched' : back.kind === 'ok' ? 'mismatch' : back.kind === 'not_found' ? 'not_found' : 'failed';
    return this.analyzeResult(a, verified ? 'verified' : 'written', readBack, message, reading, back.kind === 'ok' ? back.dream : undefined);
  }

  private analyzeResult(
    a: z.infer<typeof AnalyzeArgs>,
    status: z.infer<typeof EffectStatus>,
    readBack: z.infer<typeof ReadBack>,
    message: string,
    reading?: z.infer<typeof ReadingView>,
    dream?: GetContent,
  ): OrganResult<AnalyzeContent> {
    return {
      content: { status, dreamId: a.dreamId, reading, readBack, message },
      artifacts: dream ? [this.dreamArtifact({ ...dream, reading: dream.reading ?? reading ?? null }, status, message)] : [],
      provenance: this.provenance(a.dreamId, message),
    };
  }

  /** Before anything is claimed: this write, and the read that will verify it, must both be available. */
  private async prepare(capability: string, ctx: OrganContext): Promise<void> {
    await this.connector.require(capability, ctx.signal);
    await this.connector.require('dream.get', ctx.signal);
  }

  // Internals -----------------------------------------------------------------

  private today(): string {
    return this.env.now().toISOString().slice(0, 10);
  }

  private provenance(upstreamId: string | undefined, note?: string) {
    return connectorProvenance(this.env, {
      service: 'UnderSelf',
      upstreamId,
      url: 'https://app.underself.io/',
      credit: this.env.mode === 'fixture' ? 'Fictional dream written for the Frankenstein fixtures.' : 'From your UnderSelf dream journal.',
      sensitivity: 'personal',
      note,
    });
  }

  private textResult<C>(content: C, title: string, body: string, note?: string): OrganResult<C> {
    const prov = this.provenance(undefined, note);
    return { content, artifacts: [{ id: 'underself-text', kind: 'text', title, payload: { format: 'markdown', body }, provenance: prov }], provenance: prov };
  }

  private dreamArtifact(
    d: { dreamId: string; date: string; text: string; reading: z.infer<typeof ReadingView> | null },
    status: z.infer<typeof EffectStatus> | undefined,
    note?: string,
  ): Artifact {
    return {
      id: `underself-${d.dreamId}`,
      kind: 'dream',
      title: `Dream of ${d.date}`,
      payload: {
        dreamedOn: d.date,
        text: d.text,
        motifs: [],
        interpretation: d.reading ? { author: 'service', text: [d.reading.essence, d.reading.interpretation].filter(Boolean).join('\n\n') } : undefined,
        status,
        externalId: d.dreamId,
      },
      provenance: this.provenance(d.dreamId, note),
    };
  }

  private async call(capability: string, args: Record<string, unknown>, timeoutMs: number, ctx: OrganContext): Promise<CallResult> {
    return this.connector.call(capability, args, { signal: ctx.signal, timeoutMs });
  }

  private async read<S extends z.ZodType>(capability: string, args: Record<string, unknown>, schema: S, ctx: OrganContext): Promise<z.infer<S>> {
    await this.connector.require(capability, ctx.signal);
    let res: CallResult;
    try {
      res = await this.call(capability, args, READ_MS, ctx);
    } catch (err) {
      return readFailure(err, 'UnderSelf', RECONNECT);
    }
    if (res.isError) {
      const m = underselfSentence(res.text);
      this.noteExpired(m.failure);
      throw new OrganFailure(m.failure);
    }
    const parsed = schema.safeParse(res.structured);
    if (!parsed.success) throw new OrganFailure({ state: 'invalid_result', message: `UnderSelf returned ${capability} content outside its documented shape.` });
    return parsed.data;
  }

  private async write(capability: string, args: Record<string, unknown>, timeoutMs: number, ctx: OrganContext): Promise<WriteOutcome> {
    let res: CallResult;
    try {
      res = await this.call(capability, args, timeoutMs, ctx);
    } catch (err) {
      return writeFailure(err, 'UnderSelf', RECONNECT);
    }
    if (!res.isError) return { kind: 'ok', structured: res.structured };
    const m = underselfSentence(res.text);
    this.noteExpired(m.failure);
    return m.uncertain ? { kind: 'uncertain', reason: res.text || m.failure.message } : { kind: 'rejected', failure: m.failure };
  }

  /** A tool-level "connection has expired" sentence means the same as an HTTP 401. */
  private noteExpired(f: Failure): void {
    if (f.state === 'auth_expired') this.connector.markExpired();
  }

  private async fetchDream(id: string, ctx: OrganContext): Promise<GetContent> {
    const up = await this.read('dream.get', { dream_id: id }, UpGet, ctx);
    return { dreamId: up.dream_id, date: up.date, text: up.text, summary: up.summary, reading: up.reading ? readingView(up.reading) : null, readingCount: up.reading_count };
  }

  private async readBack(id: string, ctx: OrganContext): Promise<{ kind: 'ok'; dream: GetContent } | { kind: 'not_found' } | { kind: 'failed'; reason: string }> {
    try {
      return { kind: 'ok', dream: await this.fetchDream(id, ctx) };
    } catch (err) {
      if (err instanceof OrganFailure) return err.failure.state === 'not_found' ? { kind: 'not_found' } : { kind: 'failed', reason: err.failure.message };
      return { kind: 'failed', reason: (err as Error).message };
    }
  }
}

function rowView(r: z.infer<typeof UpRow>): z.infer<typeof DreamRow> {
  return { dreamId: r.dream_id, date: r.date, summary: r.summary ?? null, hasReading: r.has_reading ?? false };
}
