import { useEffect, useState } from 'react';
import type { ClaimRecord } from '../../shared/contracts';
import { Sheet } from '../components/Sheet';
import { NotConnected, listClaims } from './calls';
import { ClaimCard } from './ClaimCard';

type View = { state: 'loading' } | { state: 'ready'; claims: ClaimRecord[] } | { state: 'failed'; message: string };

/** Everything I am holding for this habitat, each detail correctable on the spot. */
export function MemorySheet({ open, onClose }: { open: boolean; onClose(): void }) {
  const [view, setView] = useState<View>({ state: 'loading' });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setView({ state: 'loading' });
    listClaims().then(
      (r) => live && setView({ state: 'ready', claims: r.claims }),
      (e: Error) => live && setView({ state: 'failed', message: e instanceof NotConnected ? 'Memory is not connected in this build yet.' : `${e.message.replace(/\.$/, '')}.` }),
    );
    return () => {
      live = false;
    };
  }, [open, tick]);

  return (
    <Sheet open={open} onClose={onClose} title="What I remember">
      {view.state === 'loading' ? (
        <p role="status" className="marginalia">
          Looking&hellip;
        </p>
      ) : view.state === 'failed' ? (
        <div role="alert">
          <p>{view.message}</p>
          <button type="button" className="btn btn--ghost" onClick={() => setTick((n) => n + 1)}>
            Try again
          </button>
        </div>
      ) : view.claims.length ? (
        <>
          <p className="marginalia">Each detail says how I know it. Correct it, forget it, or keep it away from any model.</p>
          <ul className="why__claims">
            {view.claims.map((c) => (
              <li key={c.id}>
                <ClaimCard claim={c} />
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="marginalia">I am not holding anything yet.</p>
      )}
    </Sheet>
  );
}
