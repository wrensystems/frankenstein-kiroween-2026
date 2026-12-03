import { useState } from 'react';
import type { HabitatSummary } from '../../shared/contracts';
import { Sheet } from '../components/Sheet';
import './habitat.css';

const ORIGIN: Record<HabitatSummary['dataOrigin'], string> = {
  fictional: 'Fictional: made up for this demo',
  owner: 'Yours',
  public: 'Public data',
};

/**
 * Where we are. Each habitat is a self-contained world of synthetic memories; the
 * person can move between them or start the current one over. Starting over
 * deletes things, so it asks twice, in words, not with a browser pop-up.
 */
export function HabitatSheet({
  open,
  onClose,
  habitats,
  current,
  busy,
  onSelect,
  onReset,
}: {
  open: boolean;
  onClose(): void;
  habitats: HabitatSummary[];
  current: HabitatSummary;
  busy: boolean;
  onSelect(id: string): Promise<void>;
  onReset(): Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();

  async function act(fn: () => Promise<void>) {
    setWorking(true);
    setError(undefined);
    try {
      await fn();
      setConfirming(false);
      onClose();
    } catch (e) {
      setError(`${(e as Error).message}. Nothing was changed.`);
    } finally {
      setWorking(false);
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Where we are" side="left">
      <p className="habitat__intro">
        Everything I know here comes from one habitat. The demo ones are made up: they hold no one's real life.
      </p>
      <ul className="habitat__list">
        {habitats.map((h) => {
          const here = h.id === current.id;
          return (
            <li key={h.id}>
              <button
                type="button"
                className="habitat__card"
                aria-pressed={here}
                disabled={busy || working}
                onClick={() => (here ? onClose() : void act(() => onSelect(h.id)))}
              >
                <span className="habitat__name">
                  {h.name}
                  {here ? <span className="chip" data-status="done">Here</span> : null}
                </span>
                <span className="habitat__where">
                  {h.city} &middot; {ORIGIN[h.dataOrigin]}
                </span>
                <span className="habitat__desc">{h.description}</span>
              </button>
            </li>
          );
        })}
      </ul>

      <div className="habitat__reset">
        <h3>Start {current.name} over</h3>
        <p>This deletes its conversation and its kept exhibits, and puts back its starting history.</p>
        {confirming ? (
          <div className="habitat__confirm" role="group" aria-label="Confirm start over">
            <button type="button" className="btn" disabled={working || busy} onClick={() => void act(onReset)}>
              Yes, delete them and start over
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => setConfirming(false)}>
              Keep everything
            </button>
          </div>
        ) : (
          <button type="button" className="btn btn--ghost" disabled={busy || working} onClick={() => setConfirming(true)}>
            Start over&hellip;
          </button>
        )}
        {error ? (
          <p role="alert" className="saveform__error">
            {error}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}
