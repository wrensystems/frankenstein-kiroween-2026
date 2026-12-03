import type { Provenance } from '../../shared/contracts';

export type ConnectorMode = 'fixture' | 'http';

export interface ConnectorEnv {
  mode: ConnectorMode;
  now(): Date;
}

/** Data origin and execution for a result. Fixture results always say simulated and fictional. */
export function resultOrigin(env: ConnectorEnv): Pick<Provenance, 'dataOrigin' | 'execution'> {
  return env.mode === 'fixture' ? { dataOrigin: 'fictional', execution: 'simulated' } : { dataOrigin: 'owner', execution: 'live' };
}

export const SIMULATED_NOTE = 'Simulated: answered by recorded documentation examples, not by the live service. Nothing was saved in a real account.';

/** Provenance for one thing from a connector, carrying the origin and execution labels. */
export function connectorProvenance(
  env: ConnectorEnv,
  p: {
    service: string;
    upstreamId?: string;
    url?: string;
    credit: string;
    sensitivity: Provenance['sensitivity'];
    note?: string;
  },
): Provenance {
  const simulated = env.mode === 'fixture';
  const notes = [simulated ? SIMULATED_NOTE : undefined, p.note].filter(Boolean);
  return {
    source: { name: simulated ? `${p.service} (fixture)` : p.service, url: simulated ? undefined : p.url, upstreamId: p.upstreamId },
    retrievedAt: env.now().toISOString(),
    rights: { status: 'owner', credit: p.credit },
    sensitivity: p.sensitivity,
    ...resultOrigin(env),
    note: notes.length > 0 ? notes.join(' ') : undefined,
  };
}
