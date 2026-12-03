import type { EffectStatus, Provenance } from '../../shared/contracts';

/**
 * Shared by the dream and task renderers: an unmissable label for simulated
 * results, and a plain statement of where a write stands.
 */

export function SimulatedBanner({ provenance }: { provenance: Provenance }) {
  if (provenance.execution !== 'simulated') return null;
  return (
    <p
      role="note"
      className="simulated-banner"
      style={{
        margin: '0 0 0.75rem',
        padding: '0.5rem 0.75rem',
        border: '3px dashed #3a2d00',
        background: '#ffe680',
        color: '#2b2100',
        fontWeight: 700,
        letterSpacing: '0.04em',
      }}
    >
      SIMULATED. Fictional data. {provenance.source.name.replace(' (fixture)', '')} was not contacted and nothing was saved in a real account.
    </p>
  );
}

const STATUS_TEXT: Record<EffectStatus, string> = {
  proposed: 'Proposed. Nothing has been sent yet.',
  awaiting_approval: 'Waiting for your approval. Nothing has been sent yet.',
  dispatched: 'Sent. Waiting for the service to confirm.',
  written: 'Saved by the service, but not yet read back to check it.',
  verified: 'Saved, then read back from the service and checked.',
  failed: 'Not saved.',
  needs_review: 'Needs your review. It is not clear whether this was saved.',
};

export function EffectStatusLine({ status, service }: { status: EffectStatus | undefined; service: string }) {
  if (!status) return null;
  const review = status === 'needs_review';
  return (
    <p className={`effect-status effect-status-${status}`} role={review ? 'alert' : 'status'} data-status={status}>
      <strong>{review ? 'Needs review' : status.replace('_', ' ')}</strong>
      {': '}
      {STATUS_TEXT[status]}
      {review ? ` Open ${service} and check before trying again. Nothing will be sent a second time.` : ''}
    </p>
  );
}
