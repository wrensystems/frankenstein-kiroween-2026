import { useEffect, useId, useRef, type ReactNode } from 'react';
import './sheet.css';

interface SheetProps {
  open: boolean;
  onClose(): void;
  title: string;
  /** Where it slides from on wide screens. It is always a bottom sheet on narrow ones. */
  side?: 'left' | 'right';
  children: ReactNode;
}

/**
 * A sheet laid over the encounter: a native modal <dialog>, so focus is trapped,
 * Esc closes and focus returns to whatever opened it. Clicking the backdrop closes it.
 */
export function Sheet({ open, onClose, title, side = 'right', children }: SheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={`sheet sheet--${side}`}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      {open ? (
        <div className="sheet__inner">
          <header className="sheet__head">
            <h2 id={titleId} className="sheet__title">
              {title}
            </h2>
            <button type="button" className="btn btn--ghost" onClick={onClose}>
              Close
            </button>
          </header>
          <div className="sheet__body">{children}</div>
        </div>
      ) : null}
    </dialog>
  );
}
