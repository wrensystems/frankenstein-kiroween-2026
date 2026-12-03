import type { Provenance as P } from '../../shared/contracts';

const EXECUTION_LABEL: Record<P['execution'], string> = {
  live: 'Live',
  cache: 'Cached',
  local: 'Computed here',
  simulated: 'Simulated',
};

const ORIGIN_LABEL: Record<P['dataOrigin'], string> = {
  public: 'public data',
  owner: 'your data',
  fictional: 'fictional data',
};

function day(iso: string, zone?: string): string {
  const base: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' };
  // dateStyle and timeStyle cannot be combined with timeZoneName, so a place's zone spells the fields out.
  const placed: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' };
  try {
    return new Date(iso).toLocaleString(undefined, zone ? { ...placed, timeZone: zone } : base);
  } catch {
    return new Date(iso).toLocaleString(undefined, base); // an unknown zone name: fall back to this browser's
  }
}

/**
 * Source, time, rights and execution, shown beside the thing they describe.
 * `zone` is the place's own IANA zone: the "as of" instant is about that place, so it reads in that zone.
 */
export function Provenance({ provenance: p, zone }: { provenance: P; zone?: string }) {
  return (
    <div className="provenance" data-execution={p.execution}>
      <p className="provenance-credit">{p.rights.credit}</p>
      <p className="provenance-meta">
        <span className={`badge badge-${p.execution}`}>{EXECUTION_LABEL[p.execution]}</span>{' '}
        {p.source.url ? <a href={p.source.url} target="_blank" rel="noreferrer">{p.source.name}</a> : p.source.name}
        {' · '}
        {ORIGIN_LABEL[p.dataOrigin]}
        {' · '}
        <time dateTime={p.retrievedAt}>retrieved {day(p.retrievedAt)}</time>
        {p.asOf && p.asOf !== p.retrievedAt ? (
          <>
            {' · '}
            <time dateTime={p.asOf}>as of {day(p.asOf, zone)}</time>
          </>
        ) : null}
        {p.rights.license ? (
          <>
            {' · '}
            {p.rights.licenseUrl ? <a href={p.rights.licenseUrl} target="_blank" rel="noreferrer">{p.rights.license}</a> : p.rights.license}
          </>
        ) : null}
      </p>
      {p.note ? <p className="provenance-note">{p.note}</p> : null}
    </div>
  );
}
