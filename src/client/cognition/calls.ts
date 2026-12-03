import { z } from 'zod';
import {
  ApiError,
  ApiPaths,
  ClaimDetail,
  ClaimRecord,
  InferenceGrant,
  InvitationRecord,
  JobRecord,
  ProviderBudget,
  QuietHours,
  RetrievalResult,
  StoredArtifact,
  type ClaimAction,
  type InvitationAction,
} from '../../shared/contracts';
import { plainIssues } from '../../shared/plain';

/**
 * The experience lane's calls to the memory, work and invitation routes and the
 * turn cancel route. They live here, not in api.ts (another lane's file), and
 * validate every response against the shared contract like api.ts does.
 * shortcut: move into api.ts once the live-mind lane agrees; nothing else changes.
 */

/** The route is not served by this build yet (404 or 501). The screen says so and names the next step. */
export class NotConnected extends Error {
  constructor() {
    super('That part of me is not connected in this build yet.');
    this.name = 'NotConnected';
  }
}

async function call<T>(path: string, parse: (v: unknown) => T, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method,
    credentials: 'same-origin',
    headers: init?.body === undefined ? undefined : { 'content-type': 'application/json' },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (res.status === 404 || res.status === 501) throw new NotConnected();
  if (!res.ok) {
    const err = ApiError.safeParse(await res.json().catch(() => undefined));
    if (!err.success) throw new Error(`HTTP ${res.status}`);
    throw new Error(err.data.message ?? (err.data.issues?.length ? plainIssues(err.data.issues) : err.data.error));
  }
  return parse(await res.json());
}

const id = (path: string, key: string, value: string) => path.replace(`:${key}`, encodeURIComponent(value));

// --- turns ---------------------------------------------------------------

/** Ask the server to stop a running turn. Resolves true when it accepted; false when it could not (the caller then drops the connection itself). */
export async function cancelTurn(turnId: string): Promise<boolean> {
  try {
    const res = await fetch(id(ApiPaths.cancelTurn, 'turnId', turnId), { method: 'POST', credentials: 'same-origin' });
    return res.status === 202 || res.ok;
  } catch {
    return false;
  }
}

// --- memory --------------------------------------------------------------

export const recall = (text: string) =>
  call(ApiPaths.recall, RetrievalResult.parse, { method: 'POST', body: { text: text.slice(0, 4000), limit: 8 } });
export const listClaims = (status: 'active' | 'withdrawn' | 'superseded' = 'active') =>
  call(`${ApiPaths.claims}?status=${status}`, z.object({ claims: z.array(ClaimRecord) }).parse);
export const getClaim = (claimId: string) => call(id(ApiPaths.claim, 'claimId', claimId), ClaimDetail.parse);
export const claimAction = (claimId: string, action: ClaimAction) =>
  call(id(ApiPaths.claimAction, 'claimId', claimId), ClaimDetail.parse, { method: 'POST', body: action });

// --- work and invitations ------------------------------------------------

export const listJobs = () => call(ApiPaths.jobs, z.object({ jobs: z.array(JobRecord) }).parse);
export const listInvitations = () => call(ApiPaths.invitations, z.object({ invitations: z.array(InvitationRecord) }).parse);
export const invitationAction = (invitationId: string, action: InvitationAction) =>
  call(id(ApiPaths.invitation, 'invitationId', invitationId), InvitationRecord.parse, { method: 'POST', body: action });
export const getQuietHours = () => call(ApiPaths.quietHours, QuietHours.nullable().parse);

// --- artifacts and spend ---------------------------------------------------

export const listArtifacts = () => call(ApiPaths.artifacts, z.object({ artifacts: z.array(StoredArtifact) }).parse);
export const getArtifact = (artifactId: string) => call(id(ApiPaths.artifact, 'artifactId', artifactId), StoredArtifact.parse);
export const getBudget = () => call(ApiPaths.inferenceBudget, ProviderBudget.parse);
export const listGrants = () => call(ApiPaths.inferenceGrants, z.object({ grants: z.array(InferenceGrant) }).parse);
