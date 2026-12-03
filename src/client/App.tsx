import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ExhibitSaveRequest, SessionInfo, StoredArtifact, TurnRequest } from '../shared/contracts';
import { fetchSession, listExhibits, resetHabitat, saveExhibit, selectHabitat } from './api';
import { listArtifacts } from './cognition/calls';
import { Invitations } from './cognition/Invitations';
import { MemorySheet } from './cognition/MemorySheet';
import { inQuietHours, visibleInvitations } from './cognition/quiet';
import { useBackground } from './cognition/useBackground';
import { approve, needsApproval, previewApproval } from './encounter/approvals';
import { freeTextArg } from './encounter/tools';
import { Encounter } from './encounter/Encounter';
import { Arrival } from './encounter/Arrival';
import { Composer, type QuickTool } from './encounter/Composer';
import { Presence } from './encounter/Presence';
import { ActionsContext, type EncounterActions } from './encounter/actions';
import { doingLine, posture, type Entry } from './encounter/state';
import { useEncounter } from './encounter/useEncounter';
import { HabitatSheet } from './habitat/HabitatSheet';
import { Shelf, type ShelfStatus } from './shelf/Shelf';
import { hostsOf } from './components/format';
import { WhatCanWeDo, howItRuns } from './what-can-we-do/WhatCanWeDo';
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
  const { state, run, stop, reopen, reload, notify, holdForApproval, setApproval, seeJobs, bringBack, say } = useEncounter();
  const [draft, setDraft] = useState('');
  const [focused, setFocused] = useState(false);
  const [attachments, setAttachments] = useState<StoredArtifact[]>([]);
  const [trayOpen, setTrayOpen] = useState(false);
  const [sheet, setSheet] = useState<'none' | 'can' | 'shelf' | 'where' | 'memory'>('none');
  const [exhibits, setExhibits] = useState<StoredArtifact[]>([]);
  const [shelfStatus, setShelfStatus] = useState<ShelfStatus>('loading');
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const [shelfNote, setShelfNote] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    fetchSession().then(setSession, (e: Error) => setError(e.message));
  }, []);

  // Invitations and background jobs arrive while the person is not typing.
  const background = useBackground(session?.habitat.id ?? '', seeJobs);
  // A job that finished brings what it produced back into the conversation.
  const fetched = useRef(new Set<string>());
  useEffect(() => {
    const todo = state.returnedJobs.filter((id) => !fetched.current.has(id));
    if (!todo.length) return;
    for (const id of todo) fetched.current.add(id);
    listArtifacts().then(
      ({ artifacts }) => {
        for (const stored of artifacts) {
          const a = stored.artifact;
          if (a.kind === 'research' && a.payload.jobId && todo.includes(a.payload.jobId)) bringBack(stored);
        }
      },
      () => undefined,
    );
  }, [state.returnedJobs, bringBack]);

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
        .map((o) => ({ organ: o, arg: freeTextArg(o) }))
        .filter((t): t is { organ: (typeof organs)[number]; arg: string } => !!t.arg && t.organ.connection.state === 'ready'),
    [organs],
  );
  const artFinder = textTools.find((t) => t.organ.effect === 'read' && t.organ.artifactKinds.some((k) => k === 'image' || k === 'exhibit'));
  const organByName = useMemo(() => new Map(organs.map((o) => [o.name, o])), [organs]);
  const destinationOf = (capability: string) => {
    const o = organByName.get(capability);
    if (!o) return undefined;
    return { mode: howItRuns(o, state.observed[capability]).mode, hosts: hostsOf(o.connection.service) };
  };

  /**
   * Run one capability as an explicit control. A write or hand-off first becomes
   * a preview the person must approve; everything else runs straight away.
   * Returns true when something was started or held for approval.
   */
  const invoke = useCallback(
    async (capability: string, args: unknown, text: string): Promise<boolean> => {
      const request: TurnRequest = { text, evidenceIds: [], invoke: { capability, args } };
      const organ = organByName.get(capability);
      if (organ && needsApproval(organ)) {
        try {
          holdForApproval(await previewApproval(capability, args), request);
          return true;
        } catch (e) {
          notify(`I could not prepare ${organ.title}. ${(e as Error).message}`);
          return false;
        }
      }
      void run(request);
      return true;
    },
    [organByName, run, holdForApproval, notify],
  );

  async function approveAndRun(entry: Extract<Entry, { kind: 'approval' }>) {
    setApproval(entry.id, 'working');
    try {
      await approve(entry.record.id);
    } catch (e) {
      setApproval(entry.id, 'failed', `${(e as Error).message.replace(/\.$/, '')}. Nothing was sent.`);
      return;
    }
    setApproval(entry.id, 'approved');
    // A proposal is a preview: the turn that made it does not wait. The approved request runs as its own
    // turn, as soon as any turn still finishing has ended.
    if (state.busy) queued.current = entry.request;
    else await run(entry.request, { echo: false });
  }

  const queued = useRef<TurnRequest>(undefined);
  useEffect(() => {
    if (state.busy || !queued.current) return;
    const request = queued.current;
    queued.current = undefined;
    void run(request, { echo: false });
  }, [state.busy, run]);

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
      invoke: (capability, args, text) => void invoke(capability, args, text),
      bringQuestion: (question) => {
        say(question);
        inputRef.current?.focus();
      },
      saveExhibit: async (req: ExhibitSaveRequest) => {
        const stored = await saveExhibit(req);
        setKept((k) => new Set([...k, ...req.artifactIds]));
        setExhibits((list) => [stored, ...list]);
        setShelfStatus('ready');
        setShelfNote(`Kept: ${stored.artifact.title}.`);
        return stored;
      },
    }),
    [invoke, say, state.busy, kept],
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
            <button type="button" className="btn btn--ghost" aria-haspopup="dialog" onClick={() => setSheet('memory')}>
              What I remember
            </button>
            <button type="button" className="btn btn--ghost" aria-haspopup="dialog" onClick={() => setSheet('shelf')}>
              Kept{shelfStatus === 'ready' ? ` (${exhibits.length})` : ''}
            </button>
          </nav>
        </header>

        <main className="encounter" id="encounter">
          <Presence phase={phase} provider={provider} doing={doingLine(state, titleOf)} spendKey={state.busy ? -1 : state.seq} />
          <Encounter
            entries={state.entries}
            busy={state.busy}
            titleOf={titleOf}
            destinationOf={destinationOf}
            onStop={stop}
            onRetry={retry}
            onApprove={(entry) => void approveAndRun(entry)}
            onDecline={(entry) => setApproval(entry.id, 'declined')}
            tail={
              <Invitations
                invitations={visibleInvitations(background.invitations, new Date())}
                held={background.held}
                quiet={background.quiet}
                inQuiet={inQuietHours(background.quiet, session.habitat.zone, new Date())}
                onAnswered={(answer, invitation) => {
                  // Taking an invitation up brings its question into the conversation and hands the person the box.
                  if (answer === 'accepted') {
                    say(invitation.question);
                    inputRef.current?.focus();
                  }
                }}
                onSettled={(id) => {
                  // Focus on the leaving card would drop to the page; hand it to the message box instead.
                  const here = document.activeElement;
                  const lost = !here || here === document.body || !!here.closest('.invites');
                  background.settle(id);
                  if (lost) window.setTimeout(() => inputRef.current?.focus(), 0);
                }}
              />
            }
            arrival={
              state.loaded ? (
                <Arrival
                  provider={provider}
                  artFinder={artFinder?.organ}
                  busy={state.busy}
                  onTalk={() => inputRef.current?.focus()}
                  onShow={() => setTrayOpen(true)}
                  onFindArt={(text) => artFinder && void invoke(artFinder.organ.name, { [artFinder.arg]: text }, text)}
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
            if (!q) return;
            const text = draft.trim();
            if (needsApproval(organByName.get(q.capability) ?? { effect: 'read' })) {
              // Held for approval: the words move into the exchange, so the box empties now.
              void invoke(q.capability, { [q.arg]: text }, text).then((held) => held && setDraft(''));
            } else {
              void send({ text, evidenceIds: [], invoke: { capability: q.capability, args: { [q.arg]: text } } }, { fromDraft: true });
            }
          }}
          inputRef={inputRef}
          trayOpen={trayOpen}
          onTray={setTrayOpen}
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
          ctx={{
            zone: session.habitat.zone,
            place: session.habitat.place ? { name: session.habitat.city, ...session.habitat.place } : undefined,
            today: new Date().toLocaleDateString('sv-SE'),
            now: new Date().toTimeString().slice(0, 5),
          }}
          onRun={(capability, args, text) => {
            setSheet('none');
            void invoke(capability, args, text);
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
        <MemorySheet open={sheet === 'memory'} onClose={() => setSheet('none')} />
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
