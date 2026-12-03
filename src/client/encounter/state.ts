import type {
  ApprovalRecord,
  EncounterHistory,
  Execution,
  Failure,
  Provenance,
  ProviderInfo,
  StoredArtifact,
  TurnEvent,
  TurnRequest,
} from '../../shared/contracts';

/** What the creature is doing. Mirrors the Creature component's states. */
export type Phase = 'idle' | 'listening' | 'thinking' | 'waiting' | 'speaking';

export type StepStatus = 'running' | 'done' | 'failed';

export type Entry =
  | { id: string; kind: 'person'; text: string }
  | { id: string; kind: 'creature'; text: string }
  | { id: string; kind: 'notice'; text: string }
  | {
      id: string;
      kind: 'step';
      callId: string;
      capability: string;
      status: StepStatus;
      provenance?: Provenance;
      failure?: Failure;
      /** The request to run again when a step failed. */
      retry?: TurnRequest;
    }
  | {
      id: string;
      kind: 'approval';
      /** The server's exact preview of the write: target and payload as they will be sent. */
      record: ApprovalRecord;
      /** What the person said when they asked for it, and the request to run once approved. */
      request: TurnRequest;
      status: 'pending' | 'working' | 'approved' | 'declined' | 'failed';
      error?: string;
    }
  | {
      id: string;
      kind: 'artifact';
      stored: StoredArtifact;
      /** The tool call that produced it. Artifacts sharing a callId are laid out as one spread. */
      callId?: string;
      capability?: string;
      args?: unknown;
      /** Brought back from the shelf or sent by the person, not produced by this turn. */
      origin: 'turn' | 'shelf' | 'person';
    };

export interface EncounterState {
  entries: Entry[];
  phase: Phase;
  busy: boolean;
  loaded: boolean;
  provider?: ProviderInfo;
  /** Last execution mode seen per capability, from real results. */
  observed: Record<string, Execution>;
  /** Spoken to screen readers once, not part of the visible exchange. */
  announcement: string;
  /** In-flight bookkeeping for the current turn. */
  calls: Record<string, { capability: string; args: unknown }>;
  request?: TurnRequest;
  seq: number;
}

export const initialState: EncounterState = {
  entries: [],
  phase: 'idle',
  busy: false,
  loaded: false,
  observed: {},
  announcement: '',
  calls: {},
  seq: 0,
};

export type Action =
  | { type: 'history'; history: EncounterHistory }
  | { type: 'historyFailed' }
  | { type: 'sent'; turn: TurnRequest; echo: boolean; attachments: StoredArtifact[] }
  | { type: 'event'; event: TurnEvent }
  | { type: 'aborted' }
  | { type: 'error'; message: string }
  | { type: 'reopen'; stored: StoredArtifact }
  | { type: 'ended' }
  | { type: 'clear' }
  | { type: 'notice'; text: string }
  | { type: 'approval'; record: ApprovalRecord; request: TurnRequest }
  | { type: 'approvalState'; id: string; status: 'pending' | 'working' | 'approved' | 'declined' | 'failed'; error?: string }
  | { type: 'settle' };

/** First string-valued argument of a call: the "search" a person can change. */
export function searchKey(args: unknown): string | undefined {
  if (!args || typeof args !== 'object') return undefined;
  return Object.entries(args as Record<string, unknown>).find(([, v]) => typeof v === 'string')?.[0];
}

function next(state: EncounterState): [string, number] {
  const seq = state.seq + 1;
  return [`e${seq}`, seq];
}

function push(state: EncounterState, make: (id: string) => Entry, patch: Partial<EncounterState> = {}): EncounterState {
  const [id, seq] = next(state);
  return { ...state, ...patch, seq, entries: [...state.entries, make(id)] };
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

export function reduce(state: EncounterState, action: Action): EncounterState {
  switch (action.type) {
    case 'history': {
      let s: EncounterState = { ...state, loaded: true, entries: [], seq: 0 };
      const observed: Record<string, Execution> = {};
      for (const turn of action.history.turns) {
        type Timed = { at: string; order: number; make: (id: string) => Entry };
        const items: Timed[] = [];
        for (const m of turn.messages) {
          items.push({ at: m.at, order: m.role === 'person' ? 0 : 3, make: (id) => ({ id, kind: m.role, text: m.text }) });
        }
        for (const c of turn.toolCalls) {
          if (c.provenance) observed[c.capability] = c.provenance.execution;
          items.push({
            at: c.startedAt,
            order: 1,
            make: (id) => ({
              id,
              kind: 'step',
              callId: c.id,
              capability: c.capability,
              status: c.status === 'failed' ? 'failed' : c.status === 'completed' ? 'done' : 'running',
              provenance: c.provenance ?? undefined,
              failure: c.failure ?? undefined,
            }),
          });
        }
        for (const stored of turn.artifacts) {
          // The server writes a call's completion time and all its artifacts' creation time in one
          // transaction, so they are equal. That is the link the wire shape allows; matching by start
          // time attaches a result to the wrong call when calls overlap.
          // shortcut: StoredArtifact carries no call id. Two calls finishing in the same millisecond cannot be told apart; ask foundation to expose it.
          const call =
            turn.toolCalls.find((c) => c.completedAt === stored.createdAt) ?? (turn.toolCalls.length === 1 ? turn.toolCalls[0] : undefined);
          items.push({
            at: stored.createdAt,
            order: 2,
            make: (id) => ({ id, kind: 'artifact', stored, callId: call?.id, capability: call?.capability, args: call?.args, origin: 'turn' }),
          });
        }
        items.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.order - b.order));
        for (const it of items) {
          const [id, seq] = next(s);
          s = { ...s, seq, entries: [...s.entries, it.make(id)] };
        }
      }
      return { ...s, observed: { ...state.observed, ...observed }, phase: 'idle' };
    }
    case 'historyFailed':
      return { ...state, loaded: true };

    case 'sent': {
      let s: EncounterState = { ...state, busy: true, phase: 'thinking', request: action.turn, calls: {}, announcement: '' };
      for (const stored of action.attachments) {
        s = push(s, (id) => ({ id, kind: 'artifact', stored, origin: 'person' }));
      }
      if (action.echo) s = push(s, (id) => ({ id, kind: 'person', text: action.turn.text }));
      return s;
    }

    case 'event': {
      const ev = action.event;
      switch (ev.type) {
        case 'turn.accepted':
          return { ...state, phase: 'thinking' };
        case 'inference':
          return { ...state, provider: ev.provider, phase: 'thinking' };
        case 'text':
          return push(state, (id) => ({ id, kind: 'creature', text: ev.text }), { phase: 'speaking' });
        case 'tool.proposed':
          return {
            ...state,
            phase: 'thinking',
            calls: { ...state.calls, [ev.callId]: { capability: ev.capability, args: ev.args } },
          };
        case 'tool.started': {
          const call = state.calls[ev.callId];
          return push(
            state,
            (id) => ({ id, kind: 'step', callId: ev.callId, capability: call?.capability ?? 'unknown', status: 'running', retry: state.request }),
            { phase: 'waiting', announcement: 'Looking.' },
          );
        }
        case 'tool.completed': {
          const entries = state.entries.map((e) =>
            e.kind === 'step' && e.callId === ev.callId ? { ...e, status: 'done' as const, provenance: ev.provenance } : e,
          );
          const cap = state.calls[ev.callId]?.capability;
          return {
            ...state,
            entries,
            phase: 'thinking',
            observed: cap ? { ...state.observed, [cap]: ev.provenance.execution } : state.observed,
          };
        }
        case 'tool.failed': {
          const entries = state.entries.map((e) =>
            e.kind === 'step' && e.callId === ev.callId ? { ...e, status: 'failed' as const, failure: ev.failure } : e,
          );
          return { ...state, entries, phase: 'idle', announcement: ev.failure.message };
        }
        case 'artifact': {
          const call = ev.callId ? state.calls[ev.callId] : undefined;
          return push(
            state,
            (id) => ({ id, kind: 'artifact', stored: ev.stored, callId: ev.callId, capability: call?.capability, args: call?.args, origin: 'turn' }),
            { phase: 'speaking' },
          );
        }
        case 'turn.completed': {
          const n = state.entries.filter((e) => e.kind === 'artifact' && e.origin === 'turn').length;
          return { ...state, busy: false, phase: state.phase === 'speaking' ? 'speaking' : 'idle', announcement: n ? `${count(n, 'thing')} on the table.` : state.announcement };
        }
        case 'turn.failed':
          return push(state, (id) => ({ id, kind: 'notice', text: ev.message }), { busy: false, phase: 'idle', announcement: ev.message });
      }
      return state;
    }

    case 'aborted':
      return push(state, (id) => ({ id, kind: 'notice', text: 'Stopped. Your draft is kept.' }), { busy: false, phase: 'idle' });

    case 'error':
      return push(state, (id) => ({ id, kind: 'notice', text: `${action.message} Your draft is kept.` }), { busy: false, phase: 'idle', announcement: action.message });

    case 'reopen':
      return push(state, (id) => ({ id, kind: 'artifact', stored: action.stored, origin: 'shelf' }), {
        announcement: `${action.stored.artifact.title} is back on the table.`,
      });

    case 'clear':
      return { ...initialState };

    case 'notice':
      return push(state, (id) => ({ id, kind: 'notice', text: action.text }), { announcement: action.text });

    case 'approval': {
      const said = push(state, (id) => ({ id, kind: 'person', text: action.request.text }));
      return push(said, (id) => ({ id, kind: 'approval', record: action.record, request: action.request, status: 'pending' }), {
        phase: 'waiting',
        announcement: 'Waiting for your approval. Nothing has been sent.',
      });
    }

    case 'approvalState':
      return {
        ...state,
        phase: state.busy ? state.phase : action.status === 'pending' || action.status === 'working' ? 'waiting' : 'idle',
        entries: state.entries.map((e) => (e.kind === 'approval' && e.id === action.id ? { ...e, status: action.status, error: action.error } : e)),
      };

    case 'ended':
      return state.busy ? { ...state, busy: false, phase: state.phase === 'speaking' ? 'speaking' : 'idle' } : state;

    case 'settle':
      return state.phase === 'speaking' ? { ...state, phase: 'idle' } : state;
  }
}

/** The creature's pose: typing beats idle, but never interrupts work in progress. */
export function posture(state: EncounterState, typing: boolean): Phase {
  if (state.phase === 'idle' && typing) return 'listening';
  return state.phase;
}

export type SpreadItem = Extract<Entry, { kind: 'artifact' }>;
export type Block =
  | { kind: 'entry'; entry: Exclude<Entry, { kind: 'artifact' }> }
  | { kind: 'spread'; key: string; items: SpreadItem[] };

/** Consecutive artifacts from the same call are one spread; each other entry stands alone. */
export function toBlocks(entries: Entry[]): Block[] {
  const blocks: Block[] = [];
  for (const entry of entries) {
    if (entry.kind !== 'artifact') {
      blocks.push({ kind: 'entry', entry });
      continue;
    }
    const last = blocks[blocks.length - 1];
    if (last?.kind === 'spread' && entry.origin === 'turn' && entry.callId && last.items[0]?.callId === entry.callId && last.items[0].origin === 'turn') {
      last.items.push(entry);
    } else {
      blocks.push({ kind: 'spread', key: entry.id, items: [entry] });
    }
  }
  return blocks;
}
