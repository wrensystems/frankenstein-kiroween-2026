import { useId, type CSSProperties } from 'react';
import { Meta } from '../../components/Meta';
import { Provenance } from '../../components/Provenance';
import { dayAndClock } from '../../components/format';
import type { ArtifactRenderer } from '../types';
import './tarot.css';

/**
 * A tarot draw laid on the table. Each card is a question to look at, never a
 * meaning: the prompt is the card's only text. The symbolic label sits above the
 * cards, the draw ID and deck version below them, and the source and time under
 * those. Cards arrive one after another unless motion is off.
 */
const TarotArtifact: ArtifactRenderer<'tarot'> = ({ artifact }) => {
  const { deck, drawId, spread, tradition, cards, drawnAt } = artifact.payload;
  const titleId = useId();
  return (
    <article className="tarot-sheet" aria-labelledby={titleId}>
      <h3 className="tarot-sheet__title" id={titleId}>
        {artifact.title}
      </h3>
      <p className="tarot-sheet__label">
        <span className="tarot-sheet__tag">
          <span aria-hidden="true">{'\u25c7'}</span> Symbolic
        </span>{' '}
        {tradition}
      </p>

      <ol className="tarot-spread" aria-label={`${spread}, in the order drawn`} data-count={cards.length}>
        {cards.map((c, i) => (
          <li className="tarot-card" key={`${c.position}-${c.card}`} style={{ '--i': i } as CSSProperties}>
            <p className="tarot-card__position">{c.position}</p>
            <h4 className="tarot-card__name">{c.card}</h4>
            <p className="tarot-card__kind">
              {c.arcana === 'major' ? 'Major arcana' : `${c.suit ?? 'Minor'} \u00b7 minor arcana`}
              {c.reversed ? ' \u00b7 reversed' : ''}
            </p>
            <hr className="stitch-rule tarot-card__rule" />
            <p className="tarot-card__prompt">{c.prompt}</p>
          </li>
        ))}
      </ol>

      <p className="marginalia tarot-sheet__invite">Take what is useful and leave the rest. Which card caught your eye first?</p>

      <Meta provenance={artifact.provenance} />
      <details className="tarot-sheet__details">
        <summary>About this draw</summary>
        <dl className="tarot-sheet__facts">
          <dt>Draw ID</dt>
          <dd>
            <code>{drawId}</code> <span className="tarot-sheet__hint">The same ID always gives the same cards.</span>
          </dd>
          <dt>Deck</dt>
          <dd>
            {deck.name}, version {deck.version}. Card names are traditional; the questions were written for this deck.
          </dd>
          <dt>Drawn</dt>
          <dd>
            <time dateTime={drawnAt}>{dayAndClock(drawnAt)}</time>
          </dd>
        </dl>
      </details>
      <details className="tarot-sheet__details">
        <summary>Where this came from</summary>
        <Provenance provenance={artifact.provenance} />
      </details>
    </article>
  );
};

export default TarotArtifact;
