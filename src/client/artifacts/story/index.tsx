import { useId } from 'react';
import { Meta } from '../../components/Meta';
import { useActions } from '../../encounter/actions';
import type { ArtifactRenderer } from '../types';
import './story.css';

/**
 * Story renderer: one step of a branching story. The text, then the choices as
 * buttons. Pressing one asks story.dilemma for the next step with the same seed
 * (the story id) and the path so far plus that choice; the new step arrives on
 * the table as its own sheet. Every choice is labelled a game choice, because
 * what happens in a story is not advice and not an act in the world.
 * Without an encounter around it (no actions) the choices are listed, not pressable.
 */

const CAPABILITY = 'story.dilemma';

const paragraphs = (text: string) => text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);

const StoryArtifact: ArtifactRenderer<'story'> = ({ artifact }) => {
  const { storyId, text, choices, path, ending } = artifact.payload;
  const actions = useActions();
  const titleId = useId();
  const choicesId = useId();
  const walked = path.map((p) => Number(p.choiceId));
  const seedOrigin = artifact.provenance.dataOrigin;
  const step = ending ? 'The end' : `Step ${path.length + 1}`;

  const go = (next: number[], said: string) => actions?.invoke(CAPABILITY, { seed: storyId, seedOrigin, path: next }, said);

  return (
    <article className={`story-sheet${ending ? ' story-sheet--end' : ''}`} aria-labelledby={titleId} data-step={ending ? 'end' : path.length + 1}>
      <header className="story-sheet__head">
        <p className="story-sheet__step marginalia">{step}</p>
        <h3 id={titleId} className="story-sheet__title">
          {artifact.title}
        </h3>
        <p className="story-sheet__label">A story. Every choice in it is a game choice, not advice and not an act in the world.</p>
      </header>

      <div className="story-sheet__text">
        {paragraphs(text).map((p, i) => (
          <p key={i}>{p}</p>
        ))}
      </div>

      {choices.length > 0 ? (
        <>
          <p id={choicesId} className="story-sheet__prompt">
            {actions ? 'What do you do? Pick one.' : 'The choices at this step:'}
          </p>
          <ol className="story-choices" aria-labelledby={choicesId}>
            {choices.map((c, i) => (
              <li key={c.id}>
                {actions ? (
                  <button type="button" className="btn btn--ghost story-choice" disabled={actions.busy} onClick={() => go([...walked, Number(c.id)], `Game choice: ${c.label}`)}>
                    <span className="story-choice__tag">Game choice {i + 1}</span>
                    <span className="story-choice__label">{c.label}</span>
                  </button>
                ) : (
                  <p className="story-choice story-choice--static">
                    <span className="story-choice__tag">Game choice {i + 1}</span>
                    <span className="story-choice__label">{c.label}</span>
                  </p>
                )}
              </li>
            ))}
          </ol>
        </>
      ) : null}

      {ending && actions ? (
        <p className="story-sheet__again">
          <button type="button" className="btn btn--quiet" disabled={actions.busy} onClick={() => go([], 'Begin the story again')}>
            Begin this story again
          </button>
        </p>
      ) : null}

      <Meta provenance={artifact.provenance} />
    </article>
  );
};

export default StoryArtifact;
