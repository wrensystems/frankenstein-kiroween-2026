import { useCallback, useEffect, useReducer, useRef } from 'react';
import type { ApprovalRecord, StoredArtifact, TurnRequest, WorkUpdate } from '../../shared/contracts';
import { fetchEncounter, sendTurn } from '../api';
import { cancelTurn } from '../cognition/calls';
import { initialState, reduce } from './state';

/** How long the creature stays in its speaking pose after the last word. */
const SPEAKING_MS = 1800;
/** How long the server gets to confirm a cancel before the connection is dropped. */
const STOP_GRACE_MS = 2500;

export type RunResult = 'ok' | 'failed' | 'stopped';

/**
 * The one continuing encounter: history replay on load (no inference), then each
 * turn streamed into the same list. A turn that fails or is stopped leaves what
 * arrived in place and tells the caller to keep the draft.
 */
export function useEncounter() {
  const [state, dispatch] = useReducer(reduce, initialState);
  const abortRef = useRef<AbortController | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  /** Clear the table and replay what the server holds for the current habitat. No inference runs. */
  const reload = useCallback(async () => {
    dispatch({ type: 'clear' });
    try {
      dispatch({ type: 'history', history: await fetchEncounter() });
    } catch {
      dispatch({ type: 'historyFailed' });
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (state.phase !== 'speaking' || state.busy) return;
    const t = window.setTimeout(() => dispatch({ type: 'settle' }), SPEAKING_MS);
    return () => window.clearTimeout(t);
  }, [state.phase, state.busy, state.seq]);

  const run = useCallback(async (turn: TurnRequest, opts: { echo?: boolean; attachments?: StoredArtifact[] } = {}): Promise<RunResult> => {
    const ac = new AbortController();
    abortRef.current = ac;
    dispatch({ type: 'sent', turn, echo: opts.echo ?? true, attachments: opts.attachments ?? [] });
    let failed = false;
    let cancelled = false;
    try {
      for await (const event of sendTurn(turn, ac.signal)) {
        if (event.type === 'tool.failed' || event.type === 'turn.failed') failed = true;
        if (event.type === 'turn.cancelled') cancelled = true;
        dispatch({ type: 'event', event });
      }
      dispatch({ type: 'ended' });
      return cancelled ? 'stopped' : failed ? 'failed' : 'ok';
    } catch (e) {
      if (ac.signal.aborted) {
        dispatch({ type: 'aborted' });
        return 'stopped';
      }
      // A schema failure carries a JSON dump of issues; the person gets a plain sentence.
      const err = e as Error;
      const message = err.name === 'ZodError' || err instanceof SyntaxError ? 'Something came back in a shape I did not expect.' : err.message;
      dispatch({ type: 'error', message });
      return 'failed';
    } finally {
      abortRef.current = null;
    }
  }, []);

  /**
   * Stop the running turn. The server is asked first so it stops work and says so in the stream;
   * if it cannot, or says nothing within a moment, the connection is dropped here.
   */
  const stop = useCallback(() => {
    const ac = abortRef.current;
    if (!ac) return;
    const turnId = stateRef.current.turnId;
    dispatch({ type: 'stopping' });
    if (!turnId) return ac.abort();
    void cancelTurn(turnId).then((ok) => (ok ? window.setTimeout(() => ac.abort(), STOP_GRACE_MS) : ac.abort()));
  }, []);
  const reopen = useCallback((stored: StoredArtifact) => dispatch({ type: 'reopen', stored }), []);
  const notify = useCallback((text: string) => dispatch({ type: 'notice', text }), []);
  /** Background jobs seen by polling, and what they produced. */
  const seeJobs = useCallback((jobs: WorkUpdate[]) => dispatch({ type: 'jobs', jobs }), []);
  const say = useCallback((text: string) => dispatch({ type: 'said', text }), []);
  const bringBack = useCallback((stored: StoredArtifact) => dispatch({ type: 'workArtifact', stored }), []);
  const holdForApproval = useCallback((record: ApprovalRecord, request: TurnRequest) => dispatch({ type: 'approval', record, request }), []);
  const setApproval = useCallback(
    (id: string, status: 'pending' | 'working' | 'approved' | 'declined' | 'failed', error?: string) =>
      dispatch({ type: 'approvalState', id, status, error }),
    [],
  );

  return { state, run, stop, reopen, reload, notify, holdForApproval, setApproval, seeJobs, bringBack, say };
}
