import type { Execution, Provenance } from '../../shared/contracts';

/** Every execution mode keeps its own word AND its own glyph: colour is never the only cue. */
export const EXECUTION: Record<Execution, { label: string; glyph: string; plain: string }> = {
  live: { label: 'Live', glyph: '\u25cf', plain: 'fetched live just now' },
  cache: { label: 'From cache', glyph: '\u25d4', plain: 'served from an earlier, dated copy' },
  local: { label: 'Worked out here', glyph: '\u25c6', plain: 'computed on this machine' },
  simulated: { label: 'Simulated', glyph: '\u25a8', plain: 'simulated: not a real result from the service' },
};

export function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export function dayAndClock(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function rightsLine(p: Provenance): string {
  const r = p.rights;
  if (r.status === 'public_domain') return r.license ? `Public domain (${r.license})` : 'Public domain';
  if (r.status === 'licensed') return r.license ?? 'Licensed';
  if (r.status === 'owner') return 'Yours';
  if (r.status === 'original') return 'Original to this app';
  if (r.status === 'restricted') return 'Restricted';
  return 'Rights unknown';
}

/** Human host name for one service URL, e.g. "api.artic.edu". */
export function hostOf(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).host;
  } catch {
    return undefined;
  }
}

/**
 * Host names for a connection's `service`, which may name several services
 * joined by commas or spaces. "https://a.org, https://b.org" becomes "a.org, b.org".
 */
export function hostsOf(service?: string): string | undefined {
  if (!service) return undefined;
  const hosts = [...new Set(service.split(/[,\s]+/).filter(Boolean).map((s) => hostOf(s) ?? s))];
  return hosts.length ? hosts.join(', ') : undefined;
}
