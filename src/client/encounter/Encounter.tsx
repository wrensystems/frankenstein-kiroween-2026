import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import type { Execution } from '../../shared/contracts';
import { ApprovalCard, CreatureLine, Notice, PersonLine, Step } from './Entries';
import { Spread } from './Spread';
import { toBlocks, type Entry } from './state';

interface EncounterProps {
  entries: Entry[];
  busy: boolean;
  titleOf(capability: string): string;
  destinationOf(capability: string): { mode: Execution; hosts?: string } | undefined;
  onStop(): void;
  onRetry(entry: Extract<Entry, { kind: 'step' }>): void;
  onApprove(entry: Extract<Entry, { kind: 'approval' }>): void;
  onDecline(entry: Extract<Entry, { kind: 'approval' }>): void;
  /** Shown while the exchange is empty. */
  arrival: ReactNode;
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduce';

/**
 * The one continuing exchange. Newest at the bottom, like a letter being written.
 * New things scroll into view without moving keyboard focus.
 */
export function Encounter({ entries, busy, titleOf, destinationOf, onStop, onRetry, onApprove, onDecline, arrival }: EncounterProps) {
  const blocks = useMemo(() => toBlocks(entries), [entries]);
  const endRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const seen = useRef(0);

  useEffect(() => {
    const end = endRef.current;
    if (entries.length > seen.current && seen.current > 0) {
      // A new entry: glide to it (a jump when motion is reduced).
      end?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'end' });
    }
    seen.current = entries.length;
  }, [entries.length]);

  // Replayed history opens at the latest entry, with a jump rather than a glide.
  // Pictures that load afterwards push the end down, so stay on it until the person scrolls.
  const hasEntries = entries.length > 0;
  useEffect(() => {
    if (!hasEntries) return;
    const list = listRef.current;
    const toEnd = () => endRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
    toEnd();
    let touched = false;
    const touch = () => (touched = true);
    const events = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;
    for (const e of events) window.addEventListener(e, touch, { once: true, passive: true });
    const ro = new ResizeObserver(() => !touched && toEnd());
    if (list) ro.observe(list);
    const stop = window.setTimeout(() => ro.disconnect(), 2500);
    return () => {
      window.clearTimeout(stop);
      ro.disconnect();
      for (const e of events) window.removeEventListener(e, touch);
    };
  }, [hasEntries]);

  if (!entries.length) return <div className="exchange exchange--arrival">{arrival}</div>;

  return (
    <div className="exchange">
      <ol className="exchange__list" ref={listRef}>
        {blocks.map((b) => (
          <li key={b.kind === 'spread' ? b.key : b.entry.id} className={`exchange__item exchange__item--${b.kind === 'spread' ? 'spread' : b.entry.kind}`}>
            {b.kind === 'spread' ? (
              <Spread items={b.items} titleOf={titleOf} />
            ) : b.entry.kind === 'person' ? (
              <PersonLine text={b.entry.text} />
            ) : b.entry.kind === 'creature' ? (
              <CreatureLine text={b.entry.text} />
            ) : b.entry.kind === 'notice' ? (
              <Notice text={b.entry.text} />
            ) : b.entry.kind === 'approval' ? (
              <ApprovalCard
                entry={b.entry}
                title={titleOf(b.entry.record.capability)}
                destination={destinationOf(b.entry.record.capability)}
                onApprove={() => onApprove(b.entry as Extract<Entry, { kind: 'approval' }>)}
                onDecline={() => onDecline(b.entry as Extract<Entry, { kind: 'approval' }>)}
              />
            ) : (
              <Step
                step={b.entry}
                title={titleOf(b.entry.capability)}
                busy={busy}
                onStop={onStop}
                onRetry={() => onRetry(b.entry as Extract<Entry, { kind: 'step' }>)}
              />
            )}
          </li>
        ))}
      </ol>
      <div ref={endRef} aria-hidden="true" />
    </div>
  );
}
