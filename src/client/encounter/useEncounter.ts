import { useCallback, useEffect, useReducer, useRef } from 'react';
import type { ApprovalRecord, StoredArtifact, TurnRequest } from '../../shared/contracts';
import { fetchEncounter, sendTurn } from '../api';
import { initialState, reduce } from './state';

/** How long the creature stays in its speaking pose after the last word. */
const SPEAKING_MS = 1800;

export type RunResult = 'ok' | 'failed' | 'stopped';

/**
 * The one continuing encounter: history replay on load (no inference), then each
 * turn streamed into the same list. A turn that fails or is stopped leaves what
 * arrived in place and tells the caller to keep the draft.
 */
export function useEncounter() {
  const [state, dispatch] = useReducer(reduce, initialState);
  const abortRef = useRef<AbortController | null>(null);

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
    try {
      for await (const event of sendTurn(turn, ac.signal)) {
        if (event.type === 'tool.failed' || event.type === 'turn.failed') failed = true;
        dispatch({ type: 'event', event });
      }
      dispatch({ type: 'ended' });
      return failed ? 'failed' : 'ok';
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

  const stop = useCallback(() => abortRef.current?.abort(), []);
  const reopen = useCallback((stored: StoredArtifact) => dispatch({ type: 'reopen', stored }), []);
  const notify = useCallback((text: string) => dispatch({ type: 'notice', text }), []);
  const holdForApproval = useCallback((record: ApprovalRecord, request: TurnRequest) => dispatch({ type: 'approval', record, request }), []);
  const setApproval = useCallback(
    (id: string, status: 'pending' | 'working' | 'approved' | 'declined' | 'failed', error?: string) =>
      dispatch({ type: 'approvalState', id, status, error }),
    [],
  );

  return { state, run, stop, reopen, reload, notify, holdForApproval, setApproval };
}
