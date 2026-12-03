import { cancelTurn } from './calls';

/**
 * Stop a running turn. The server is asked first (POST /api/turns/:turnId/cancel) so it stops
 * the model call it is paying for and says so in the stream; the local reader is dropped only
 * when the server cannot be asked (no turn ID yet, or the call fails) or says nothing within
 * `graceMs`.
 */
export async function stopTurn(turnId: string | undefined, abort: () => void, graceMs: number): Promise<void> {
  if (!turnId || !(await cancelTurn(turnId))) return abort();
  setTimeout(abort, graceMs);
}
