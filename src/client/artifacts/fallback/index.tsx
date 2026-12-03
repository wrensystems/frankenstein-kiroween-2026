import { Meta } from '../../components/Meta';
import { Provenance } from '../../components/Provenance';
import type { ArtifactRenderer } from '../types';
import './fallback.css';

const KIND_NAME: Record<string, string> = {
  sky: 'sky view',
  sound: 'sound',
  media: 'picture or recording',
  task: 'task',
  dream: 'dream',
  exhibit: 'exhibit',
  image: 'image',
  text: 'note',
};

/**
 * A kind with no renderer yet. It says so, keeps the title and provenance
 * visible and offers the raw record, so nothing a faculty returned is hidden.
 */
const FallbackArtifact: ArtifactRenderer = ({ artifact }) => {
  const name = KIND_NAME[artifact.kind] ?? artifact.kind;
  return (
    <article className="unknown-sheet">
      <h3 className="unknown-sheet__title">{artifact.title}</h3>
      <p className="unknown-sheet__says">
        I found a {name}, but I do not have a way to show it yet. Everything about it is below.
      </p>
      <Meta provenance={artifact.provenance} />
      <details className="unknown-sheet__raw">
        <summary>Show the record</summary>
        <pre tabIndex={0}>{JSON.stringify(artifact.payload, null, 2)}</pre>
      </details>
      <details className="plate__details">
        <summary>Where this came from</summary>
        <Provenance provenance={artifact.provenance} />
      </details>
    </article>
  );
};

export default FallbackArtifact;
