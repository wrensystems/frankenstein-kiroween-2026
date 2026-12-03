import type { OrganDescription } from '../../shared/contracts';
import { textArgument } from '../api';

/**
 * The one free-text argument of a capability, when a single plain line of text is
 * all it needs. IDs, dates and other patterned or fixed-choice strings are not
 * free text: typing a sentence there would only be refused.
 */
export function freeTextArg(o: Pick<OrganDescription, 'argsSchema'>): string | undefined {
  const key = textArgument(o.argsSchema);
  if (!key) return undefined;
  const prop = ((o.argsSchema.properties ?? {}) as Record<string, { pattern?: string; format?: string; enum?: unknown[] }>)[key];
  return prop && !prop.pattern && !prop.format && !prop.enum ? key : undefined;
}
