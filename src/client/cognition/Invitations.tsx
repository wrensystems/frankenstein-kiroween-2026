import type { InvitationRecord, QuietHours } from '../../shared/contracts';
import { InvitationCard, type Answer, type InviteLike } from './InvitationCard';

/** How long an answered card stays, so its reply is read, before it leaves the table. */
const LINGER_MS = 3500;

/**
 * The creature speaks first: invitations sit at the end of the conversation, each
 * with its reason. The server lists only what each invitation's own preference allows
 * right now; during quiet hours one line says how many it is holding back.
 */
export function Invitations({
  invitations,
  held,
  quiet,
  inQuiet,
  onAnswered,
  onSettled,
}: {
  invitations: InvitationRecord[];
  /** How many the server is holding back (quiet hours or only-when-asked). */
  held: number;
  quiet: QuietHours | null;
  inQuiet: boolean;
  onAnswered(answer: Answer, invitation: InviteLike): void;
  /** The answered card has been on the table long enough and is leaving. */
  onSettled(id: string): void;
}) {
  const waiting = inQuiet && held > 0 && (
    <p className="marginalia invite__quiet" role="status">
      It is quiet hours{quiet ? ` until ${quiet.end}` : ''}. {held} {held === 1 ? 'question is' : 'questions are'} waiting, and I will not interrupt.
    </p>
  );
  if (!invitations.length) return waiting || null;
  return (
    <>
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
      {waiting}
    </>
  );
}
