import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { Failure, SessionInfo, StoredArtifact, TurnRecord, TurnRequest } from '../shared/contracts';
import { fetchEncounter, fetchSession, listExhibits, resetHabitat, saveExhibit, selectHabitat, sendTurn, textArgument } from './api';
import { ArtifactView } from './artifacts/registry';

// Minimal foundation shell. The encounter UI belongs to the experience specialist.

type Entry =
  | { kind: 'person'; text: string }
  | { kind: 'creature'; text: string }
  | { kind: 'status'; text: string }
  | { kind: 'failure'; failure: Failure }
  | { kind: 'artifact'; stored: StoredArtifact };

/** Rebuild transcript entries from persisted turns (no inference). */
function replay(turns: TurnRecord[]): Entry[] {
  return turns.flatMap((t) => {
    const out: Entry[] = t.messages.map((m) => ({ kind: m.role === 'person' ? 'person' : 'creature', text: m.text }) as Entry);
    for (const c of t.toolCalls) if (c.failure) out.push({ kind: 'failure', failure: c.failure });
    for (const a of t.artifacts) out.push({ kind: 'artifact', stored: a });
    return out;
  });
}

export function App() {
  const [session, setSession] = useState<SessionInfo>();
  const [error, setError] = useState<string>();
  const [draft, setDraft] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const [exhibits, setExhibits] = useState<StoredArtifact[]>([]);

  const load = useCallback(async (s?: SessionInfo) => {
    const info = s ?? (await fetchSession());
    setSession(info);
    setEntries(replay((await fetchEncounter()).turns));
    setExhibits((await listExhibits()).exhibits);
    setPicked([]);
  }, []);

  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
  }, [load]);

  const add = (e: Entry) => setEntries((list) => [...list, e]);

  async function run(turn: TurnRequest) {
    const ac = new AbortController();
    abortRef.current = ac;
    setBusy(true);
    add({ kind: 'person', text: turn.text });
    try {
      for await (const ev of sendTurn(turn, ac.signal)) {
        if (ev.type === 'text') add({ kind: 'creature', text: ev.text });
        else if (ev.type === 'tool.started') add({ kind: 'status', text: 'Looking…' });
        else if (ev.type === 'tool.failed') add({ kind: 'failure', failure: ev.failure });
        else if (ev.type === 'artifact') add({ kind: 'artifact', stored: ev.stored });
        else if (ev.type === 'turn.failed') add({ kind: 'status', text: ev.message });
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

  async function keepExhibit() {
    const title = draft.trim() || 'Exhibit';
    try {
      const saved = await saveExhibit({ title, artifactIds: picked });
      setExhibits((list) => [saved, ...list]);
      setPicked([]);
    } catch (e) {
      add({ kind: 'status', text: (e as Error).message });
    }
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
          <label>
            Habitat{' '}
            <select value={session.habitat.id} disabled={busy} onChange={(e) => void selectHabitat(e.target.value).then(load)}>
              {session.habitats.map((h) => (
                <option key={h.id} value={h.id}>{h.name} · {h.city}</option>
              ))}
            </select>
          </label>{' '}
          <span className="badge">{session.habitat.dataOrigin}</span>{' '}
          <button type="button" disabled={busy} onClick={() => { if (confirm(`Reset ${session.habitat.name}? This deletes its conversation and exhibits and restores its starting history.`)) void resetHabitat().then(() => load()); }}>
            Reset habitat
          </button>
        </p>
        <p className="provider">
          <span className={`badge badge-${session.provider.kind}`}>{session.provider.label}</span>
        </p>
      </header>

      {exhibits.length ? (
        <details className="exhibits">
          <summary>Saved exhibits ({exhibits.length})</summary>
          <ul>
            {exhibits.map((x) => (
              <li key={x.artifact.id}>
                <ArtifactView stored={x} />
                {x.artifact.kind === 'exhibit' ? (
                  <ul>
                    {x.artifact.payload.items.map((it, j) => (
                      <li key={j}>
                        {it.source.url ? <a href={it.source.url} target="_blank" rel="noreferrer">{it.title}</a> : it.title} · {it.source.name}
                        {it.note ? ` · “${it.note}”` : ''}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <ol className="transcript" aria-live="polite">
        {entries.map((e, i) => (
          <li key={i} className={`entry entry-${e.kind}`}>
            {e.kind === 'artifact' ? (
              <>
                <ArtifactView stored={e.stored} />
                {e.stored.artifact.kind === 'image' ? (
                  <label>
                    <input
                      type="checkbox"
                      checked={picked.includes(e.stored.artifact.id)}
                      onChange={(ev) => setPicked((p) => (ev.target.checked ? [...p, e.stored.artifact.id] : p.filter((x) => x !== e.stored.artifact.id)))}
                    />{' '}
                    Add to exhibit
                  </label>
                ) : null}
              </>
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
              onClick={() => void run({ text: draft.trim(), evidenceIds: [], invoke: { capability: organ.name, args: { [arg]: draft.trim() } } })}
            >
              {organ.title}
            </button>
          ))}
          {picked.length ? (
            <button type="button" disabled={busy} onClick={() => void keepExhibit()} title="Uses the message box text as the exhibit title">
              Save exhibit ({picked.length})
            </button>
          ) : null}
          {busy ? <button type="button" onClick={() => abortRef.current?.abort()}>Stop</button> : null}
        </div>
      </form>
    </main>
  );
}
