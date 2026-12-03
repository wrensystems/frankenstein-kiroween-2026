import { OrganFailure, type Failure } from '../../shared/contracts';
import { ConnectorError } from './mcp';

/** How a failed or refused write is to be treated. */
export type WriteFailure =
  /** Nothing was written. The same intent may be tried again. */
  | { kind: 'rejected'; failure: Failure }
  /** The request left and the outcome is unknown. Never write again until reviewed. */
  | { kind: 'uncertain'; reason: string };

export function connectorFailure(err: ConnectorError, label: string, reconnectStep: string): Failure {
  switch (err.kind) {
    case 'unlinked':
      return { state: 'unlinked', message: err.message, nextStep: `Link ${label} to continue.` };
    case 'expired':
      return { state: 'auth_expired', message: `${label} no longer accepts this connection.`, nextStep: reconnectStep };
    case 'forbidden':
      return { state: 'permission_missing', message: err.message, nextStep: reconnectStep };
    case 'rate_limited':
      return { state: 'quota', message: err.message, retryAfterMs: err.retryAfterMs, nextStep: 'Wait a minute, then try again.' };
    case 'timeout':
      return { state: 'timeout', message: err.message };
    case 'invalid_result':
      return { state: 'invalid_result', message: err.message };
    default:
      return { state: 'unavailable', message: err.message, nextStep: `Try ${label} again in a moment.` };
  }
}

/** A read has no effect to protect, so every connector error is just a failure. */
export function readFailure(err: unknown, label: string, reconnectStep: string): never {
  if (err instanceof ConnectorError) throw new OrganFailure(connectorFailure(err, label, reconnectStep));
  throw err;
}

/** A write that failed before leaving is rejected; one that left without an answer is uncertain. */
export function writeFailure(err: unknown, label: string, reconnectStep: string): WriteFailure {
  if (!(err instanceof ConnectorError)) throw err;
  if (!err.sent) return { kind: 'rejected', failure: connectorFailure(err, label, reconnectStep) };
  return { kind: 'uncertain', reason: err.message };
}
