import { Meta } from '../../components/Meta';
import { InvitationCard } from '../../cognition/InvitationCard';
import { useActions } from '../../encounter/actions';
import type { ArtifactRenderer } from '../types';

const CLOSED = {
  accepted: 'You took this up.',
  dismissed: 'You turned this down. I will not ask again unless something changes.',
  snoozed: 'You put this off. I will bring it back.',
} as const;

/**
 * An invitation the creature left on the table. It shows the question and the reason
 * it appeared, and, while it is still open, the same three answers as anywhere else.
 * Taking it up brings the question into the conversation, as it does at the end of it.
 */
const InvitationArtifact: ArtifactRenderer<'invitation'> = ({ artifact }) => {
  const p = artifact.payload;
  const actions = useActions();
  const open = p.status === 'pending' || p.status === 'shown';
  return (
    <div className="invitation-sheet">
      {open ? (
        <InvitationCard
          invitation={{ id: p.invitationId, question: p.question, reason: p.reason, evidenceRefs: p.evidenceRefs }}
          onAnswered={(answer, inv) => answer === 'accepted' && actions?.bringQuestion(inv.question)}
        />
      ) : (
        <>
          <p className="invite__question">{p.question}</p>
          <p className="invite__reason">
            <strong>Why I asked:</strong> {p.reason}
          </p>
          <p className="marginalia">{CLOSED[p.status as keyof typeof CLOSED] ?? 'This is closed.'}</p>
        </>
      )}
      <Meta provenance={artifact.provenance} />
    </div>
  );
};

export default InvitationArtifact;
