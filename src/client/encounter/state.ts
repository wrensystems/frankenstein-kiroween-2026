import { withoutCitations } from './cite';
import type {
  ApprovalRecord,
  EncounterHistory,
  Execution,
  Failure,
  Provenance,
  ProviderInfo,
  Receipt,
  StoredArtifact,
  TurnEvent,
  TurnRequest,
  WorkUpdate,
} from '../../shared/contracts';

/** What the creature is doing. Mirrors the Creature component's states. */
export type Phase = 'idle' | 'listening' | 'thinking' | 'waiting' | 'speaking';

/** stopped: the turn ended (stopped, dropped or failed) before this step reported back. */
export type StepStatus = 'running' | 'done' | 'failed' | 'stopped';

export type Entry =
  | { id: string; kind: 'person'; text: string }
  /** `streaming`: words are still arriving; the final `text` event replaces them. */
  /** model: a language model said it (not a notice or a lookup summary); only those can be asked "Why did you bring that up?". */
  | { id: string; kind: 'creature'; text: string; streaming?: boolean; model?: boolean }
  | { id: string; kind: 'notice'; text: string }
  /** A verified outcome of a write, when it is not attached to the card or artifact it changed. */
  | { id: string; kind: 'receipt'; callId?: string; receipt: Receipt }
  /** Background work. Pending work is folded; `returned` marks the line that brings a finished job back to the end. */
  | { id: string; kind: 'work'; job: WorkUpdate; returned?: boolean }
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
      /** Set when the creature proposed it mid-turn. The tool call it belongs to. */
      callId?: string;
      /** What actually happened, read back after the write. Sits on the card it belongs to. */
      receipt?: Receipt;
    }
  | {
      id: string;
      kind: 'artifact';
      stored: StoredArtifact;
      /** The tool call that produced it. Artifacts sharing a callId are laid out as one spread. */
      callId?: string;
      capability?: string;
      args?: unknown;
      /** Brought back from the shelf, sent by the person or finished in the background, not produced by this turn. */
      origin: 'turn' | 'shelf' | 'person' | 'work';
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
  /** The running turn, so Stop can ask the server to cancel it. */
  turnId?: string;
  /** Stop was pressed and the server has been asked; the stream has not ended yet. */
  stopping: boolean;
  /** The creature entry whose words are still arriving. */
  streamId?: string;
  /** Last known state of each background job. */
  jobs: Record<string, WorkUpdate>;
  /** Jobs that finished since last looked at; the screen fetches what they produced. */
  returnedJobs: string[];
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
  stopping: false,
  jobs: {},
  returnedJobs: [],
  seq: 0,
};

const FINISHED = new Set(['succeeded', 'failed', 'cancelled']);
export const isFinished = (job: Pick<WorkUpdate, 'status'>) => FINISHED.has(job.status);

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
  | { type: 'stopping' }
  /** Background jobs seen by polling. A job first seen already finished is old news and adds no line. */
  | { type: 'jobs'; jobs: WorkUpdate[] }
  | { type: 'workArtifact'; stored: StoredArtifact }
  /** The creature speaks first: its own words enter the conversation (an accepted invitation). */
  | { type: 'said'; text: string }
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

/** The words that arrived stay; they are simply no longer arriving. */
function closeStream(state: EncounterState): EncounterState {
  if (!state.streamId) return state;
  return {
    ...state,
    streamId: undefined,
    entries: state.entries.map((e) => (e.id === state.streamId && e.kind === 'creature' ? { ...e, streaming: false } : e)),
  };
}

/**
 * A stopped turn keeps no half-written message: the server stores none and replay will not show it,
 * so the words that were still arriving leave the table too.
 */
function dropStream(state: EncounterState): EncounterState {
  if (!state.streamId) return state;
  return { ...state, streamId: undefined, entries: state.entries.filter((e) => e.id !== state.streamId) };
}

/** A turn is over (done, stopped or failed): nothing is arriving, nothing is stopping. */
const settled = (state: EncounterState): EncounterState => {
  const s = closeStream(state);
  const loose = s.entries.some((e) => e.kind === 'step' && e.status === 'running');
  return {
    ...s,
    stopping: false,
    turnId: undefined,
    // Nothing is still running or waiting on a turn that has ended.
    entries: loose
      ? s.entries.map((e) =>
          e.kind === 'step' && e.status === 'running' ? { ...e, status: 'stopped' as const } : e,
        )
      : s.entries,
  };
};

/**
 * One background job as last reported. Pending work keeps one folded line in the
 * conversation; when it finishes that line is updated in place and, if the
 * conversation has moved on, a line is added at the end so the result comes back
 * to where the person is. `fromPoll`: a job first seen already finished is old news.
 */
function applyJob(state: EncounterState, job: WorkUpdate, fromPoll: boolean): EncounterState {
  const before = state.jobs[job.jobId];
  const jobs = { ...state.jobs, [job.jobId]: job };
  const at = state.entries.findIndex((e) => e.kind === 'work' && !e.returned && e.job.jobId === job.jobId);
  if (at < 0) {
    if (fromPoll && !before && isFinished(job)) return { ...state, jobs };
    return push(state, (id) => ({ id, kind: 'work', job }), { jobs, announcement: isFinished(job) ? job.note : `Working in the background: ${job.note}` });
  }
  const entries = state.entries.map((e, i) => (i === at && e.kind === 'work' ? { ...e, job } : e));
  const justFinished = !!before && !isFinished(before) && isFinished(job);
  if (!justFinished) return { ...state, jobs, entries };
  const next: EncounterState = { ...state, jobs, entries, returnedJobs: [...state.returnedJobs, job.jobId], announcement: job.note };
  return at === entries.length - 1 ? next : push(next, (id) => ({ id, kind: 'work', job, returned: true }));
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
          items.push({ at: m.at, order: m.role === 'person' ? 0 : 3, make: (id) => ({ id, kind: m.role, text: m.text, ...(m.role === 'creature' ? { model: turn.provider.kind === 'live' } : {}) }) });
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
      let s: EncounterState = {
        ...closeStream(state),
        busy: true,
        phase: 'thinking',
        request: action.turn,
        calls: {},
        announcement: '',
        stopping: false,
        turnId: undefined,
      };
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
          return { ...state, phase: 'thinking', turnId: ev.turnId };
        case 'inference':
          return { ...state, provider: ev.provider, phase: 'thinking' };
        case 'text.delta': {
          const open = state.streamId && state.entries.some((e) => e.id === state.streamId);
          if (open) {
            return {
              ...state,
              phase: 'speaking',
              entries: state.entries.map((e) => (e.id === state.streamId && e.kind === 'creature' ? { ...e, text: e.text + ev.delta } : e)),
            };
          }
          const [id] = next(state);
          return push(state, (eid) => ({ id: eid, kind: 'creature', text: ev.delta, streaming: true, model: state.provider?.kind === 'live' }), { phase: 'speaking', streamId: id });
        }
        case 'text': {
          // The whole message replaces the words that were arriving; it is what is stored and replayed.
          const open = state.streamId && state.entries.some((e) => e.id === state.streamId);
          const words = withoutCitations(ev.text);
          const spoken = { phase: 'speaking' as const, announcement: words.length > 240 ? `${words.slice(0, 240)}\u2026` : words };
          if (open) {
            return {
              ...state,
              ...spoken,
              streamId: undefined,
              entries: state.entries.map((e) => (e.id === state.streamId && e.kind === 'creature' ? { ...e, text: ev.text, streaming: false } : e)),
            };
          }
          return push(state, (id) => ({ id, kind: 'creature', text: ev.text, model: state.provider?.kind === 'live' }), spoken);
        }
        case 'approval.required': {
          if (state.entries.some((e) => e.kind === 'approval' && e.record.id === ev.approval.id)) return state;
          const record = ev.approval;
          // Approving runs this same request as an explicit control, which the server matches to the approval.
          const request: TurnRequest = {
            text: 'Yes, go ahead with that.',
            evidenceIds: [],
            invoke: { capability: record.capability, args: record.payload },
          };
          return push(
            state,
            (id) => ({ id, kind: 'approval', callId: ev.callId, record, request, status: 'pending' }),
            { phase: 'waiting', announcement: 'Waiting for your approval. Nothing has been sent.' },
          );
        }
        case 'receipt': {
          const said = `${ev.receipt.verb}: ${ev.receipt.status === 'confirmed' ? 'confirmed by reading it back' : 'not confirmed yet'}.`;
          // The approval card it answers: the same call, or, once approved, the same capability and destination
          // (an approved write runs in a later turn, so its call has a new ID).
          // shortcut: Receipt carries no approval ID, so two approved writes to one destination can swap receipts if they arrive out of order. Match on an approval ID once the contract has one.
          const home = state.entries.find(
            (e): e is Extract<Entry, { kind: 'approval' }> =>
              e.kind === 'approval' &&
              !e.receipt &&
              ((!!ev.callId && e.callId === ev.callId) ||
                (e.status === 'approved' && e.record.capability === ev.receipt.capability && e.record.target === ev.receipt.destination)),
          );
          if (home) {
            return {
              ...state,
              announcement: said,
              entries: state.entries.map((e) => (e.id === home.id && e.kind === 'approval' ? { ...e, receipt: ev.receipt, status: 'approved' } : e)),
            };
          }
          return push(state, (id) => ({ id, kind: 'receipt', callId: ev.callId, receipt: ev.receipt }), { announcement: said });
        }
        case 'work':
          return applyJob(state, ev.work, false);
        case 'turn.cancelled':
          return push(settled(dropStream(state)), (id) => ({ id, kind: 'notice', text: 'Stopped. Your draft is kept.' }), {
            busy: false,
            phase: 'idle',
            announcement: 'Stopped.',
          });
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
          return { ...settled(state), busy: false, phase: state.phase === 'speaking' ? 'speaking' : 'idle', announcement: n ? `${count(n, 'thing')} on the table.` : state.announcement };
        }
        case 'turn.failed':
          // Like a stop, a failure keeps no half message: the server stores none and a reload would not show it.
          return push(settled(dropStream(state)), (id) => ({ id, kind: 'notice', text: `${ev.message} Your draft is kept.` }), { busy: false, phase: 'idle', announcement: ev.message });
      }
      return state;
    }

    case 'aborted':
      return push(settled(dropStream(state)), (id) => ({ id, kind: 'notice', text: 'Stopped. Your draft is kept.' }), { busy: false, phase: 'idle', announcement: 'Stopped.' });

    case 'error':
      return push(settled(dropStream(state)), (id) => ({ id, kind: 'notice', text: `${action.message} Your draft is kept.` }), { busy: false, phase: 'idle', announcement: action.message });

    case 'stopping':
      return state.busy ? { ...state, stopping: true, announcement: 'Stopping.' } : state;

    case 'jobs':
      return action.jobs.reduce((s, job) => applyJob(s, job, true), state);

    case 'said':
      return push(state, (id) => ({ id, kind: 'creature', text: action.text }), { announcement: action.text });

    case 'workArtifact':
      return push(state, (id) => ({ id, kind: 'artifact', stored: action.stored, origin: 'work' }), {
        announcement: `${action.stored.artifact.title} came back.`,
      });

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
      return state.busy || state.streamId ? { ...settled(state), busy: false, phase: state.phase === 'speaking' ? 'speaking' : 'idle' } : state;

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
  /** `receipts`: verified outcomes of the call that made these items, shown beside them. */
  | { kind: 'spread'; key: string; items: SpreadItem[]; receipts: Receipt[] };

/**
 * Consecutive artifacts from the same call are one spread; each other entry stands alone.
 * A receipt joins the spread of its own call (before or after it arrives), so the outcome
 * sits beside the thing it changed.
 */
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
      blocks.push({ kind: 'spread', key: entry.id, items: [entry], receipts: [] });
    }
  }
  return blocks.filter((b) => {
    if (b.kind !== 'entry' || b.entry.kind !== 'receipt' || !b.entry.callId) return true;
    const callId = b.entry.callId;
    const home = blocks.find((o): o is Extract<Block, { kind: 'spread' }> => o.kind === 'spread' && o.items[0]?.callId === callId);
    if (!home) return true;
    home.receipts.push((b.entry as Extract<Entry, { kind: 'receipt' }>).receipt);
    return false;
  });
}

/** What the creature is doing right now, in words: a faculty in use, thinking, or waiting for the person. */
export function doingLine(state: EncounterState, titleOf: (capability: string) => string): string | undefined {
  const running = [...state.entries].reverse().find((e) => e.kind === 'step' && e.status === 'running');
  if (state.stopping) return 'Stopping\u2026';
  if (running && running.kind === 'step') return `Using ${titleOf(running.capability)}`;
  if (state.entries.some((e) => e.kind === 'approval' && (e.status === 'pending' || e.status === 'working'))) return 'Waiting for your answer';
  if (state.busy && state.phase === 'speaking') return 'Speaking';
  if (state.busy) return 'Thinking it over';
  return undefined;
}
