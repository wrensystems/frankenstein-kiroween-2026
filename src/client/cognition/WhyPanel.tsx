import { useId, useState } from 'react';
import type { ClaimRecord, RetrievalResult, RetrievedClaim, WithheldReason } from '../../shared/contracts';
import { NotConnected, recall } from './calls';
import { ClaimCard } from './ClaimCard';
import { CLASS_INFO, isRealMatch } from './claims';

const WITHHELD: Record<WithheldReason, string> = {
  no_consent: 'you have not let me keep it for later',
  excluded_from_model: 'you keep it from any model',
  superseded: 'a correction replaced it',
  withdrawn: 'you took it back',
  forgotten: 'it was forgotten',
  out_of_time: 'it does not fit the time',
  out_of_scope: 'it is about something else',
};

type View = { state: 'idle' } | { state: 'loading' } | { state: 'ready'; result: RetrievalResult } | { state: 'failed'; message: string };

const snippet = (text: string) => (text.length > 70 ? `${text.slice(0, 70).trimEnd()}\u2026` : text);

/** One short row per claim; the full card opens under it, one at a time. */
function Rows({ claims }: { claims: RetrievedClaim[] }) {
  const id = useId();
  const [open, setOpen] = useState<string | undefined>(claims.length === 1 ? claims[0]!.claim.id : undefined);
  // Cards stay mounted when folded, so a correction made in one is not lost by opening another.
  const [latest, setLatest] = useState<Record<string, ClaimRecord>>({});
  return (
    <ul className="why__claims">
      {claims.map((r) => {
        const c = latest[r.claim.id] ?? r.claim;
        const info = CLASS_INFO[c.observationClass];
        const shown = open === r.claim.id;
        return (
          <li key={r.claim.id}>
            <button type="button" className="why__row" aria-expanded={shown} aria-controls={`${id}-${r.claim.id}`} onClick={() => setOpen(shown ? undefined : r.claim.id)}>
              <span className="tag claim__tag" data-class={c.observationClass}>
                <span aria-hidden="true">{info.glyph}</span> {info.label}
              </span>{' '}
              <span>{c.status === 'forgotten' ? 'Forgotten' : snippet(c.text)}</span>
            </button>
            <div id={`${id}-${r.claim.id}`} hidden={!shown}>
              <ClaimCard claim={r.claim} why={r.why} links={r.links} onChanged={(next) => setLatest((m) => ({ ...m, [r.claim.id]: next }))} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * "Why did you bring that up?" for one thing a model said. The server does not record which
 * memories a reply used, so this does not claim to know. It searches what I hold for words this
 * line shares and says so; each card shows how the detail is known and what the person can do about it.
 * Matches resting only on short or everyday words are left out. What was held back is counted by reason.
 */
export function WhyPanel({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>({ state: 'idle' });
  const id = useId();

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && view.state !== 'ready') {
      setView({ state: 'loading' });
      recall(text).then(
        (result) => setView({ state: 'ready', result }),
        (e: Error) => setView({ state: 'failed', message: e instanceof NotConnected ? 'Memory is not connected in this build, so I cannot look.' : `${e.message.replace(/\.$/, '')}.` }),
      );
    }
  }

  const result = view.state === 'ready' ? view.result : undefined;
  const claims = result?.claims.filter((r) => isRealMatch(r.why)) ?? [];
  const reasons = result ? [...new Set(result.withheld.map((w) => w.reason))] : [];

  return (
    <div className="why">
      <button type="button" className="btn btn--quiet why__toggle" aria-expanded={open} aria-controls={`${id}-p`} onClick={toggle}>
        Why did you bring that up?
      </button>
      {open ? (
        <div id={`${id}-p`} className="why__panel" role="region" aria-label="What I hold that shares words with this line">
          {view.state === 'loading' ? (
            <p role="status" className="marginalia">
              Looking through what I hold&hellip;
            </p>
          ) : view.state === 'failed' ? (
            <p role="alert" className="marginalia">
              {view.message}
            </p>
          ) : result ? (
            <>
              <p className="marginalia">
                Here is what I hold that shares words with this line. It may not be what I used.
              </p>
              {claims.length ? (
                <Rows claims={claims} />
              ) : (
                <p className="marginalia">I hold nothing that shares words with this line.</p>
              )}
              {result.conflicts.length ? (
                <p className="why__conflict" role="note">
                  <span className="chip" data-status="waiting">
                    Two of my notes disagree
                  </span>{' '}
                  Correct the one that is wrong, or tell me which to trust.
                </p>
              ) : null}
              {reasons.length ? (
                <p className="marginalia">
                  {result.withheld.length} {result.withheld.length === 1 ? 'match was' : 'matches were'} held back: {reasons.map((r) => WITHHELD[r]).join('; ')}.
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
