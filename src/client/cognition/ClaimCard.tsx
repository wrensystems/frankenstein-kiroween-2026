import { useId, useRef, useState, type FormEvent } from 'react';
import type { ClaimAction, ClaimDetail, ClaimLink, ClaimRecord, RetrievalWhy } from '../../shared/contracts';
import { claimAction } from './calls';
import { CLASS_INFO, SOURCE_KIND, uncertaintyLabel, whenLabel } from './claims';
import './cognition.css';

const LINK_WORDS: Record<ClaimLink['kind'], string> = {
  supports: 'supports',
  supersedes: 'replaces',
  contradicts: 'disagrees with',
  inspired: 'led to',
};

/** The claim to show after an action: a correction returns the old claim with the new one linked. */
export function afterAction(detail: ClaimDetail): ClaimRecord {
  return detail.claim.status === 'superseded' ? (detail.linked.find((c) => c.status === 'active') ?? detail.claim) : detail.claim;
}

type Mode = 'view' | 'correct' | 'forget';

/**
 * One remembered detail, with how it is known and what the person may do about it:
 * keep it for later, correct it, forget it, or keep it away from any model. Every
 * action is a button the person presses; nothing here changes on its own.
 */
export function ClaimCard({
  claim: initial,
  why,
  links = [],
  onChanged,
}: {
  claim: ClaimRecord;
  /** Why it came up, when this card answers "Why did you bring that up?". */
  why?: RetrievalWhy;
  links?: ClaimLink[];
  onChanged?(claim: ClaimRecord): void;
}) {
  const [claim, setClaim] = useState(initial);
  // The reason it came up belongs to the claim as it was; after a change it no longer describes what is shown.
  const [whyNow, setWhyNow] = useState(why);
  const [mode, setMode] = useState<Mode>('view');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [text, setText] = useState(initial.text);
  const id = useId();
  const root = useRef<HTMLElement>(null);

  const cls = CLASS_INFO[claim.observationClass];
  const gone = claim.status === 'forgotten';
  const live = claim.status === 'active';
  const when = whenLabel(claim.effective);

  async function act(action: ClaimAction, done: string) {
    setBusy(true);
    setError('');
    try {
      const next = afterAction(await claimAction(claim.id, action));
      setClaim(next);
      setWhyNow(undefined);
      setText(next.text);
      setNote(done);
      setMode('view');
      onChanged?.(next);
      // The control that was pressed may have gone away; keep focus on this card.
      requestAnimationFrame(() => root.current?.focus());
    } catch (e) {
      setError(`${(e as Error).message.replace(/\.$/, '')}. Nothing changed.`);
    } finally {
      setBusy(false);
    }
  }

  function submitCorrection(e: FormEvent) {
    e.preventDefault();
    const t = text.trim();
    if (t && t !== claim.text) void act({ action: 'correct', text: t }, 'Corrected. I will use your words from now on, and the old ones are set aside.');
  }

  return (
    <article className="claim" ref={root} tabIndex={-1} aria-labelledby={`${id}-t`} data-status={claim.status}>
      <p className="claim__class">
        <span className="tag claim__tag" data-class={claim.observationClass} title={cls.plain}>
          <span aria-hidden="true">{cls.glyph}</span> {cls.label}
        </span>
        {claim.status !== 'active' ? <span className="chip" data-status={gone ? 'declined' : 'waiting'}>{STATUS_WORD[claim.status]}</span> : null}
      </p>

      <p id={`${id}-t`} className="claim__text">
        {gone ? 'The words are gone. Only the fact that something was here remains.' : claim.text}
      </p>

      {whyNow?.explanation ? <p className="claim__why">{whyNow.explanation}</p> : null}

      <p className="meta claim__meta">
        <span>{cls.plain}</span>
        {when ? <span>{when}</span> : null}
        <span>{uncertaintyLabel(claim.uncertainty)}</span>
        <span>{claim.dataOrigin === 'fictional' ? 'Invented for this demo' : claim.dataOrigin === 'owner' ? 'Yours' : 'Public'}</span>
        <span>From {SOURCE_KIND[claim.source.kind]}</span>
        <time dateTime={claim.createdAt}>{new Date(claim.createdAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}</time>
      </p>
      {claim.source.quote && !gone && claim.source.quote.trim().toLowerCase() !== claim.text.trim().toLowerCase() ? <blockquote className="claim__quote">{claim.source.quote}</blockquote> : null}
      {claim.uncertaintyNote ? <p className="marginalia">{claim.uncertaintyNote}</p> : null}

      {links.length ? (
        <ul className="claim__links" aria-label="Related details">
          {links.map((l) => (
            <li key={l.id}>
              This {l.fromClaimId === claim.id ? LINK_WORDS[l.kind] : `is ${LINK_WORDS[l.kind]} by`} another detail{l.note ? `: ${l.note}` : ''}.
            </li>
          ))}
        </ul>
      ) : null}

      {!gone ? (
        <p className="claim__flags">
          <span className="tag" data-flag={claim.consentFutureUse ? 'yes' : 'no'}>
            <span aria-hidden="true">{claim.consentFutureUse ? '\u2713' : '\u2013'}</span> {claim.consentFutureUse ? 'May be used later' : 'Not kept for later'}
          </span>{' '}
          <span className="tag" data-flag={claim.excludedFromModel ? 'no' : 'yes'}>
            <span aria-hidden="true">{claim.excludedFromModel ? '\u2715' : '\u2713'}</span> {claim.excludedFromModel ? 'Hidden from any model' : 'A model may see it'}
          </span>
        </p>
      ) : null}

      {mode === 'correct' ? (
        <form className="claim__form" onSubmit={submitCorrection} aria-label="Correct this detail">
          <label htmlFor={`${id}-c`}>What is right instead?</label>
          <textarea id={`${id}-c`} className="field" rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
          <div className="claim__row">
            <button type="submit" className="btn" disabled={busy || !text.trim() || text.trim() === claim.text}>
              Save the correction
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => setMode('view')} disabled={busy}>
              Cancel
            </button>
          </div>
        </form>
      ) : mode === 'forget' ? (
        <div className="claim__form" role="group" aria-label="Confirm forgetting">
          <p>This removes the words for good. I keep only the fact that something was here.</p>
          <div className="claim__row">
            <button type="button" className="btn" onClick={() => void act({ action: 'forget' }, 'Forgotten.')} disabled={busy} autoFocus>
              Forget it
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => setMode('view')} disabled={busy}>
              Keep it
            </button>
          </div>
        </div>
      ) : !gone ? (
        <div className="claim__row">
          {live && !claim.consentFutureUse ? (
            <button type="button" className="btn btn--quiet" onClick={() => void act({ action: 'remember' }, 'I will remember this.')} disabled={busy}>
              Remember this
            </button>
          ) : null}
          {live ? (
            <button type="button" className="btn btn--quiet" onClick={() => setMode('correct')} disabled={busy}>
              Correct it
            </button>
          ) : null}
          <button type="button" className="btn btn--quiet" onClick={() => setMode('forget')} disabled={busy}>
            Forget it
          </button>
          {live ? (
            <button
              type="button"
              className="btn btn--quiet"
              aria-pressed={claim.excludedFromModel}
              onClick={() => void act({ action: claim.excludedFromModel ? 'include_in_model' : 'exclude_from_model' }, claim.excludedFromModel ? 'A model may see this again.' : 'No model will see this.')}
              disabled={busy}
            >
              {claim.excludedFromModel ? 'Let a model see it' : 'Keep it from any model'}
            </button>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="saveform__error">
          {error}
        </p>
      ) : null}
      <p role="status" className="marginalia claim__note">
        {note}
      </p>
    </article>
  );
}

const STATUS_WORD: Record<ClaimRecord['status'], string> = {
  active: 'In use',
  superseded: 'Replaced by a correction',
  withdrawn: 'Taken back',
  forgotten: 'Forgotten',
};
