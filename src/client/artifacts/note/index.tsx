import { Meta } from '../../components/Meta';
import { markdownBlocks } from '../text';
import type { ArtifactRenderer } from '../types';
import './note.css';

/**
 * A Markdown note from the notes workspace: its path, whether the file was read back and matched, and its
 * text. Plain Markdown only (headings, lists, bold, italic, code): no links, images or HTML.
 *
 * Until the note payload has a state field, the read-back state is the first word of provenance.note, which
 * notes.read and notes.write set: "Verified:" (written, then read back and matched byte for byte),
 * "Needs review:" (what is there is not what was approved) or "Read:" (read as it is, nothing checked).
 */

type State = 'verified' | 'review' | 'read';

function stateOf(note?: string): State {
  if (/^Verified:/.test(note ?? '')) return 'verified';
  if (/^Needs review:/.test(note ?? '')) return 'review';
  return 'read';
}

const NoteArtifact: ArtifactRenderer<'note'> = ({ artifact }) => {
  const { body, path, root } = artifact.payload;
  const state = stateOf(artifact.provenance.note);
  const where = [root, path].filter(Boolean).join(' / ');
  return (
    <article className="note" data-state={state} aria-label={`Note ${path ?? artifact.title}`}>
      <h3 className="note__title">{path ?? artifact.title}</h3>
      {where ? <p className="note__where">{where}</p> : null}
      <p className="note__state" role={state === 'review' ? 'alert' : 'status'}>
        {state === 'verified' ? (
          <span className="chip" data-status="done">
            Saved, then read back and matched
          </span>
        ) : state === 'review' ? (
          <span className="chip" data-status="failed">
            Needs review
          </span>
        ) : (
          <span className="chip" data-status="waiting">
            Read as it is
          </span>
        )}
      </p>
      {state === 'review' ? <p className="note__why">{artifact.provenance.note?.replace(/^Needs review:\s*/, '')}</p> : null}
      {/* Focusable so a long note can be scrolled with the keyboard. */}
      <div className="note__body" tabIndex={0} role="region" aria-label={state === 'review' ? 'What the note holds now' : 'Note text'}>
        {body.trim() ? markdownBlocks(body) : <p className="note__empty">This note is empty.</p>}
      </div>
      <Meta provenance={artifact.provenance} />
    </article>
  );
};

export default NoteArtifact;
