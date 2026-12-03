import { ApiError, ApiPaths, ApprovalRecord, type OrganDescription } from '../../shared/contracts';

/**
 * Writes and delegations are never run on a bare click. The server previews the
 * exact action (target and payload), the person approves that preview, and only
 * then is the same request sent. These are the two person-facing calls.
 */

/** Does running this capability change something outside the app? */
export const needsApproval = (o: Pick<OrganDescription, 'effect'>) => o.effect === 'write' || o.effect === 'delegate';

async function post(path: string, body?: unknown): Promise<ApprovalRecord> {
  const res = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const err = ApiError.safeParse(await res.json().catch(() => undefined));
    if (!err.success) throw new Error(`HTTP ${res.status}`);
    // A refused argument list names what was wrong; say that instead of the error code.
    const why = (err.data.issues ?? []).map((i) => (i && typeof i === 'object' && 'message' in i ? String((i as { message: unknown }).message) : '')).filter(Boolean);
    throw new Error(err.data.message ?? (why.length ? why.join('; ') : err.data.error));
  }
  return ApprovalRecord.parse(await res.json());
}

export const previewApproval = (capability: string, args: unknown) => post(ApiPaths.approvals, { capability, args });
export const approve = (id: string) => post(ApiPaths.approve.replace(':approvalId', encodeURIComponent(id)));
