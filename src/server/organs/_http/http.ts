import type { z } from 'zod';
import { OrganFailure, type OrganContext } from '../../../shared/contracts';

/**
 * One JSON GET for the three public world organs (books.find, nature.find,
 * sky.viewing). Private helper: the registry only loads `organs/<name>/index.ts`.
 * Every failure becomes an OrganFailure that names the service and a next step.
 */

/** Open Library and iNaturalist ask callers to identify themselves. */
export const USER_AGENT = 'Frankenstein/0.1 (non-commercial prototype; https://github.com/wrensystems/frankenstein-kiroween-2026)';
const REQUEST_TIMEOUT_MS = 8000;

/** Rethrow a "service is down" failure with a page the person can open themselves. Other errors pass through. */
export function withLinkOut(err: unknown, url: string): never {
  if (err instanceof OrganFailure && ['unavailable', 'timeout', 'quota'].includes(err.failure.state)) {
    throw new OrganFailure({ ...err.failure, nextStep: `${err.failure.nextStep ?? 'Try again later.'} Or open ${url} yourself.` });
  }
  throw err;
}

export async function getJson<T>(ctx: OrganContext, url: string, schema: z.ZodType<T>, service: string): Promise<T> {
  let res: Response;
  try {
    res = await ctx.fetch(url, {
      headers: { accept: 'application/json', 'user-agent': USER_AGENT },
      signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
  } catch (err) {
    throw new OrganFailure({
      state: 'unavailable',
      message: `${service} could not be reached (${(err as Error).message}).`,
      nextStep: 'Try again in a moment.',
    });
  }
  if (res.status === 429) {
    const wait = Number(res.headers.get('retry-after'));
    throw new OrganFailure({
      state: 'quota',
      message: `${service} is rate limiting requests.`,
      nextStep: 'Wait a little before asking again.',
      ...(Number.isFinite(wait) && wait > 0 ? { retryAfterMs: Math.round(wait * 1000) } : {}),
    });
  }
  if (res.status === 404) throw new OrganFailure({ state: 'not_found', message: `${service} has no record for that request.` });
  if (!res.ok) {
    throw new OrganFailure({ state: 'unavailable', message: `${service} answered HTTP ${res.status}.`, nextStep: 'Try again in a moment.' });
  }
  const body = await res.json().catch(() => undefined);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new OrganFailure({ state: 'invalid_result', message: `${service} answered in a shape this app does not recognise.`, nextStep: 'Try again later.' });
  }
  return parsed.data;
}
