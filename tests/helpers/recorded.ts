import aic from '../fixtures/aic-search-lantern.json';
import met from '../fixtures/met-search-owl.json';
import type { HostContext } from '../../src/shared/contracts';

/**
 * Recorded transport for museum.find. Serves the dated AIC response for q=lantern
 * and the dated Met response for q=owl; every other query gets an empty, valid
 * answer from both museums. No request leaves the machine.
 */
export const AIC_RECORDED_AT = aic.retrievedAt;
export const MET_RECORDED_AT = met.retrievedAt;
const AIC_QUERY = new URL(aic.request).searchParams.get('q');
const MET_QUERY = new URL(met.request).searchParams.get('q');

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const recordedFetch = (async (input: string | URL | Request) => {
  const url = new URL(String(input));
  if (url.host === 'api.artic.edu') {
    return url.searchParams.get('q') === AIC_QUERY ? json(aic.response) : json({ pagination: { total: 0 }, config: aic.response.config, data: [] });
  }
  if (url.host === 'collectionapi.metmuseum.org') {
    if (url.pathname.endsWith('/v1.1/search')) return url.searchParams.get('q') === MET_QUERY ? json(met.search) : json({ total: 0, objectIDs: [] });
    const id = url.pathname.split('/').pop()!;
    const obj = (met.objects as Record<string, unknown>)[id];
    return obj ? json(obj) : json({ message: 'Not a valid object' }, 404);
  }
  throw new TypeError(`recordedFetch: no recording for ${url.host}`);
}) as typeof fetch;

export const offlineFetch = (async () => {
  throw new TypeError('fetch failed');
}) as unknown as typeof fetch;

export function host(at: Date, habitatId = 'hab_test'): HostContext {
  return { habitatId, actor: { kind: 'person', id: 'ses_test' }, deadline: new Date(at.getTime() + 30_000).toISOString(), budget: {} };
}
