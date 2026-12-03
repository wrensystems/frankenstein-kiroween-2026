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

function day(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Source, time, rights and execution, shown beside the thing they describe. */
export function Provenance({ provenance: p }: { provenance: P }) {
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
            <time dateTime={p.asOf}>as of {day(p.asOf)}</time>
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
