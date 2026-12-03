import { Meta } from '../components/Meta';
import type { Entry } from './state';

type StepEntry = Extract<Entry, { kind: 'step' }>;

/** A creature line is dialogue (Atkinson). Aside remarks use .marginalia elsewhere. */
export function CreatureLine({ text }: { text: string }) {
  return (
    <div className="line line--creature">
      <p>{text}</p>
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
          Stop looking
        </button>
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
