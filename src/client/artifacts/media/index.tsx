import { useState } from 'react';
import { Provenance } from '../../components/Provenance';
import type { ArtifactRenderer } from '../types';

/**
 * Person-supplied still or audio clip. The server holds raw bytes in memory only,
 * so after a restart the `ref` is gone: the card then says so instead of showing
 * a broken picture. Audio is labelled as not transcribed until a transcript exists.
 */
const MediaArtifact: ArtifactRenderer<'media'> = ({ artifact }) => {
  const p = artifact.payload;
  const [gone, setGone] = useState(false);
  const ratio = p.width && p.height ? `${p.width} / ${p.height}` : undefined;
  const seconds = p.durationMs !== undefined ? `${(p.durationMs / 1000).toFixed(1)} s` : undefined;

  return (
    <figure className={`artifact artifact-media artifact-media-${p.mediaKind}`}>
      {gone ? (
        <p className="artifact-media-gone" role="status">
          The server no longer holds this {p.mediaKind === 'still' ? 'picture' : 'recording'}. Its record is kept; the file is not.
        </p>
      ) : p.mediaKind === 'still' ? (
        <img src={p.ref} alt={p.alt || 'A picture you provided'} style={{ aspectRatio: ratio }} onError={() => setGone(true)} />
      ) : (
        <audio controls src={p.ref} aria-label={p.alt || 'A recording you made'} onError={() => setGone(true)} />
      )}
      <figcaption>
        <h3>{artifact.title}</h3>
        {p.mediaKind === 'audio' ? (
          <p>
            <span className="badge">{p.transcript ? 'Transcript' : 'Not transcribed'}</span> {seconds} {p.mime}
          </p>
        ) : (
          <p>
            {p.width && p.height ? `${p.width}×${p.height} px, ` : ''}
            {p.mime}
          </p>
        )}
        {p.alt ? <p>{p.alt}</p> : null}
        {p.transcript ? <blockquote>{p.transcript}</blockquote> : null}
        <Provenance provenance={artifact.provenance} />
      </figcaption>
    </figure>
  );
};

export default MediaArtifact;
