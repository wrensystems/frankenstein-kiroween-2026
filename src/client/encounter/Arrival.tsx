import { useId, useState, type FormEvent } from 'react';
import type { OrganDescription, ProviderInfo } from '../../shared/contracts';
import { CaptureEntry } from './capture';

/**
 * The first thing a visitor meets, before anything has been said: an offer of
 * three ways in. It never explains the product; it invites.
 */
export function Arrival({
  provider,
  artFinder,
  busy,
  onTalk,
  onFindArt,
}: {
  provider: ProviderInfo;
  /** A ready faculty that returns pictures and takes one line of text, if any. */
  artFinder?: OrganDescription;
  busy: boolean;
  onTalk(): void;
  onFindArt(text: string): void;
}) {
  const id = useId();
  const [query, setQuery] = useState('');

  function submit(e: FormEvent) {
    e.preventDefault();
    if (query.trim()) onFindArt(query.trim());
  }

  return (
    <section className="arrival" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`} className="arrival__line">
        Put something strange on the table. I will tell you what I notice.
      </h2>
      <p className="marginalia arrival__aside">A dream, a door, a photograph, a sound you cannot place. I do not mind being wrong, only being bored.</p>

      <ul className="arrival__ways">
        <li>
          <button type="button" className="btn btn--quiet" onClick={onTalk}>
            Talk with me
          </button>
        </li>
        {CaptureEntry ? (
          <li>
            <p className="arrival__way-note">Show me something: use the camera, screen or upload buttons by the message box.</p>
          </li>
        ) : null}
        {artFinder ? (
          <li>
            <form className="arrival__find" onSubmit={submit}>
              <label htmlFor={`${id}-q`}>Explore a work of art</label>
              <div className="arrival__find-row">
                <input
                  id={`${id}-q`}
                  className="field"
                  value={query}
                  maxLength={200}
                  placeholder="a lantern, a blue door, a ship at night"
                  onChange={(e) => setQuery(e.target.value)}
                />
                <button type="submit" className="btn" disabled={busy || !query.trim()}>
                  {artFinder.title}
                </button>
              </div>
            </form>
          </li>
        ) : null}
      </ul>

      {provider.kind === 'fixture' ? (
        <p className="arrival__honest">
          <span className="tag" data-exec="simulated">
            <span aria-hidden="true">{'\u25a8'}</span> Fixture
          </span>{' '}
          No language model is connected in this build. I can still look things up when you choose how.
        </p>
      ) : null}
    </section>
  );
}
