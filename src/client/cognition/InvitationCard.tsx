import { useEffect, useId, useRef, useState } from 'react';
import type { ClaimDetail, InvitationAction } from '../../shared/contracts';
import { getClaim, invitationAction } from './calls';
import { ClaimCard } from './ClaimCard';
import './cognition.css';

export interface InviteLike {
  id: string;
  question: string;
  reason: string;
  evidenceRefs: string[];
}

export type Answer = 'accepted' | 'dismissed' | 'snoozed';

const ANSWERED: Record<Answer, string> = {
  accepted: 'Good. Answer in the box below whenever you like.',
  dismissed: 'Dismissed. I will not ask about this again unless something changes.',
  snoozed: 'Later, then. I will bring it back.',
};

/** Tomorrow at 09:00 on this computer's clock. */
export function tomorrowMorning(from: Date): Date {
  const d = new Date(from);
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d;
}

/** The memories an invitation rests on, when its references point at any. */
function Evidence({ refs }: { refs: string[] }) {
  const [details, setDetails] = useState<ClaimDetail[]>();
  useEffect(() => {
    let live = true;
    void Promise.allSettled(refs.map(getClaim)).then((r) => {
      if (live) setDetails(r.flatMap((x) => (x.status === 'fulfilled' ? [x.value] : [])));
    });
    return () => {
      live = false;
    };
  }, [refs]);
  if (!details) return <p role="status" className="marginalia">Looking&hellip;</p>;
  if (!details.length) return <p className="marginalia">What I based this on is on the table, not in memory: {refs.length} {refs.length === 1 ? 'item' : 'items'}.</p>;
  return (
    <ul className="why__claims">
      {details.map((d) => (
        <li key={d.claim.id}>
          <ClaimCard claim={d.claim} links={d.links} />
        </li>
      ))}
    </ul>
  );
}

/**
 * A question the creature offers on its own. The reason it appeared is always
 * visible. The person can take it up, put it off or turn it down; none of
 * those is the wrong answer, and nothing happens without one of them.
 */
export function InvitationCard({
  invitation,
  onAnswered,
  initialStatus,
}: {
  invitation: InviteLike;
  /** Called once the server has the answer. `accepted` should bring the question into the conversation. */
  onAnswered?(answer: Answer, invitation: InviteLike): void;
  initialStatus?: string;
}) {
  const id = useId();
  const root = useRef<HTMLElement>(null);
  const [snooze, setSnooze] = useState(false);
  const [why, setWhy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [answer, setAnswer] = useState<Answer | undefined>(
    initialStatus === 'accepted' || initialStatus === 'dismissed' ? initialStatus : undefined,
  );

  async function send(action: InvitationAction, as: Answer) {
    setBusy(true);
    setError('');
    try {
      await invitationAction(invitation.id, action);
      setAnswer(as);
      setSnooze(false);
      onAnswered?.(as, invitation);
      // The buttons just left; keep focus here, unless the caller is handing it to the message box.
      if (as !== 'accepted') requestAnimationFrame(() => root.current?.focus());
    } catch (e) {
      setError(`${(e as Error).message.replace(/\.$/, '')}. Nothing changed.`);
    } finally {
      setBusy(false);
    }
  }

  const later = (until: Date) => void send({ action: 'snooze', until: until.toISOString() }, 'snoozed');

  return (
    <article className="invite" ref={root} tabIndex={-1} aria-labelledby={`${id}-q`} data-answer={answer ?? 'open'}>
      <p className="invite__from marginalia">I have a question for you.</p>
      <p id={`${id}-q`} className="invite__question">
        {invitation.question}
      </p>
      <p className="invite__reason">
        <strong>Why I am asking:</strong> {invitation.reason}
      </p>

      {invitation.evidenceRefs.length ? (
        <>
          <button type="button" className="btn btn--quiet" aria-expanded={why} aria-controls={`${id}-e`} onClick={() => setWhy(!why)}>
            What I based this on
          </button>
          {why ? (
            <div id={`${id}-e`}>
              <Evidence refs={invitation.evidenceRefs} />
            </div>
          ) : null}
        </>
      ) : null}

      {answer ? (
        <p role="status" className="marginalia">
          {ANSWERED[answer]}
        </p>
      ) : snooze ? (
        <div className="claim__row" role="group" aria-label="Ask me again">
          <button type="button" className="btn btn--quiet" disabled={busy} autoFocus onClick={() => later(new Date(Date.now() + 3_600_000))}>
            In an hour
          </button>
          <button type="button" className="btn btn--quiet" disabled={busy} onClick={() => later(tomorrowMorning(new Date()))}>
            Tomorrow morning
          </button>
          <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => setSnooze(false)}>
            Back
          </button>
        </div>
      ) : (
        <div className="claim__row">
          <button type="button" className="btn" disabled={busy} onClick={() => void send({ action: 'accept' }, 'accepted')}>
            Let&rsquo;s talk about it
          </button>
          <button type="button" className="btn btn--quiet" disabled={busy} aria-expanded={snooze} onClick={() => setSnooze(true)}>
            Not now
          </button>
          <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => void send({ action: 'dismiss' }, 'dismissed')}>
            Do not ask again
          </button>
        </div>
      )}
      {error ? (
        <p role="alert" className="saveform__error">
          {error}
        </p>
      ) : null}
    </article>
  );
}
