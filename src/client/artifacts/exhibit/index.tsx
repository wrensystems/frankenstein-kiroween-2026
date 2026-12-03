import { Meta } from '../../components/Meta';
import { Plate } from '../../components/Plate';
import { dayAndClock } from '../../components/format';
import { useOrigin } from '../../encounter/actions';
import type { ArtifactRenderer } from '../types';
import './exhibit.css';

/**
 * A saved exhibit: a titled, sourced set of pictures with the person's notes.
 * It renders entirely from the stored payload, so reopening it makes no call.
 */
const ExhibitArtifact: ArtifactRenderer<'exhibit'> = ({ artifact, stored }) => {
  const { items, note } = artifact.payload;
  const { origin } = useOrigin();
  return (
    <article className="exhibit-sheet" aria-label={`Exhibit: ${artifact.title}`}>
      <header className="exhibit-sheet__head">
        <p className="exhibit-sheet__kicker">
          <span aria-hidden="true">{'\u2726'}</span> {origin === 'shelf' ? 'From your shelf' : 'Exhibit'} &middot; {items.length}{' '}
          {items.length === 1 ? 'picture' : 'pictures'} &middot; kept <time dateTime={stored.createdAt}>{dayAndClock(stored.createdAt)}</time>
        </p>
        <h2 className="exhibit-sheet__title">{artifact.title}</h2>
        {note ? <p className="marginalia">{note}</p> : null}
        <Meta provenance={artifact.provenance} />
      </header>
      <ol className="exhibit-sheet__items">
        {items.map((item, i) => (
          <li key={`${item.source.upstreamId ?? item.title}-${i}`}>
            <Plate
              title={item.title}
              headingLevel={3}
              image={item.image}
              credit={item.credit}
              source={item.source}
              link={item.source.url}
              note={item.note}
            />
          </li>
        ))}
      </ol>
    </article>
  );
};

export default ExhibitArtifact;
