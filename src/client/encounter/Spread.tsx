import { useId, useState, type FormEvent } from 'react';
import { ArtifactView } from '../artifacts/registry';
import { SaveForm } from '../components/SaveForm';
import { OriginContext, useActions } from './actions';
import { ReceiptNote } from './Outcomes';
import { searchKey, type SpreadItem } from './state';
import type { Receipt } from '../../shared/contracts';

/** "query" is a search; any other text argument is named as it is, e.g. "Change the seed". */
const changeLabel = (key: string) => (key === 'query' ? 'Change the search' : `Change the ${key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()}`);

/** The arguments of the call that produced these artifacts, with their one text argument changed. */
function Refine({ capability, args, title }: { capability: string; args: unknown; title: string }) {
  const actions = useActions();
  const key = searchKey(args);
  const current = key ? String((args as Record<string, unknown>)[key]) : '';
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(current);
  const id = useId();
  if (!actions || !key) return null;

  function submit(e: FormEvent) {
    e.preventDefault();
    const text = value.trim();
    if (!text) return;
    setOpen(false);
    actions!.invoke(capability, { ...(args as Record<string, unknown>), [key!]: text }, text);
  }

  if (!open) {
    return (
      <button type="button" className="btn btn--quiet" aria-expanded={false} onClick={() => setOpen(true)} disabled={actions.busy}>
        {changeLabel(key)}
      </button>
    );
  }
  return (
    <form className="refine" onSubmit={submit} aria-label={changeLabel(key)}>
      <label htmlFor={`${id}-q`}>{changeLabel(key)} and run {title} again</label>
      <input id={`${id}-q`} className="field" value={value} onChange={(e) => setValue(e.target.value)} autoFocus maxLength={200} />
      <div className="saveform__row">
        <button type="submit" className="btn" disabled={!value.trim() || actions.busy}>
          Run again
        </button>
        <button type="button" className="btn btn--ghost" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * Artifacts that arrived together sit together, largest first-class surface of
 * the exchange. The footer holds what applies to the whole call.
 */
export function Spread({ items, receipts = [], titleOf }: { items: SpreadItem[]; receipts?: Receipt[]; titleOf(capability: string): string }) {
  const first = items[0]!;
  const images = items.filter((i) => i.stored.artifact.kind === 'image');
  const fromTurn = first.origin === 'turn';
  const label =
    first.origin === 'person' ? 'You showed me' : first.origin === 'shelf' ? 'From your shelf' : first.origin === 'work' ? 'Back from the background' : undefined;

  return (
    <section className="spread" aria-label={label ?? `Found: ${items.map((i) => i.stored.artifact.title).join(', ')}`}>
      {label ? <p className="spread__label marginalia">{label}</p> : null}
      {items.map((item) => (
        <OriginContext.Provider key={item.id} value={{ capability: item.capability, args: item.args, origin: item.origin }}>
          <ArtifactView stored={item.stored} />
        </OriginContext.Provider>
      ))}
      {receipts.map((r) => (
        <ReceiptNote key={r.effectKey} receipt={r} title={first.stored.artifact.title} />
      ))}
      {fromTurn && first.capability ? (
        <footer className="spread__footer">
          <Refine capability={first.capability} args={first.args} title={titleOf(first.capability)} />
          {images.length > 1 ? (
            <SaveForm
              artifactIds={images.map((i) => i.stored.artifact.id)}
              defaultTitle={`${images.length} pictures: ${String(Object.values((first.args ?? {}) as Record<string, unknown>).find((v) => typeof v === 'string') ?? first.stored.artifact.title)}`}
              label={`Keep these ${images.length} together`}
            />
          ) : null}
        </footer>
      ) : null}
    </section>
  );
}
