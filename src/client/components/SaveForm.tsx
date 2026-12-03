import { useId, useState, type FormEvent } from 'react';
import { useActions } from '../encounter/actions';

interface SaveFormProps {
  /** Stored artifact IDs (kind image) to keep together, in order. */
  artifactIds: string[];
  defaultTitle: string;
  /** Button text, e.g. "Save as exhibit". */
  label: string;
}

/**
 * Keep one or more pictures as a saved exhibit. The server copies each item's
 * source and credit; this form only asks for a title and an optional note.
 */
export function SaveForm({ artifactIds, defaultTitle, label }: SaveFormProps) {
  const actions = useActions();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(defaultTitle);
  const [note, setNote] = useState('');
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState<string>();
  const id = useId();
  if (!actions) return null;

  const kept = artifactIds.every((i) => actions.keptIds.has(i)) || state === 'saved';

  async function submit(e: FormEvent) {
    e.preventDefault();
    setState('saving');
    setError(undefined);
    try {
      await actions!.saveExhibit({ title: title.trim(), note: note.trim() || undefined, artifactIds });
      setState('saved');
      setOpen(false);
    } catch (err) {
      setState('idle');
      setError(`${(err as Error).message}. Nothing was lost; try again.`);
    }
  }

  if (kept) {
    return (
      <span className="chip" data-status="done">
        Kept on the shelf
      </span>
    );
  }

  if (!open) {
    return (
      <button type="button" className="btn btn--ghost" aria-expanded={false} onClick={() => setOpen(true)}>
        {label}
      </button>
    );
  }

  return (
    <form className="saveform" onSubmit={submit} aria-label={label}>
      <label htmlFor={`${id}-t`}>Name this exhibit</label>
      <input id={`${id}-t`} className="field" value={title} maxLength={200} required onChange={(e) => setTitle(e.target.value)} autoFocus />
      <label htmlFor={`${id}-n`}>
        A note for later <span className="saveform__hint">(optional)</span>
      </label>
      <textarea id={`${id}-n`} className="field" rows={2} value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
      {error ? (
        <p role="alert" className="saveform__error">
          {error}
        </p>
      ) : null}
      <div className="saveform__row">
        <button type="submit" className="btn" disabled={state === 'saving' || !title.trim()}>
          {state === 'saving' ? 'Keeping\u2026' : 'Keep it'}
        </button>
        <button type="button" className="btn btn--ghost" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}
