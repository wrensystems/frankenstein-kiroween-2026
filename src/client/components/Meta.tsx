import type { Provenance } from '../../shared/contracts';
import { EXECUTION, clock, rightsLine } from './format';

/**
 * One line beside the thing it describes: how it was obtained, from where, when,
 * under what rights. The full provenance sits one click away in <Provenance />.
 */
export function Meta({ provenance: p, source }: { provenance: Provenance; source?: { name: string; url?: string } }) {
  const ex = EXECUTION[p.execution];
  const src = source ?? p.source;
  return (
    <p className="meta" data-execution={p.execution}>
      <span className="tag" data-exec={p.execution} title={ex.plain}>
        <span aria-hidden="true">{ex.glyph}</span> {ex.label}
      </span>
      <span>
        {src.url ? (
          <a href={src.url} target="_blank" rel="noreferrer">
            {src.name}
          </a>
        ) : (
          src.name
        )}
      </span>
      <time dateTime={p.retrievedAt}>
        <span className="sr-only">retrieved </span>
        {clock(p.retrievedAt)}
      </time>
      <span>{rightsLine(p)}</span>
    </p>
  );
}
