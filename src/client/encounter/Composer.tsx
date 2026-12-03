import { useEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import type { StoredArtifact } from '../../shared/contracts';
import { CaptureTray } from '../capture';

export interface QuickTool {
  capability: string;
  title: string;
  description: string;
}

interface ComposerProps {
  draft: string;
  onDraft(text: string): void;
  busy: boolean;
  onSend(): void;
  onStop(): void;
  onFocusChange(focused: boolean): void;
  attachments: StoredArtifact[];
  onAttach(stored: StoredArtifact): void;
  onDetach(id: string): void;
  /** Shown only when the voice is a fixture and free text cannot choose a faculty. */
  quickTools: QuickTool[];
  onQuickTool(tool: QuickTool): void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** The "Show me something" tray (picture, camera, microphone). */
  trayOpen: boolean;
  onTray(open: boolean): void;
}

/**
 * One message box. Enter sends, Shift+Enter adds a line, Esc stops what is
 * running. The draft is only cleared by the caller after a turn succeeds.
 */
export function Composer({
  draft,
  onDraft,
  busy,
  onSend,
  onStop,
  onFocusChange,
  attachments,
  onAttach,
  onDetach,
  quickTools,
  onQuickTool,
  inputRef,
  trayOpen: showTray,
  onTray: setShowTray,
}: ComposerProps) {
  const form = useRef<HTMLFormElement>(null);
  const bar = useRef<HTMLDivElement>(null);

  // Publish the bar's height so the page can keep focused and scrolled-to things clear of it.
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const set = () => document.documentElement.style.setProperty('--composer-h', `${el.offsetHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => {
      ro.disconnect();
      document.documentElement.style.removeProperty('--composer-h');
    };
  }, []);

  function key(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (draft.trim() && !busy) onSend();
    }
    if (e.key === 'Escape' && busy) onStop();
  }

  const lines = Math.min(8, Math.max(2, draft.split('\n').length));

  return (
    <div className="composer-bar" ref={bar}>
    {showTray ? (
      // Outside the form so its buttons never submit the draft. Closing the tray unmounts it, which releases the camera and microphone.
      <div id="capture-tray" className="composer composer--tray">
        <CaptureTray onArtifact={(stored) => { onAttach(stored); setShowTray(false); }} />
      </div>
    ) : null}
    <form
      ref={form}
      id="composer"
      className="composer"
      aria-label="Message"
      onSubmit={(e) => {
        e.preventDefault();
        if (draft.trim() && !busy) onSend();
      }}
    >
      {attachments.length ? (
        <ul className="composer__attached" aria-label="Attached to your next message">
          {attachments.map((a) => (
            <li key={a.artifact.id} className="chip" data-status="waiting">
              {a.artifact.title}
              <button type="button" className="composer__remove" onClick={() => onDetach(a.artifact.id)} aria-label={`Remove ${a.artifact.title}`}>
                <span aria-hidden="true">&times;</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <label htmlFor="draft" className="sr-only">
        Say something to Frankenstein
      </label>
      <textarea
        id="draft"
        ref={inputRef}
        className="field composer__text"
        value={draft}
        rows={lines}
        maxLength={4000}
        placeholder="Say something, or ask what we can do&hellip;"
        aria-describedby="composer-hint"
        onChange={(e) => onDraft(e.target.value)}
        onFocus={() => onFocusChange(true)}
        onBlur={() => onFocusChange(false)}
        onKeyDown={key}
      />

      <div className="composer__row">
        <button type="button" className="btn btn--quiet" aria-expanded={showTray} aria-controls="capture-tray" onClick={() => setShowTray(!showTray)}>
          Show me something
        </button>
        <p id="composer-hint" className="composer__hint">
          Enter sends. Shift+Enter adds a line.{busy ? ' Esc stops.' : ''}
        </p>
        <div className="composer__send">
          {busy ? (
            <button type="button" className="btn btn--ghost" onClick={onStop}>
              Stop
            </button>
          ) : null}
          <button type="submit" className="btn" disabled={busy || !draft.trim()}>
            Send
          </button>
        </div>
      </div>

      {quickTools.length && draft.trim() ? (
        <div className="composer__tools" role="group" aria-label="Choose how to use your words">
          <p className="composer__tools-note">No language model is connected, so I cannot choose for you. Use your words with:</p>
          {quickTools.map((t) => (
            <button key={t.capability} type="button" className="btn btn--quiet" disabled={busy || !draft.trim()} title={t.description} onClick={() => onQuickTool(t)}>
              {t.title}
            </button>
          ))}
        </div>
      ) : null}
    </form>
    </div>
  );
}
