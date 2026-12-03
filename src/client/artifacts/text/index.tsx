import { Fragment, type ReactNode } from 'react';
import { Meta } from '../../components/Meta';
import type { ArtifactRenderer } from '../types';
import './text.css';

/** **bold**, *italic*, `code` and [text](https://link); only http(s) links are made. Everything is escaped by React. */
function inline(text: string, links: boolean): ReactNode[] {
  const out: ReactNode[] = [];
  const re = links ? /(\[[^\]]+\]\(https?:\/\/[^\s)]+\)|\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g : /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith('[')) {
      const at = t.lastIndexOf('](');
      out.push(
        <a key={k++} href={t.slice(at + 2, -1)} target="_blank" rel="noopener noreferrer">
          {t.slice(1, at)}
        </a>,
      );
    } else if (t.startsWith('**')) out.push(<strong key={k++}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith('`')) out.push(<code key={k++}>{t.slice(1, -1)}</code>);
    else out.push(<em key={k++}>{t.slice(1, -1)}</em>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** shortcut: a small markdown subset (headings, bullet lists, paragraphs, http(s) links); no images or HTML. Upgrade when a text artifact needs more. */
export function markdownBlocks(body: string, links = false): ReactNode[] {
  const blocks = body.replace(/\r\n/g, '\n').split(/\n{2,}/);
  return blocks
    .map((block, i) => {
      const lines = block.split('\n').filter((l) => l.trim());
      if (!lines.length) return null;
      if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
        return (
          <ul key={i}>
            {lines.map((l, j) => (
              <li key={j}>{inline(l.replace(/^\s*[-*]\s+/, ''), links)}</li>
            ))}
          </ul>
        );
      }
      const heading = /^(#{1,3})\s+(.*)$/.exec(lines[0]!);
      if (heading && lines.length === 1) return <h4 key={i}>{inline(heading[2]!, links)}</h4>;
      return (
        <p key={i}>
          {lines.map((l, j) => (
            <Fragment key={j}>
              {j > 0 ? <br /> : null}
              {inline(l, links)}
            </Fragment>
          ))}
        </p>
      );
    })
    .filter(Boolean);
}

/** Words on the table: a note, a summary, a transcript. Source and time sit under it. */
const TextArtifact: ArtifactRenderer<'text'> = ({ artifact }) => {
  const { format, body } = artifact.payload;
  return (
    <article className="note-sheet">
      <h3 className="note-sheet__title">{artifact.title}</h3>
      <div className="note-sheet__body">{format === 'markdown' ? markdownBlocks(body, true) : <p className="note-sheet__plain">{body}</p>}</div>
      <Meta provenance={artifact.provenance} />
    </article>
  );
};

export default TextArtifact;
