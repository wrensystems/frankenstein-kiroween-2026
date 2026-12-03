import { useState } from 'react';
import { Provenance } from '../../components/Provenance';
import type { ArtifactRenderer } from '../types';

/** Minimal credited image renderer. Owner after Genesis foundation: experience specialist. */
const ImageArtifact: ArtifactRenderer<'image'> = ({ artifact }) => {
  const { image, maker, objectDate, link, embed } = artifact.payload;
  const [broken, setBroken] = useState(embed === 'link_out');
  const ratio = image.width && image.height ? `${image.width} / ${image.height}` : undefined;
  return (
    <figure className="artifact artifact-image">
      {broken ? (
        // shortcut: the image host can refuse embedded requests (bot check); a top-level visit usually passes.
        <p className="artifact-image-missing" role="status">
          {artifact.provenance.source.name} does not allow this image to be shown here.{' '}
          <a href={image.url} target="_blank" rel="noreferrer">Open the image</a>.
        </p>
      ) : (
        <a href={link ?? image.url} target="_blank" rel="noreferrer">
          <img src={image.url} alt={image.alt} style={{ aspectRatio: ratio }} loading="lazy" onError={() => setBroken(true)} />
        </a>
      )}
      <figcaption>
        <h3>{artifact.title}</h3>
        <p>
          {maker}
          {objectDate ? `, ${objectDate}` : ''}
        </p>
        <Provenance provenance={artifact.provenance} />
      </figcaption>
    </figure>
  );
};

export default ImageArtifact;
