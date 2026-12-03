import { useId, useState } from 'react';
import type { RetrievalResult, WithheldReason } from '../../shared/contracts';
import { NotConnected, recall } from './calls';
import { ClaimCard } from './ClaimCard';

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

/**
 * "Why did you bring that up?" for one thing the creature said. It asks memory what
 * it holds that fits these words and shows each detail with how it is known, why it
 * matched, and what the person can do about it. Nothing held back is shown, only
 * counted by reason.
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
        (e: Error) => setView({ state: 'failed', message: e instanceof NotConnected ? 'Memory is not connected in this build, so I cannot show what I used.' : `${e.message.replace(/\.$/, '')}.` }),
      );
    }
  }

  const result = view.state === 'ready' ? view.result : undefined;
  const reasons = result ? [...new Set(result.withheld.map((w) => w.reason))] : [];

  return (
    <div className="why">
      <button type="button" className="btn btn--quiet why__toggle" aria-expanded={open} aria-controls={`${id}-p`} onClick={toggle}>
        Why did you bring that up?
      </button>
      {open ? (
        <div id={`${id}-p`} className="why__panel" role="region" aria-label="What I remembered">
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
              {result.claims.length ? (
                <>
                  <p className="marginalia">
                    This is what I hold that fits those words, as of <time dateTime={result.retrievedAt}>{new Date(result.retrievedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</time>.
                  </p>
                  <ul className="why__claims">
                    {result.claims.map((r) => (
                      <li key={r.claim.id}>
                        <ClaimCard claim={r.claim} why={r.why} links={r.links} />
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="marginalia">I hold nothing that fits those words. They came from what you said just now or from a lookup.</p>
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
