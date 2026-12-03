import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

/**
 * A fake service for development and tests. It plays the documented examples in
 * fixtures/connectors (initialize, tools/list, tools/call) over the same MCP
 * Transport interface the real Streamable HTTP transport implements, so the
 * adapters run unchanged when only the transport and credentials change.
 *
 * Everything served here is simulated and fictional. Reads are answered from the
 * fixture data; a write is accepted into a small in-memory journal so the
 * adapter's independent read-back has something real to compare.
 */

type Json = Record<string, any>;

interface FixtureExchange {
  request: { body?: Json };
  response: null | { http: { status: number }; body?: Json };
}
export interface FixtureFile {
  fixture: { id: string; service: string; upstream: string; scenario: string };
  exchanges: FixtureExchange[];
}

const files = import.meta.glob<FixtureFile>('../../../fixtures/connectors/*/*.json', { eager: true, import: 'default' });
const BY_ID = new Map<string, FixtureFile>(Object.values(files).map((f) => [f.fixture.id, f]));

export function fixtureById(id: string): FixtureFile {
  const f = BY_ID.get(id);
  if (!f) throw new Error(`No connector fixture "${id}". Known: ${[...BY_ID.keys()].sort().join(', ')}`);
  return f;
}

export type FixtureService = 'underself' | 'todoist';

export interface FixtureScript {
  /** Tool name to fixture id. Its exchanges play in order, one per call, exactly as recorded. */
  scenarios?: Record<string, string>;
  /** Fixture id served for tools/list. Defaults to the full tool list. */
  toolsList?: string;
  /** Edit the listed tools to rehearse an upstream schema change. */
  mutateTools?: (tools: Json[]) => Json[];
  /** Answer initialize with this HTTP status instead of a result (e.g. 401 for an expired grant). */
  failInitialize?: number;
  /** Receives the tool name of every tools/call that reaches the fake service. */
  log?: string[];
  /**
   * The fake service's own state, shared across transports and "restarts" so a
   * test can kill the server after a write reached the service (default: per transport).
   */
  remote?: FixtureRemote;
  /** Tool name to a gate: the call is applied at once, but its answer waits until the gate resolves. */
  hold?: Record<string, Promise<void>>;
}

export interface FixtureRemote {
  tasks: Map<string, { content: string; description: string; projectId: string; addedAt?: string }>;
}

const DEFAULT_TOOLS_LIST: Record<FixtureService, string> = {
  underself: 'underself.tools-list.full-scope',
  todoist: 'todoist.tools-list.mapped-subset',
};

const clone = <T>(v: T): T => structuredClone(v);

/** The tool name a recorded exchange called, if it is a tools/call. */
function calledTool(ex: FixtureExchange): string | undefined {
  const b = ex.request.body;
  return b?.method === 'tools/call' ? b.params?.name : undefined;
}

export class FixtureTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  sessionId?: string;

  private readonly cursors = new Map<string, number>();
  private readonly dreams = new Map<string, { text: string; date: string }>();
  private readonly readings = new Map<string, Json>();
  private readonly tasks: FixtureRemote['tasks'];
  private closed = false;

  constructor(
    private readonly service: FixtureService,
    private readonly script: FixtureScript = {},
    private readonly now: () => Date = () => new Date(),
  ) {
    this.tasks = script.remote?.tasks ?? new Map();
  }

  async start(): Promise<void> {}

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.onclose?.();
  }

  async send(message: JSONRPCMessage): Promise<void> {
    if (this.closed) throw new Error('fixture transport is closed');
    const m = message as Json;
    if (m.id === undefined || typeof m.method !== 'string') return; // notification or response
    const reply = this.handle(m.method, m.params ?? {});
    const gate = m.method === 'tools/call' ? this.script.hold?.[String(m.params?.name)] : undefined;
    if (gate && reply !== 'drop') {
      // Applied upstream already; the answer is held (the server may "crash" meanwhile).
      void gate.then(() => {
        if (!this.closed) this.onmessage?.({ jsonrpc: '2.0', id: m.id, ...reply } as JSONRPCMessage);
      });
      return;
    }
    if (reply === 'drop') {
      // Request sent, connection lost, no answer: the caller cannot know the outcome.
      setImmediate(() => void this.close());
      return;
    }
    setImmediate(() => this.onmessage?.({ jsonrpc: '2.0', id: m.id, ...reply } as JSONRPCMessage));
  }

  // -- protocol --------------------------------------------------------------

  private handle(method: string, params: Json): { result: Json } | { error: Json } | 'drop' {
    if (method === 'initialize') {
      if (this.script.failInitialize) throw new StreamableHTTPError(this.script.failInitialize, 'Error POSTing to endpoint: fixture initialize failure');
      return { result: clone(fixtureById(`${this.service}.initialize.normal`).exchanges[0]!.response!.body!.result) };
    }
    if (method === 'ping') return { result: {} };
    if (method === 'tools/list') {
      const fx = fixtureById(this.script.toolsList ?? DEFAULT_TOOLS_LIST[this.service]);
      const result = clone(fx.exchanges[0]!.response!.body!.result) as Json;
      if (this.script.mutateTools) result.tools = this.script.mutateTools(result.tools);
      return { result };
    }
    if (method === 'tools/call') {
      const name = String(params.name);
      this.script.log?.push(name);
      const scenario = this.script.scenarios?.[name];
      return scenario ? this.play(scenario, name) : { result: this.serve(name, params.arguments ?? {}) };
    }
    return { error: { code: -32601, message: `Method not found: ${method}` } };
  }

  /** Play a recorded scenario exactly as captured, one exchange per call. */
  private play(fixtureId: string, tool: string): { result: Json } | { error: Json } | 'drop' {
    const fx = fixtureById(fixtureId);
    const calls = fx.exchanges.filter((e) => calledTool(e) === tool);
    if (calls.length === 0) throw new Error(`Fixture ${fixtureId} has no tools/call for ${tool}`);
    const i = Math.min(this.cursors.get(fixtureId) ?? 0, calls.length - 1);
    this.cursors.set(fixtureId, i + 1);
    const ex = calls[i]!;
    if (ex.response === null) return 'drop';
    const { status } = ex.response.http;
    if (status === 401 || status === 403 || status === 429 || status >= 500) {
      throw new StreamableHTTPError(status, `Error POSTing to endpoint: ${JSON.stringify(ex.response.body ?? {})}`);
    }
    const body = ex.response.body!;
    return body.error ? { error: clone(body.error) } : { result: clone(body.result) };
  }

  // -- a small fake service built from the fixture data -----------------------

  private normal(tool: string): FixtureFile[] {
    return [...BY_ID.values()].filter((f) => f.fixture.service === this.service && f.fixture.upstream === tool && ['normal', 'no-reading'].includes(f.fixture.scenario));
  }
  private body(f: FixtureFile): Json {
    return clone(f.exchanges.find((e) => calledTool(e))!.response!.body!.result);
  }
  private sc(f: FixtureFile): Json {
    return this.body(f).structuredContent;
  }
  private result(base: Json, structured: Json): Json {
    base.structuredContent = structured;
    base.content[0].text = JSON.stringify(structured);
    return base;
  }
  private toolError(sentence: string): Json {
    return { content: [{ type: 'text', text: sentence }], isError: true };
  }

  private serve(tool: string, args: Json): Json {
    const handler = (this as unknown as Record<string, ((a: Json) => Json) | undefined>)[`tool_${tool.replace(/-/g, '_')}`];
    if (!handler) return this.toolError(`The fixture service has no tool ${tool}`);
    return handler.call(this, args);
  }

  // UnderSelf ----------------------------------------------------------------

  private dreamIndex(): Json[] {
    const canned = this.sc(this.normal('list_dreams')[0]!).dreams as Json[];
    const mine = [...this.dreams.entries()].reverse().map(([dream_id, d]) => ({
      dream_id,
      date: d.date,
      summary: d.text.length > 80 ? `${d.text.slice(0, 77)}...` : d.text,
      has_reading: this.readings.has(dream_id),
    }));
    return [...mine, ...canned].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  }

  private tool_list_dreams(a: Json): Json {
    let all = this.dreamIndex();
    if (a.date) all = all.filter((d) => d.date === a.date);
    const limit = Math.min(Math.max(Number(a.limit ?? 20), 1), 50);
    const page = Math.max(Number(a.page ?? 1), 1);
    const total_pages = Math.max(Math.ceil(all.length / limit), 1);
    return this.result(this.body(this.normal('list_dreams')[0]!), {
      dreams: all.slice((page - 1) * limit, page * limit),
      page,
      total: all.length,
      total_pages,
    });
  }

  private tool_search_dreams(a: Json): Json {
    const q = String(a.q ?? '').slice(0, 100).trim().toLowerCase();
    if (!q) return this.toolError('Give a word or phrase to search for');
    const full = this.sc(this.normal('get_dream').find((f) => f.fixture.scenario === 'normal')!);
    const text = (d: Json) => `${d.summary ?? ''} ${this.dreams.get(d.dream_id)?.text ?? (d.dream_id === full.dream_id ? full.text : '')}`.toLowerCase();
    const hits = this.dreamIndex().filter((d) => text(d).includes(q));
    const limit = Math.min(Math.max(Number(a.limit ?? 20), 1), 50);
    return this.result(this.body(this.normal('search_dreams')[0]!), { query: String(a.q).slice(0, 100), dreams: hits.slice(0, limit), total: hits.length });
  }

  private tool_get_dream(a: Json): Json {
    const id = String(a.dream_id);
    const reading = this.readings.get(id);
    const mine = this.dreams.get(id);
    const canned = this.normal('get_dream').find((f) => this.sc(f).dream_id === id);
    if (!mine && !canned) return this.toolError('No dream with that id was found in this UnderSelf account');
    const base = canned ?? this.normal('get_dream').find((f) => f.fixture.scenario === 'no-reading')!;
    const sc = this.sc(base);
    if (mine) {
      sc.dream_id = id;
      sc.text = mine.text;
      sc.date = mine.date;
    }
    if (reading) {
      sc.reading = { ...reading, created_at: '2026-10-20T09:20:00.000Z' };
      sc.reading_count = 1;
      sc.summary = sc.summary ?? `Simulated summary of the dream from ${sc.date}.`;
    }
    return this.result(this.body(base), sc);
  }

  private tool_get_patterns(): Json {
    return this.body(this.normal('get_patterns')[0]!);
  }

  private tool_record_dream(a: Json): Json {
    const text = String(a.text ?? '');
    if (text.length < 20 || text.length > 20000) return this.toolError('UnderSelf could not accept that: dream text must be 20 to 20,000 characters');
    // Same text again: the earlier dream comes back (documented 10-minute rule; the fixture ignores the clock).
    for (const [id, d] of this.dreams) {
      if (d.text === text) return this.result(this.body(this.normal('record_dream')[0]!), { dream_id: id, status: 'recorded', duplicate: true, note: 'This dream was already saved a moment ago, so no new dream was created.' });
    }
    const id = `00000000-0000-4000-8000-00000000d${String(this.dreams.size + 4).padStart(3, '0')}`;
    this.dreams.set(id, { text, date: String(a.date ?? this.now().toISOString().slice(0, 10)) });
    return this.result(this.body(this.normal('record_dream')[0]!), { dream_id: id, status: 'recorded' });
  }

  private tool_analyze_dream(a: Json): Json {
    const id = String(a.dream_id);
    const canned = this.normal('analyze_dream')[0]!;
    const known = this.dreams.has(id) || this.sc(canned).dream_id === id;
    if (!known) return this.toolError('No dream with that id was found in this UnderSelf account');
    const sc = this.sc(canned);
    sc.dream_id = id;
    this.readings.set(id, { ...sc.reading, answer: sc.answer });
    return this.result(this.body(canned), sc);
  }

  // Todoist ------------------------------------------------------------------

  private tool_add_tasks(a: Json): Json {
    const f = this.normal('add-tasks')[0]!;
    const asked = (a.tasks as Json[])[0]!;
    const knownProject = f.exchanges[0]!.request.body!.params.arguments.tasks[0].projectId as string;
    if (asked.projectId !== knownProject) {
      const bad = [...BY_ID.values()].find((x) => x.fixture.id === 'todoist.error.project-not-found')!;
      const sc = this.sc(bad);
      sc.failures[0].item = asked.content;
      sc.failures[0].error = `Project ${asked.projectId} was not found or you do not have access to it.`;
      return this.result(this.body(bad), sc);
    }
    const sc = this.sc(f);
    const id = `FIXTUREtask${String(this.tasks.size + 1).padStart(5, '0')}`;
    const task = { content: String(asked.content), description: String(asked.description ?? ''), projectId: String(asked.projectId), addedAt: this.now().toISOString() };
    this.tasks.set(id, task);
    Object.assign(sc.tasks[0], { id, ...task });
    return this.result(this.body(f), sc);
  }

  /** Active tasks in one project, journal first, then the canned task unless the journal shadows its ID. */
  private tool_find_tasks(a: Json): Json {
    const f = this.normal('find-tasks')[0]!;
    const canned = this.sc(this.normal('fetch-object')[0]!).object as Json;
    const all: Json[] = [...this.tasks.entries()].map(([id, t]) => ({ id, ...t, recurring: false, priority: 'p4', labels: [], checked: false }));
    if (!this.tasks.has(canned.id)) all.push(canned);
    const inProject = all.filter((t) => !a.projectId || t.projectId === a.projectId);
    const limit = Math.min(Math.max(Number(a.limit ?? 10), 1), 100);
    const start = Number(a.cursor ?? 0);
    const page = inProject.slice(start, start + limit);
    const more = start + limit < inProject.length;
    return this.result(this.body(f), { tasks: page, ...(more ? { nextCursor: String(start + limit) } : {}), totalCount: page.length, hasMore: more, appliedFilters: a });
  }

  private tool_fetch_object(a: Json): Json {
    const f = this.normal('fetch-object')[0]!;
    const sc = this.sc(f);
    const id = String(a.id);
    const mine = this.tasks.get(id);
    if (mine) {
      sc.id = id;
      Object.assign(sc.object, { id, ...mine });
    } else if (sc.id !== id) return this.toolError(`Task ${id} was not found.`);
    return this.result(this.body(f), sc);
  }
}
