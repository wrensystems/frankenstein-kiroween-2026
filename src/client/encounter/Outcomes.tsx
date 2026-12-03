import type { EffectState, Receipt, WorkUpdate } from '../../shared/contracts';
import { EXECUTION, clock } from '../components/format';
import { isFinished } from './state';
import '../cognition/cognition.css';

const STATE: Record<EffectState, { chip: string; chipStatus: 'done' | 'waiting' | 'failed' | 'working'; says: string }> = {
  confirmed: { chip: 'Confirmed', chipStatus: 'done', says: 'I read it back from the destination and it is there.' },
  dispatched: { chip: 'Sent', chipStatus: 'working', says: 'Sent. I have not read it back yet, so I cannot say it landed.' },
  claimed: { chip: 'Prepared', chipStatus: 'waiting', says: 'Prepared but not sent.' },
  unknown: { chip: 'Not confirmed', chipStatus: 'waiting', says: 'I could not tell whether it went through. I have not tried again.' },
  needs_review: { chip: 'Needs a look', chipStatus: 'failed', says: 'More than one thing matches, so I cannot be sure which is yours. I have not tried again.' },
};

const safeLink = (url: string | null) => (url && /^https?:\/\//i.test(url) ? url : undefined);

/**
 * What a write actually did, read back, placed beside the thing it changed.
 * A simulated destination says so in words and glyph: nothing reached a real account.
 */
export function ReceiptNote({ receipt, title }: { receipt: Receipt; title?: string }) {
  const s = STATE[receipt.status];
  const ex = EXECUTION[receipt.execution];
  const link = safeLink(receipt.remoteUrl);
  return (
    <div className="receipt" data-status={receipt.status} data-execution={receipt.execution} role="group" aria-label={`Outcome${title ? `: ${title}` : ''}`}>
      <p className="receipt__head">
        <span className="chip" data-status={s.chipStatus}>
          {s.chip}
        </span>
        <span className="tag" data-exec={receipt.execution} title={ex.plain}>
          <span aria-hidden="true">{ex.glyph}</span> {ex.label}
        </span>
        <strong>
          {receipt.verb[0]?.toUpperCase()}
          {receipt.verb.slice(1)}
        </strong>
        <span>
          at <code>{receipt.destination}</code>
        </span>
      </p>
      <p className="receipt__says">
        {receipt.execution === 'simulated' ? 'Simulated: nothing reached a real account. ' : ''}
        {s.says}
        {link ? (
          <>
            {' '}
            <a href={link} target="_blank" rel="noreferrer">
              Open it
            </a>
          </>
        ) : null}
      </p>
      <p className="meta">
        <time dateTime={receipt.at}>{clock(receipt.at)}</time>
        {receipt.remoteId ? <span>Reference {receipt.remoteId}</span> : null}
      </p>
    </div>
  );
}

const JOB_CHIP: Record<WorkUpdate['status'], { chip: string; status: 'done' | 'waiting' | 'failed' | 'working' }> = {
  queued: { chip: 'Waiting its turn', status: 'waiting' },
  leased: { chip: 'Working', status: 'working' },
  succeeded: { chip: 'Done', status: 'done' },
  failed: { chip: 'Did not finish', status: 'failed' },
  cancelled: { chip: 'Cancelled', status: 'waiting' },
};

/**
 * Background work. While it is pending it is folded to one line that keeps its place
 * in the conversation, so the person can carry on talking. When it comes back the same
 * job is shown again at the end, open, with what it produced.
 */
export function WorkLine({ job, returned }: { job: WorkUpdate; returned?: boolean }) {
  const c = JOB_CHIP[job.status];
  const body = (
    <>
      <span className="chip" data-status={c.status}>
        {c.chip}
      </span>{' '}
      <span>{job.note}</span>
    </>
  );
  if (!isFinished(job) && !returned) {
    return (
      <details className="work work--pending">
        <summary>
          <span className="chip" data-status={c.status}>
            {c.chip}
          </span>{' '}
          Something is happening in the background
        </summary>
        <p className="marginalia">
          {job.note} It stays here while we talk, and I will bring it back to the end of the conversation when it is done.
        </p>
      </details>
    );
  }
  return (
    <p className={`work${returned ? ' work--returned' : ''}`} role={job.status === 'failed' ? 'alert' : undefined}>
      {returned ? <strong>Back with that: </strong> : null}
      {body}
    </p>
  );
}
