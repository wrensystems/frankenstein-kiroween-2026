import { Fragment } from 'react';
import { Plate } from '../../components/Plate';
import { Provenance } from '../../components/Provenance';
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
  // The museums the items came from, once each. A link only when every item of that source shares one page.
  const sources = [...new Map(items.map((i) => [i.source.name, i.source])).values()].map((s) => ({
    name: s.name,
    url: items.filter((i) => i.source.name === s.name).length === 1 ? s.url : undefined,
  }));
  return (
    <article className="exhibit-sheet" aria-label={`Exhibit: ${artifact.title}`}>
      <header className="exhibit-sheet__head">
        <p className="exhibit-sheet__kicker">
          <span aria-hidden="true">{'\u2726'}</span> {origin === 'shelf' ? 'From your shelf' : 'Exhibit'} &middot; {items.length}{' '}
          {items.length === 1 ? 'picture' : 'pictures'} &middot; kept <time dateTime={stored.createdAt}>{dayAndClock(stored.createdAt)}</time>
        </p>
        <h2 className="exhibit-sheet__title">{artifact.title}</h2>
        {note ? <p className="marginalia">{note}</p> : null}
        <p className="meta">
          <span className="tag" data-exec="cache" title="A copy kept on the shelf. Nothing is fetched again when it is reopened.">
            <span aria-hidden="true">{'\u2726'}</span> Kept copy
          </span>
          <span>
            {sources.map((s, i) => (
              <Fragment key={s.name}>
                {i ? ', ' : ''}
                {s.url ? (
                  <a href={s.url} target="_blank" rel="noreferrer">
                    {s.name}
                  </a>
                ) : (
                  s.name
                )}
              </Fragment>
            ))}
          </span>
        </p>
        <details className="plate__details">
          <summary>Where this came from</summary>
          <Provenance provenance={artifact.provenance} />
        </details>
      </header>
      <ol className="exhibit-sheet__items">
        {items.map((item, i) => (
          <li key={`${item.source.upstreamId ?? item.title}-${i}`}>
            <Plate
              title={item.title}
              headingLevel={3}
              image={item.image}
              embed={item.embed}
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
