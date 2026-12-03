import type { InvitationRecord, QuietHours } from '../../shared/contracts';
import { InvitationCard, type Answer, type InviteLike } from './InvitationCard';

/** How long an answered card stays, so its reply is read, before it leaves the table. */
const LINGER_MS = 3500;

/**
 * The creature speaks first: invitations sit at the end of the conversation, each
 * with its reason. Inside quiet hours none is shown; one line says they are waiting.
 */
export function Invitations({
  invitations,
  quiet,
  inQuiet,
  onAnswered,
  onSettled,
}: {
  invitations: InvitationRecord[];
  quiet: QuietHours | null;
  inQuiet: boolean;
  onAnswered(answer: Answer, invitation: InviteLike): void;
  /** The answered card has been on the table long enough and is leaving. */
  onSettled(id: string): void;
}) {
  if (!invitations.length) return null;
  if (inQuiet) {
    return (
      <p className="marginalia invite__quiet" role="status">
        It is quiet hours{quiet ? ` until ${quiet.end}` : ''}. {invitations.length} {invitations.length === 1 ? 'question is' : 'questions are'} waiting, and I will not interrupt.
      </p>
    );
  }
  return (
    <section className="invites" aria-label="From Frankenstein">
      {invitations.map((i) => (
        <InvitationCard
          key={i.id}
          invitation={i}
          onAnswered={(answer, inv) => {
            onAnswered(answer, inv);
            window.setTimeout(() => onSettled(i.id), LINGER_MS);
          }}
        />
      ))}
    </section>
  );
}
