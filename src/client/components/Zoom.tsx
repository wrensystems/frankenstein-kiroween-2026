import { useEffect, useRef, useState } from 'react';

const LEVELS = [1, 2, 3, 4] as const;

interface ZoomProps {
  open: boolean;
  onClose(): void;
  src: string;
  fallbackSrc: string;
  alt: string;
  title: string;
  credit: string;
}

/**
 * A native modal <dialog>: focus is trapped, Esc closes, focus returns to the
 * control that opened it. Zoom steps are buttons and +/- keys; panning is the
 * scroll area, which takes arrow keys when focused.
 */
export function Zoom({ open, onClose, src, fallbackSrc, alt, title, credit }: ZoomProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [level, setLevel] = useState(0);
  const [source, setSource] = useState(src);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setLevel(0);
      setSource(src);
      d.showModal();
    }
    if (!open && d.open) d.close();
  }, [open, src]);

  const zoomIn = () => setLevel((l) => Math.min(LEVELS.length - 1, l + 1));
  const zoomOut = () => setLevel((l) => Math.max(0, l - 1));
  const pct = LEVELS[level]! * 100;

  return (
    <dialog
      ref={ref}
      className="zoom"
      aria-label={`Zoom: ${title}`}
      onClose={onClose}
      onKeyDown={(e) => {
        if (e.key === '+' || e.key === '=') zoomIn();
        if (e.key === '-') zoomOut();
        if (e.key === '0') setLevel(0);
      }}
    >
      <div className="zoom__bar">
        <button type="button" className="btn btn--ghost" onClick={zoomOut} disabled={level === 0} aria-label="Zoom out">
          <span aria-hidden="true">&minus;</span>
        </button>
        <output className="zoom__level" aria-live="polite">
          {pct === 100 ? 'Fit' : `${pct}%`}
        </output>
        <button type="button" className="btn btn--ghost" onClick={zoomIn} disabled={level === LEVELS.length - 1} aria-label="Zoom in">
          <span aria-hidden="true">+</span>
        </button>
        <button type="button" className="btn zoom__close" onClick={onClose} autoFocus>
          Close
        </button>
      </div>
      <div className="zoom__scroll" tabIndex={0} role="group" aria-label="Image. Scroll or use arrow keys to pan.">
        <img
          src={source}
          alt={alt}
          style={{ width: `${pct}%` }}
          onError={() => setSource((s) => (s === fallbackSrc ? s : fallbackSrc))}
        />
      </div>
      <p className="zoom__credit">{credit}</p>
    </dialog>
  );
}
