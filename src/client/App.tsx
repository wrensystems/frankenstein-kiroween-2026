import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Failure, SessionInfo, StoredArtifact, TurnRequest } from '../shared/contracts';
import { fetchSession, sendTurn, textArgument } from './api';
import { ArtifactView } from './artifacts/registry';

type Entry =
  | { kind: 'person'; text: string }
  | { kind: 'creature'; text: string }
  | { kind: 'status'; text: string }
  | { kind: 'failure'; failure: Failure }
  | { kind: 'artifact'; stored: StoredArtifact };

export function App() {
  const [session, setSession] = useState<SessionInfo>();
  const [error, setError] = useState<string>();
  const [draft, setDraft] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    fetchSession().then(setSession, (e: Error) => setError(e.message));
  }, []);

  const add = (e: Entry) => setEntries((list) => [...list, e]);

  async function run(turn: TurnRequest) {
    const ac = new AbortController();
    abortRef.current = ac;
    setBusy(true);
    add({ kind: 'person', text: turn.text });
    try {
      for await (const ev of sendTurn(turn, ac.signal)) {
        switch (ev.type) {
          case 'text':
            add({ kind: 'creature', text: ev.text });
            break;
          case 'tool.started':
            add({ kind: 'status', text: 'Looking…' });
            break;
          case 'tool.failed':
            add({ kind: 'failure', failure: ev.failure });
            break;
          case 'artifact':
            add({ kind: 'artifact', stored: ev.stored });
            break;
          case 'turn.failed':
            add({ kind: 'status', text: ev.message });
            break;
          default:
            break;
        }
      }
      setDraft('');
    } catch (e) {
      add({ kind: 'status', text: ac.signal.aborted ? 'Stopped. Your draft is kept.' : `${(e as Error).message}. Your draft is kept.` });
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (text) void run({ text, evidenceIds: [] });
  }

  if (error) return <main className="encounter"><p role="alert">{error}</p></main>;
  if (!session) return <main className="encounter"><p>Waking…</p></main>;

  const tools = session.organs
    .map((o) => ({ organ: o, arg: textArgument(o.argsSchema) }))
    .filter((t): t is { organ: typeof t.organ; arg: string } => !!t.arg && t.organ.connection.state === 'ready');

  return (
    <main className="encounter">
      <header className="encounter-header">
        <h1>Frankenstein</h1>
        <p className="habitat">
          Habitat: {session.habitat.name} · {session.habitat.city} · <span className="badge">{session.habitat.dataOrigin}</span>
        </p>
        <p className="provider">
          <span className={`badge badge-${session.provider.kind}`}>{session.provider.label}</span>
        </p>
      </header>

      <ol className="transcript" aria-live="polite">
        {entries.map((e, i) => (
          <li key={i} className={`entry entry-${e.kind}`}>
            {e.kind === 'artifact' ? (
              <ArtifactView stored={e.stored} />
            ) : e.kind === 'failure' ? (
              <p role="alert">
                {e.failure.message}
                {e.failure.nextStep ? ` ${e.failure.nextStep}` : ''}
              </p>
            ) : (
              <p>{e.text}</p>
            )}
          </li>
        ))}
      </ol>

      <form className="composer" onSubmit={submit}>
        <label htmlFor="draft">Message</label>
        <textarea id="draft" value={draft} rows={2} onChange={(e) => setDraft(e.target.value)} maxLength={4000} />
        <div className="controls">
          <button type="submit" disabled={busy || !draft.trim()}>Send</button>
          {tools.map(({ organ, arg }) => (
            <button
              key={organ.name}
              type="button"
              disabled={busy || !draft.trim()}
              title={organ.description}
              onClick={() =>
                void run({ text: draft.trim(), evidenceIds: [], invoke: { capability: organ.name, args: { [arg]: draft.trim() } } })
              }
            >
              {organ.title}
            </button>
          ))}
          {busy ? (
            <button type="button" onClick={() => abortRef.current?.abort()}>
              Stop
            </button>
          ) : null}
        </div>
      </form>
    </main>
  );
}
