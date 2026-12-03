import { SessionInfo, TurnEvent, type TurnRequest } from '../shared/contracts';

export async function fetchSession(): Promise<SessionInfo> {
  const res = await fetch('/api/session', { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`Session failed: HTTP ${res.status}`);
  return SessionInfo.parse(await res.json());
}

/** Send a turn and yield validated streamed events (NDJSON). */
export async function* sendTurn(turn: TurnRequest, signal?: AbortSignal): AsyncGenerator<TurnEvent> {
  const res = await fetch('/api/turns', {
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
 * The single required string argument of a tool's input schema, if it has
 * exactly one. Lets the message box drive any such tool without naming it.
 */
export function textArgument(argsSchema: Record<string, unknown>): string | undefined {
  const props = (argsSchema.properties ?? {}) as Record<string, { type?: string }>;
  const required = (argsSchema.required ?? []) as string[];
  const strings = required.filter((k) => props[k]?.type === 'string');
  return strings.length === 1 ? strings[0] : undefined;
}
