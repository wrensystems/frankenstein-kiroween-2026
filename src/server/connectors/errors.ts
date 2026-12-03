import { OrganFailure, type Failure } from '../../shared/contracts';
import { ConnectorError, connectorFailure } from './mcp';

/** How a failed or refused write is to be treated. */
export type WriteFailure =
  /** Nothing was written. The same intent may be tried again. */
  | { kind: 'rejected'; failure: Failure }
  /** The request left and the outcome is unknown. Never write again until reviewed. */
  | { kind: 'uncertain'; reason: string };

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
