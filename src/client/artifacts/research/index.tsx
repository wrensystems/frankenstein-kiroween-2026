import { useEffect, useState } from 'react';
import type { ArtifactOf, SourceIdentity, StoredArtifact } from '../../../shared/contracts';
import { getArtifact } from '../../cognition/calls';
import { Meta } from '../../components/Meta';
import type { ArtifactRenderer } from '../types';
import './research.css';

type Research = ArtifactOf<'research'>;

const STATUS: Record<Research['payload']['status'], { chip: string; status: 'done' | 'waiting' | 'failed' | 'working'; says: string }> = {
  queued: { chip: 'Waiting its turn', status: 'waiting', says: 'Not started yet. It stays here while we talk.' },
  running: { chip: 'Working', status: 'working', says: 'Still reading. I will fill this in here when it is done.' },
  done: { chip: 'Done', status: 'done', says: '' },
  failed: { chip: 'Did not finish', status: 'failed', says: 'It did not finish. Nothing below should be taken as a result.' },
  cancelled: { chip: 'Cancelled', status: 'waiting', says: 'Cancelled before it finished.' },
};

const POLL_MS = 8000;

/** One citation: the source's name, linked when it has a page, with its upstream ID. */
function Citation({ source }: { source: SourceIdentity }) {
  const link = source.url && /^https?:\/\//i.test(source.url) ? source.url : undefined;
  return (
    <li>
      {link ? (
        <a href={link} target="_blank" rel="noreferrer">
          {source.name}
        </a>
      ) : (
        source.name
      )}
      {source.upstreamId ? <span className="research__id"> ({source.upstreamId})</span> : null}
    </li>
  );
}

/**
 * A bounded research assignment and what it found. Every finding sits beside the sources
 * it cites; every finding carries at least one source (the contract requires it). While it is pending the sheet says so and
 * quietly re-reads itself until it finishes.
 */
const ResearchArtifact: ArtifactRenderer<'research'> = ({ artifact: first, stored: firstStored }) => {
  const [current, setCurrent] = useState<StoredArtifact>(firstStored);
  const artifact = current.artifact.kind === 'research' ? current.artifact : first;
  const p = artifact.payload;
  const pending = p.status === 'queued' || p.status === 'running';

  useEffect(() => {
    if (!pending) return;
    const t = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      getArtifact(first.id).then(
        (s) => s.artifact.kind === 'research' && setCurrent(s),
        () => undefined,
      );
    }, POLL_MS);
    return () => window.clearInterval(t);
  }, [pending, first.id]);

  const s = STATUS[p.status];
  return (
    <article className="artifact research-sheet" aria-busy={pending || undefined}>
      <h3 className="research-sheet__title">{artifact.title}</h3>
      <p className="research__status">
        <span className="chip" data-status={s.status}>
          {s.chip}
        </span>{' '}
        <span className="marginalia">{s.says}</span>
      </p>
      <p className="research__question">
        <span className="research__label">Asked</span> {p.question}
      </p>
      {p.summary ? <p className="research__summary">{p.summary}</p> : null}
      {p.findings.length ? (
        <ol className="research__findings" aria-label="Findings">
          {p.findings.map((f, i) => (
            <li key={i}>
              <p>{f.text}</p>
              <ul className="research__cites" aria-label="Sources">
                {f.citations.map((c, j) => (
                  <Citation key={j} source={c} />
                ))}
              </ul>
            </li>
          ))}
        </ol>
      ) : p.status === 'done' ? (
        <p className="marginalia">It finished without anything I can cite, so I am not claiming a finding.</p>
      ) : null}
      <Meta provenance={artifact.provenance} />
    </article>
  );
};

export default ResearchArtifact;
