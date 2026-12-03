import type { StoredArtifact } from '../../shared/contracts';
import { Sheet } from '../components/Sheet';
import { dayAndClock } from '../components/format';
import './shelf.css';

export type ShelfStatus = 'loading' | 'ready' | 'unavailable';

function exhibitItems(stored: StoredArtifact) {
  return stored.artifact.kind === 'exhibit' ? stored.artifact.payload.items : [];
}

/**
 * The saved exhibits. Opening one lays it back on the table from the stored
 * copy: no search runs and nothing is fetched again.
 */
export function Shelf({
  open,
  onClose,
  status,
  exhibits,
  onOpen,
  onRetry,
}: {
  open: boolean;
  onClose(): void;
  status: ShelfStatus;
  exhibits: StoredArtifact[];
  onOpen(stored: StoredArtifact): void;
  onRetry(): void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Kept exhibits">
      {status === 'loading' ? <p role="status">Opening the shelf&hellip;</p> : null}
      {status === 'unavailable' ? (
        <div role="alert" className="shelf__empty">
          <p>The shelf is not reachable right now. Nothing has been lost.</p>
          <button type="button" className="btn btn--ghost" onClick={onRetry}>
            Try again
          </button>
        </div>
      ) : null}
      {status === 'ready' && exhibits.length === 0 ? (
        <p className="shelf__empty marginalia">
          Nothing kept yet. When something earns a place, &ldquo;Save as exhibit&rdquo; puts it here, with its credit and source.
        </p>
      ) : null}
      {status === 'ready' && exhibits.length ? (
        <ul className="shelf__list">
          {exhibits.map((s) => {
            const items = exhibitItems(s);
            const thumb = items[0];
            return (
              <li key={s.artifact.id}>
                <button
                  type="button"
                  className="shelf__card"
                  onClick={() => {
                    onOpen(s);
                    onClose();
                  }}
                >
                  <span className="shelf__thumb" aria-hidden="true">
                    <span className="shelf__glyph">{'\u2726'}</span>
                    {thumb ? <img src={thumb.image.url} alt="" loading="lazy" onError={(e) => (e.currentTarget.hidden = true)} /> : null}
                  </span>
                  <span className="shelf__text">
                    <span className="shelf__title">{s.artifact.title}</span>
                    <span className="shelf__meta">
                      {items.length} {items.length === 1 ? 'picture' : 'pictures'} &middot; kept{' '}
                      <time dateTime={s.createdAt}>{dayAndClock(s.createdAt)}</time>
                    </span>
                    {s.artifact.kind === 'exhibit' && s.artifact.payload.note ? (
                      <span className="shelf__note">&ldquo;{s.artifact.payload.note}&rdquo;</span>
                    ) : null}
                    <span className="shelf__action">Lay it back on the table</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </Sheet>
  );
}
