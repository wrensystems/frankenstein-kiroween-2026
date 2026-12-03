/**
 * Plain words for argument problems. A schema (zod) refusal is for developers
 * ("Too small: expected string to have >=20 characters"); the person gets one
 * short sentence that names the field and the limit. A message a schema author
 * wrote by hand is already plain and is kept as written.
 */

export interface IssueLike {
  code?: string;
  path?: readonly PropertyKey[];
  message?: string;
  origin?: string;
  minimum?: number | bigint;
  maximum?: number | bigint;
  values?: readonly unknown[];
  keys?: readonly string[];
}

/** The start of every message zod writes itself. Anything else was written by a person. */
const ZOD_DEFAULT = /^(Too (small|big)|Invalid |Unrecognized|Expected|Input not)/;

function fieldOf(path: IssueLike['path']): string {
  const last = [...(path ?? [])].reverse().find((p) => typeof p === 'string') as string | undefined;
  if (!last) return 'This';
  const words = last.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const plural = (n: number | bigint, one: string, many: string) => `${n} ${Number(n) === 1 ? one : many}`;

export function plainIssue(i: IssueLike): string {
  if (i.message && !ZOD_DEFAULT.test(i.message)) return i.message;
  const field = fieldOf(i.path);
  switch (i.code) {
    case 'too_small':
      if (i.origin === 'string') return i.minimum === 1 ? `${field} cannot be empty.` : `${field} needs at least ${plural(i.minimum ?? 1, 'character', 'characters')}.`;
      if (i.origin === 'array') return `Choose at least ${i.minimum ?? 1}.`;
      return `${field} must be at least ${i.minimum}.`;
    case 'too_big':
      if (i.origin === 'string') return `${field} can be at most ${plural(i.maximum ?? 0, 'character', 'characters')}.`;
      if (i.origin === 'array') return `Choose at most ${i.maximum}.`;
      return `${field} must be at most ${i.maximum}.`;
    case 'invalid_type':
      return /received undefined/.test(i.message ?? '') ? `${field} is needed.` : `${field} is not in the form I expected.`;
    case 'invalid_format':
      return `${field} is not in the right form.`;
    case 'invalid_value':
      return i.values?.length ? `${field} must be one of: ${i.values.map(String).join(', ')}.` : `${field} is not one I know.`;
    case 'unrecognized_keys':
      return `I did not expect: ${(i.keys ?? []).join(', ')}.`;
    default:
      return `${field} is not valid.`;
  }
}

/** One sentence per distinct problem, in order. */
export function plainIssues(issues: readonly unknown[]): string {
  const out = issues.filter((i): i is IssueLike => !!i && typeof i === 'object').map(plainIssue);
  return [...new Set(out)].join(' ') || 'That was not accepted.';
}
