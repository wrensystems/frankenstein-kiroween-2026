import { useState, type ReactNode } from 'react';
import type { ArtifactOf, Provenance as P, SourceIdentity } from '../../shared/contracts';
import { Meta } from './Meta';
import { Provenance } from './Provenance';
import { Zoom } from './Zoom';
import './plate.css';

type ImageRef = ArtifactOf<'image'>['payload']['image'];

export interface PlateProps {
  title: string;
  headingLevel?: 2 | 3 | 4;
  image: ImageRef;
  /** link_out: the host refuses embedding, so only credit and a link are shown. */
  embed?: 'direct' | 'link_out';
  maker?: string;
  date?: string;
  /** Credit line shown with the picture, always. */
  credit: string;
  source: SourceIdentity;
  /** The record page at the source. Also the link-out target when the image cannot be embedded. */
  link?: string;
  provenance?: P;
  /** The creature's or the person's note about this item. */
  note?: string;
  kept?: boolean;
  /** Controls placed after the standard ones. */
  children?: ReactNode;
}

/** The size the zoom view asks the IIIF server for; the plain URL stands in when there is none. */
export function zoomSource(image: ImageRef): string {
  return image.iiifBase ? `${image.iiifBase}/full/1686,/0/default.jpg` : image.url;
}

/**
 * One picture on the table. The picture is the largest thing on the page. Its
 * credit, source, time and status sit directly under it. When the host refuses
 * embedding, the plate says so plainly and links out; it never proxies around it.
 */
export function Plate({ title, headingLevel = 3, image, embed = 'direct', maker, date, credit, source, link, provenance, note, kept, children }: PlateProps) {
  const [broken, setBroken] = useState(false);
  const [zooming, setZooming] = useState(false);
  const Heading = `h${headingLevel}` as 'h2' | 'h3' | 'h4';
  const linkOut = embed === 'link_out' || broken;
  const openAt = link ?? source.url ?? image.url;
  const ratio = image.width && image.height ? `${image.width} / ${image.height}` : '4 / 3';

  return (
    <figure className={`plate${kept ? ' plate--kept' : ''}`}>
      {linkOut ? (
        <div className="plate__stage plate__stage--linkout">
          <div className="plate__frame">
            <p className="plate__frame-title">{title}</p>
            <p>
              {embed === 'link_out'
                ? 'The museum does not let other sites show this picture.'
                : 'This picture did not load here.'}{' '}
              It is credited below, and you can look at it where it lives.
            </p>
            <a className="btn" href={openAt} target="_blank" rel="noreferrer">
              Open at {source.name} <span aria-hidden="true">{'\u2197'}</span>
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </div>
        </div>
      ) : (
        <div className="plate__stage" style={{ aspectRatio: ratio }}>
          <button
            type="button"
            className="plate__zoom"
            aria-haspopup="dialog"
            aria-label={`Zoom in on ${title}`}
            onClick={() => setZooming(true)}
          >
            <img src={image.url} alt={image.alt} loading="lazy" decoding="async" onError={() => setBroken(true)} />
            <span className="plate__zoomhint" aria-hidden="true">
              Zoom
            </span>
          </button>
          <Zoom
            open={zooming}
            onClose={() => setZooming(false)}
            src={zoomSource(image)}
            fallbackSrc={image.url}
            alt={image.alt}
            title={title}
            credit={credit}
          />
        </div>
      )}

      <figcaption className="plate__caption">
        <Heading className="plate__title">{title}</Heading>
        {maker || date ? (
          <p className="plate__maker">
            {maker}
            {maker && date ? ', ' : ''}
            {date}
          </p>
        ) : null}
        {provenance ? (
          <Meta provenance={provenance} source={source} />
        ) : (
          // A kept item has no fresh provenance of its own, but it keeps the museum it came from.
          <p className="meta">
            <span>
              {source.url ? (
                <a href={source.url} target="_blank" rel="noreferrer">
                  {source.name}
                </a>
              ) : (
                source.name
              )}
            </span>
          </p>
        )}
        <p className="plate__credit">{credit}</p>
        {note ? <p className="marginalia plate__note">{note}</p> : null}
        <div className="plate__actions">
          {!linkOut && openAt ? (
            <a className="btn btn--ghost" href={openAt} target="_blank" rel="noreferrer">
              At the source <span aria-hidden="true">{'\u2197'}</span>
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          ) : null}
          {children}
        </div>
        {provenance ? (
          <details className="plate__details">
            <summary>Where this came from</summary>
            <Provenance provenance={provenance} />
          </details>
        ) : null}
      </figcaption>
    </figure>
  );
}
