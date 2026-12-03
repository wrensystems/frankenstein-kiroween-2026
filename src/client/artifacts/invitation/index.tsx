import { Meta } from '../../components/Meta';
import { InvitationCard } from '../../cognition/InvitationCard';
import type { ArtifactRenderer } from '../types';

/**
 * An invitation the creature left on the table. It shows the question and the reason
 * it appeared, and, while it is still open, the same three answers as anywhere else.
 */
const InvitationArtifact: ArtifactRenderer<'invitation'> = ({ artifact }) => {
  const p = artifact.payload;
  const open = p.status === 'pending' || p.status === 'shown' || p.status === 'snoozed';
  return (
    <div className="invitation-sheet">
      {open ? (
        <InvitationCard invitation={{ id: p.invitationId, question: p.question, reason: p.reason, evidenceRefs: p.evidenceRefs }} />
      ) : (
        <>
          <p className="invite__question">{p.question}</p>
          <p className="invite__reason">
            <strong>Why I asked:</strong> {p.reason}
          </p>
          <p className="marginalia">{p.status === 'accepted' ? 'You took this up.' : 'You turned this down. I will not ask again unless something changes.'}</p>
        </>
      )}
      <Meta provenance={artifact.provenance} />
    </div>
  );
};

export default InvitationArtifact;
