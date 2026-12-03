import {
  ApiPaths,
  EncounterHistory,
  ExhibitList,
  ProviderBudget,
  ResetResponse,
  SessionInfo,
  StoredArtifact,
  TurnEvent,
  type ExhibitSaveRequest,
  type TurnRequest,
} from '../shared/contracts';

/** Typed same-origin JSON call; every response is validated against the shared contract. */
async function call<T>(path: string, parse: (v: unknown) => T, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: init?.body ? { 'content-type': 'application/json', ...init.headers } : init?.headers,
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
    throw new Error(body.message ?? body.error ?? `HTTP ${res.status}`);
  }
  return parse(await res.json());
}

export const fetchSession = () => call(ApiPaths.session, SessionInfo.parse);
export const fetchEncounter = () => call(ApiPaths.encounter, EncounterHistory.parse);
export const selectHabitat = (habitatId: string) =>
  call(ApiPaths.selectHabitat, SessionInfo.parse, { method: 'POST', body: JSON.stringify({ habitatId }) });
export const resetHabitat = () => call(ApiPaths.resetHabitat, ResetResponse.parse, { method: 'POST' });
export const saveExhibit = (req: ExhibitSaveRequest) =>
  call(ApiPaths.exhibits, StoredArtifact.parse, { method: 'POST', body: JSON.stringify(req) });
export const listExhibits = () => call(ApiPaths.exhibits, ExhibitList.parse);
export const getExhibit = (id: string) => call(ApiPaths.exhibit.replace(':artifactId', encodeURIComponent(id)), StoredArtifact.parse);

/** Send a turn and yield validated streamed events (NDJSON). */
export async function* sendTurn(turn: TurnRequest, signal?: AbortSignal): AsyncGenerator<TurnEvent> {
  const res = await fetch(ApiPaths.turns, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(turn),
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`Turn failed: HTTP ${res.status}`);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buffer += value;
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) yield TurnEvent.parse(JSON.parse(line));
    }
    if (done) break;
  }
}

/**
 * Stop a running turn. The server aborts the model call and any lookup, drops the
 * unfinished message (discard streamed `text.delta`s not followed by `text`) and
 * ends the stream with `turn.cancelled`. Also abort the stream's own signal.
 */
export const cancelTurn = (turnId: string) =>
  call(ApiPaths.cancelTurn.replace(':turnId', encodeURIComponent(turnId)), (v) => ({ turnId: String((v as { turnId?: unknown }).turnId) }), { method: 'POST' });

/**
 * The Stop button: ask the server to cancel the turn (so the model call stops
 * and charges no further), then abort the local stream. `turnId` comes from the
 * stream's `turn.accepted`; before it arrives only the local abort is possible.
 * A turn that already finished answers 404/409, which is fine.
 */
export async function stopTurn(turnId: string | undefined, local: AbortController): Promise<void> {
  try {
    if (turnId) await call(ApiPaths.cancelTurn.replace(':turnId', encodeURIComponent(turnId)), () => undefined, { method: 'POST', signal: AbortSignal.timeout(3000) });
  } catch {
    // Already finished, unknown, or the server is unreachable: the local abort below still closes the stream.
  } finally {
    local.abort();
  }
}

/** What is left of the shared provider budget (maxUsd - reservedUsd - spentUsd). */
export const fetchInferenceBudget = () => call(ApiPaths.inferenceBudget, ProviderBudget.parse);

/**
 * The single required string argument of a tool's input schema, if it has
 * exactly one. Lets the message box drive any such tool without naming it.
 */
export function textArgument(argsSchema: Record<string, unknown>): string | undefined {
  const props = (argsSchema.properties ?? {}) as Record<string, { type?: string }>;
  const required = (argsSchema.required ?? []) as string[];
  const strings = required.filter((k) => props[k]?.type === 'string');
  return strings.length === 1 ? strings[0] : undefined;
}
