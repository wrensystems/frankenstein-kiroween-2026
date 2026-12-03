import { Provenance } from '../../components/Provenance';
import { EffectStatusLine, SimulatedBanner } from '../../connectors/Labels';
import type { ArtifactRenderer } from '../types';

const WHO = {
  person: 'Your interpretation',
  creature: "The creature's interpretation",
  service: "UnderSelf's symbolic reading. A reflection to think with, not advice.",
} as const;

/** A dated dream, with whose interpretation it is, and where saving it stands. */
const DreamArtifact: ArtifactRenderer<'dream'> = ({ artifact }) => {
  const { dreamedOn, text, motifs, interpretation, status, externalId } = artifact.payload;
  return (
    <article className="artifact artifact-dream" data-execution={artifact.provenance.execution}>
      <SimulatedBanner provenance={artifact.provenance} />
      <h3>{artifact.title}</h3>
      <p>
        <time dateTime={dreamedOn}>{dreamedOn}</time>
        {externalId && externalId !== 'unconfirmed' ? ` · UnderSelf dream ${externalId}` : ''}
      </p>
      <EffectStatusLine status={status} service="UnderSelf" />
      <blockquote style={{ margin: '0.5rem 0', whiteSpace: 'pre-line' }}>{text}</blockquote>
      {motifs.length > 0 ? (
        <ul aria-label="Motifs">
          {motifs.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      ) : null}
      {interpretation ? (
        <section aria-label="Interpretation">
          <h4>{WHO[interpretation.author]}</h4>
          <p style={{ whiteSpace: 'pre-line' }}>{interpretation.text}</p>
        </section>
      ) : null}
      <Provenance provenance={artifact.provenance} />
    </article>
  );
};

export default DreamArtifact;
