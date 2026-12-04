/**
 * The model cites remembered notes as `[clm_…]` (one or several IDs, comma separated).
 * A person never sees those IDs: the line shows a small "remembered" mark instead,
 * and "Why did you bring that up?" searches with the words alone.
 */
const CITE = /\s*\[(clm_[A-Za-z0-9_-]+(?:\s*,\s*clm_[A-Za-z0-9_-]+)*)\]/g;
/** A citation still arriving at the end of a streamed line ("[cl", "[clm_8d5"). */
const PARTIAL = /\s*\[(?:c(?:l(?:m(?:_[A-Za-z0-9_,\s-]*)?)?)?)?$/;

export type LinePart = { kind: 'text'; text: string } | { kind: 'cite'; claimIds: string[] };

export function splitCitations(text: string, streaming = false): LinePart[] {
  const source = streaming ? text.replace(PARTIAL, '') : text;
  const parts: LinePart[] = [];
  let last = 0;
  for (const m of source.matchAll(CITE)) {
    if (m.index > last) parts.push({ kind: 'text', text: source.slice(last, m.index) });
    parts.push({ kind: 'cite', claimIds: m[1]!.split(',').map((s) => s.trim()) });
    last = m.index + m[0].length;
  }
  if (last < source.length) parts.push({ kind: 'text', text: source.slice(last) });
  return parts;
}

/** The line's words without citations, for searching memory. */
export const withoutCitations = (text: string) =>
  splitCitations(text)
    .flatMap((p) => (p.kind === 'text' ? [p.text] : []))
    .join('')
    .trim();
