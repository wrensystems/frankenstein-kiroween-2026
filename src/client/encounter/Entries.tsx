import { useEffect, useRef } from 'react';
import { Meta } from '../components/Meta';
import { WhyPanel } from '../cognition/WhyPanel';
import { ReceiptNote } from './Outcomes';
import { splitCitations, withoutCitations } from './cite';
import { EXECUTION, clock } from '../components/format';
import type { Execution } from '../../shared/contracts';
import type { Entry } from './state';

type StepEntry = Extract<Entry, { kind: 'step' }>;

/** A creature line is dialogue (Atkinson). Aside remarks use .marginalia elsewhere. */
export function CreatureLine({ text, streaming, explainable = false }: { text: string; streaming?: boolean; explainable?: boolean }) {
  return (
    <div className="line line--creature" aria-busy={streaming || undefined}>
      <p>
        {splitCitations(text, streaming).map((part, i) =>
          part.kind === 'text' ? (
            part.text
          ) : (
            <span key={i} className="line__cite" title="From something you let me keep">
              {' '}
              <span aria-hidden="true">&#10045;</span> remembered
            </span>
          ),
        )}
        {streaming ? <span className="line__caret" aria-hidden="true" /> : null}
      </p>
      {streaming || !explainable ? null : <WhyPanel text={withoutCitations(text)} />}
    </div>
  );
}

export function PersonLine({ text }: { text: string }) {
  return (
    <div className="line line--person">
      <p>
        <span className="sr-only">You: </span>
        {text}
      </p>
    </div>
  );
}

export function Notice({ text }: { text: string }) {
  return (
    <p className="notice marginalia" role="status">
      {text}
    </p>
  );
}

type ApprovalEntry = Extract<Entry, { kind: 'approval' }>;

const SHOW = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

/**
 * A write or hand-off, held until the person says yes. It shows what the server
 * will send and where, exactly as it will be sent. Nothing has happened yet.
 */
export function ApprovalCard({
  entry,
  title,
  destination,
  onApprove,
  onDecline,
}: {
  entry: ApprovalEntry;
  title: string;
  /** How the destination really runs, so a fixture is never mistaken for a real account. */
  destination?: { mode: Execution; hosts?: string };
  onApprove(): void;
  onDecline(): void;
}) {
  const { record, status } = entry;
  const payload = record.payload && typeof record.payload === 'object' ? Object.entries(record.payload as Record<string, unknown>) : [];
  const verb = record.effect === 'delegate' ? 'hand this to' : 'write this to';
  const open = status === 'pending' || status === 'working' || status === 'failed';
  const root = useRef<HTMLElement>(null);
  const wasOpen = useRef(open);
  // The buttons leave when answered; keep focus on the card so a keyboard user is not dropped at the top.
  useEffect(() => {
    if (wasOpen.current && !open) root.current?.focus();
    wasOpen.current = open;
  }, [open]);
  return (
    <section className="approval" ref={root} tabIndex={-1} aria-label={`Approval: ${title}`}>
      <p className="approval__head">
        <span className="chip" data-status={status === 'approved' ? 'done' : status === 'declined' ? 'declined' : status === 'failed' ? 'failed' : 'waiting'}>
          {status === 'approved' ? 'Approved' : status === 'declined' ? 'Declined' : status === 'failed' ? 'Failed' : 'Needs your OK'}
        </span>
        <strong>{title}</strong>
      </p>
      <p className="approval__what">
        I would {verb} <code>{record.target}</code>.{open ? ' Nothing has been sent yet.' : ''}
      </p>
      {destination && destination.mode !== 'local' ? (
        <p className="approval__where">
          <span className="tag" data-exec={destination.mode}>
            <span aria-hidden="true">{EXECUTION[destination.mode].glyph}</span> {EXECUTION[destination.mode].label}
          </span>{' '}
          {destination.mode === 'simulated'
            ? `${destination.hosts ?? 'The service'} is not contacted. If you approve, nothing is saved in a real account.`
            : `This goes to the real service${destination.hosts ? ` at ${destination.hosts}` : ''}.`}
        </p>
      ) : null}
      {payload.length ? (
        <dl className="approval__payload">
          {payload.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{SHOW(v)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {open ? (
        <>
          <p className="approval__ttl">
            This approval covers exactly this and lasts until <time dateTime={record.expiresAt}>{clock(record.expiresAt)}</time>
          </p>
          {entry.error ? (
            <p role="alert" className="saveform__error">
              {entry.error}
            </p>
          ) : null}
          <div className="approval__row">
            <button type="button" className="btn" onClick={onApprove} disabled={status === 'working'}>
              {status === 'working' ? 'Approving\u2026' : 'Approve and do it'}
            </button>
            <button type="button" className="btn btn--ghost" onClick={onDecline} disabled={status === 'working'}>
              Not now
            </button>
          </div>
        </>
      ) : null}
      {entry.receipt ? (
        <ReceiptNote receipt={entry.receipt} title={title} />
      ) : status === 'approved' ? (
        <p role="status" className="marginalia">
          Approved. The result appears below once it has run, with where it came from.
        </p>
      ) : status === 'declined' ? (
        <p role="status" className="marginalia">
          Not now. Nothing was sent.
        </p>
      ) : null}
    </section>
  );
}

/**
 * What the creature is doing on the person's behalf, in place: a lookup in
 * progress with a way out, the result with where it came from, or a failure with
 * its next step and a way to try again. Never colour alone: glyph and word.
 */
export function Step({
  step,
  title,
  onStop,
  onRetry,
  busy,
}: {
  step: StepEntry;
  title: string;
  onStop(): void;
  onRetry(): void;
  busy: boolean;
}) {
  if (step.status === 'running') {
    return (
      <div className="step" data-status="working">
        <span className="chip" data-status="working">
          Working
        </span>
        <p className="marginalia">Looking with {title}&hellip;</p>
        <button type="button" className="btn btn--ghost" onClick={onStop}>
          Stop this turn
        </button>
      </div>
    );
  }
  if (step.status === 'stopped') {
    return (
      <div className="step" data-status="stopped">
        <span className="chip" data-status="declined">
          Stopped
        </span>
        <p className="marginalia">{title} did not finish.</p>
        {step.retry ? (
          <button type="button" className="btn btn--ghost" onClick={onRetry} disabled={busy}>
            Try again
          </button>
        ) : null}
      </div>
    );
  }
  if (step.status === 'failed') {
    return (
      <div className="step step--failed" data-status="failed" role="alert">
        <span className="chip" data-status="failed">
          Failed
        </span>
        <p>
          <strong>{title}:</strong> {step.failure?.message ?? 'That did not work.'}
          {step.failure?.nextStep ? <> {step.failure.nextStep}</> : null}
        </p>
        {step.retry ? (
          <button type="button" className="btn btn--ghost" onClick={onRetry} disabled={busy}>
            Try again
          </button>
        ) : null}
      </div>
    );
  }
  return (
    <div className="step step--done" data-status="done">
      <span className="chip" data-status="done">
        Done
      </span>
      <p className="marginalia">{title}</p>
      {step.provenance ? <Meta provenance={step.provenance} /> : null}
    </div>
  );
}
