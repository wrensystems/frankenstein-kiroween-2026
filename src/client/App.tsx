import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ExhibitSaveRequest, SessionInfo, StoredArtifact, TurnRequest } from '../shared/contracts';
import { fetchSession, listExhibits, resetHabitat, saveExhibit, selectHabitat, textArgument } from './api';
import { Encounter } from './encounter/Encounter';
import { Arrival } from './encounter/Arrival';
import { Composer, type QuickTool } from './encounter/Composer';
import { Presence } from './encounter/Presence';
import { ActionsContext, type EncounterActions } from './encounter/actions';
import { posture, type Entry } from './encounter/state';
import { useEncounter } from './encounter/useEncounter';
import { HabitatSheet } from './habitat/HabitatSheet';
import { Shelf, type ShelfStatus } from './shelf/Shelf';
import { WhatCanWeDo } from './what-can-we-do/WhatCanWeDo';
import '@fontsource/spectral/400.css';
import '@fontsource/spectral/500.css';
import '@fontsource/spectral/400-italic.css';
import '@fontsource/atkinson-hyperlegible-next/400.css';
import '@fontsource/atkinson-hyperlegible-next/700.css';
import './theme/tokens.css';
import './theme/base.css';

export function App() {
  const [session, setSession] = useState<SessionInfo>();
  const [error, setError] = useState<string>();
  const { state, run, stop, reopen, reload } = useEncounter();
  const [draft, setDraft] = useState('');
  const [focused, setFocused] = useState(false);
  const [attachments, setAttachments] = useState<StoredArtifact[]>([]);
  const [sheet, setSheet] = useState<'none' | 'can' | 'shelf' | 'where'>('none');
  const [exhibits, setExhibits] = useState<StoredArtifact[]>([]);
  const [shelfStatus, setShelfStatus] = useState<ShelfStatus>('loading');
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const [shelfNote, setShelfNote] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    fetchSession().then(setSession, (e: Error) => setError(e.message));
  }, []);

  const loadShelf = useCallback(() => {
    setShelfStatus('loading');
    listExhibits().then(
      (list) => {
        setExhibits(list.exhibits);
        setShelfStatus('ready');
      },
      () => setShelfStatus('unavailable'),
    );
  }, []);
  useEffect(loadShelf, [loadShelf]);

  const organs = session?.organs ?? [];
  const titles = useMemo(() => new Map(organs.map((o) => [o.name, o.title])), [organs]);
  const titleOf = useCallback((capability: string) => titles.get(capability) ?? capability, [titles]);

  /** Faculties that take exactly one line of text and are ready. */
  const textTools = useMemo(
    () =>
      organs
        .map((o) => ({ organ: o, arg: textArgument(o.argsSchema) }))
        .filter((t): t is { organ: (typeof organs)[number]; arg: string } => !!t.arg && t.organ.connection.state === 'ready'),
    [organs],
  );
  const artFinder = textTools.find((t) => t.organ.artifactKinds.some((k) => k === 'image' || k === 'exhibit'));

  async function send(turn: TurnRequest, opts: { echo?: boolean; fromDraft?: boolean } = {}) {
    const files = opts.fromDraft ? attachments : [];
    const result = await run({ ...turn, evidenceIds: files.map((a) => a.artifact.id) }, { echo: opts.echo, attachments: files });
    if (opts.fromDraft && result === 'ok') {
      setDraft('');
      setAttachments([]);
    }
  }

  const actions: EncounterActions = useMemo(
    () => ({
      busy: state.busy,
      keptIds: kept,
      invoke: (capability, args, text) => void run({ text, evidenceIds: [], invoke: { capability, args } }),
      saveExhibit: async (req: ExhibitSaveRequest) => {
        const stored = await saveExhibit(req);
        setKept((k) => new Set([...k, ...req.artifactIds]));
        setExhibits((list) => [stored, ...list]);
        setShelfStatus('ready');
        setShelfNote(`Kept: ${stored.artifact.title}.`);
        return stored;
      },
    }),
    [run, state.busy, kept],
  );

  if (error)
    return (
      <main className="table table--plain">
        <p role="alert" className="notice">
          I cannot reach the server: {error}
        </p>
      </main>
    );
  if (!session)
    return (
      <main className="table table--plain">
        <p role="status" className="marginalia">
          Waking up&hellip;
        </p>
      </main>
    );

  const phase = posture(state, focused && draft.trim().length > 0);
  const provider = state.provider ?? session.provider;
  const quickTools: (QuickTool & { arg: string })[] =
    provider.kind === 'fixture' ? textTools.map(({ organ, arg }) => ({ capability: organ.name, title: organ.title, description: organ.description, arg })) : [];

  const retry = (entry: Extract<Entry, { kind: 'step' }>) => {
    if (entry.retry) void run(entry.retry, { echo: false });
  };

  return (
    <ActionsContext.Provider value={actions}>
      <div className="table">
        <a className="skip-link" href="#draft">
          Skip to the message box
        </a>

        <header className="mast">
          <h1 className="mast__name">Frankenstein</h1>
          <p className="mast__where">
            <button type="button" className="mast__place" aria-haspopup="dialog" onClick={() => setSheet('where')}>
              {session.habitat.name} <span aria-hidden="true">&middot;</span> {session.habitat.dataOrigin === 'fictional' ? 'fictional habitat' : `${session.habitat.dataOrigin} data`}
              <span className="sr-only">. Change habitat or start over</span>
            </button>
          </p>
          <nav className="mast__tools" aria-label="Tools">
            <button type="button" className="btn btn--quiet" aria-haspopup="dialog" onClick={() => setSheet('can')}>
              What can we do?
            </button>
            <button type="button" className="btn btn--ghost" aria-haspopup="dialog" onClick={() => setSheet('shelf')}>
              Kept{shelfStatus === 'ready' ? ` (${exhibits.length})` : ''}
            </button>
          </nav>
        </header>

        <main className="encounter" id="encounter">
          <Presence phase={phase} provider={provider} />
          <Encounter
            entries={state.entries}
            busy={state.busy}
            titleOf={titleOf}
            onStop={stop}
            onRetry={retry}
            arrival={
              state.loaded ? (
                <Arrival
                  provider={provider}
                  artFinder={artFinder?.organ}
                  busy={state.busy}
                  onTalk={() => inputRef.current?.focus()}
                  onFindArt={(text) =>
                    artFinder && void run({ text, evidenceIds: [], invoke: { capability: artFinder.organ.name, args: { [artFinder.arg]: text } } })
                  }
                />
              ) : (
                <p role="status" className="marginalia">
                  Looking back through what we have said&hellip;
                </p>
              )
            }
          />
        </main>

        <Composer
          draft={draft}
          onDraft={setDraft}
          busy={state.busy}
          onSend={() => void send({ text: draft.trim(), evidenceIds: [] }, { fromDraft: true })}
          onStop={stop}
          onFocusChange={setFocused}
          attachments={attachments}
          onAttach={(s) => setAttachments((list) => [...list, s])}
          onDetach={(id) => setAttachments((list) => list.filter((a) => a.artifact.id !== id))}
          quickTools={quickTools}
          onQuickTool={(t) => {
            const q = quickTools.find((x) => x.capability === t.capability);
            if (q) void send({ text: draft.trim(), evidenceIds: [], invoke: { capability: q.capability, args: { [q.arg]: draft.trim() } } }, { fromDraft: true });
          }}
          inputRef={inputRef}
        />

        <div className="sr-only" role="status" aria-live="polite">
          {state.announcement}
        </div>
        <div className="sr-only" role="status" aria-live="polite">
          {shelfNote}
        </div>

        <WhatCanWeDo
          open={sheet === 'can'}
          onClose={() => setSheet('none')}
          organs={organs}
          provider={provider}
          observed={state.observed}
          busy={state.busy}
          onTry={(capability, arg, text) => {
            setSheet('none');
            void run({ text, evidenceIds: [], invoke: { capability, args: { [arg]: text } } });
          }}
        />
        <HabitatSheet
          open={sheet === 'where'}
          onClose={() => setSheet('none')}
          habitats={session.habitats}
          current={session.habitat}
          busy={state.busy}
          onSelect={async (id) => {
            setSession(await selectHabitat(id));
            setAttachments([]);
            setKept(new Set());
            await Promise.all([reload(), loadShelf()]);
          }}
          onReset={async () => {
            await resetHabitat();
            setSession(await fetchSession());
            setKept(new Set());
            await Promise.all([reload(), loadShelf()]);
          }}
        />
        <Shelf
          open={sheet === 'shelf'}
          onClose={() => setSheet('none')}
          status={shelfStatus}
          exhibits={exhibits}
          onOpen={reopen}
          onRetry={loadShelf}
        />
      </div>
    </ActionsContext.Provider>
  );
}
