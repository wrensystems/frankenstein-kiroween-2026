import { useId } from 'react';
import type { ArtifactOf } from '../../../shared/contracts';
import { Provenance } from '../../components/Provenance';
import type { ArtifactRenderer } from '../types';
import { EVENT_LABEL, compassOf, localClock, localDate, localHours, moonLitPath, moonMirrored, polarPoint, utcOffsetOf } from './chart';
import './sky.css';

/**
 * Sky renderer: a polar chart (altitude from the centre outward, azimuth around
 * the rim, units on the axes), a moon disc, a day timeline for rise/set/twilight,
 * tables with the same numbers, and the text summary. Nothing here depends on
 * colour or motion alone: every mark has a text label or a table row.
 */

const R = 120; // chart radius in SVG units
const RINGS = [0, 30, 60];

type Sky = ArtifactOf<'sky'>['payload'];

function PolarChart({ payload, titleId, descId }: { payload: Sky; titleId: string; descId: string }) {
  const up = payload.bodies.filter((b) => b.altitudeDeg > 0);
  const down = payload.bodies.length - up.length;
  return (
    <svg className="sky-chart" viewBox="-160 -150 320 300" role="img" aria-labelledby={`${titleId} ${descId}`}>
      <title id={titleId}>Sky chart: altitude and azimuth</title>
      <desc id={descId}>
        {`Polar chart looking up. The centre is straight overhead (altitude 90 degrees), the outer circle is the horizon (0 degrees). Azimuth runs around the rim: north at the top, east at the left. ${up.length} of ${payload.bodies.length} bodies are above the horizon${down ? `; the other ${down} are not drawn` : ''}. The table below lists every value.`}
      </desc>
      <circle className="sky-dome" cx={0} cy={0} r={R} />
      {RINGS.map((alt) => (
        <g key={alt}>
          <circle className="sky-ring" cx={0} cy={0} r={(R * (90 - alt)) / 90} />
          {alt > 0 ? (
            <text className="sky-ring-label" x={3} y={-(R * (90 - alt)) / 90 + 10}>
              {alt}°
            </text>
          ) : null}
        </g>
      ))}
      {[0, 90, 180, 270].map((az) => {
        const a = polarPoint(0, az, R);
        const t = polarPoint(-9, az, R);
        return (
          <g key={az}>
            <line className="sky-spoke" x1={0} y1={0} x2={a.x} y2={a.y} />
            <text className="sky-cardinal" x={t.x} y={t.y} textAnchor="middle" dominantBaseline="middle">
              {compassOf(az)}
            </text>
          </g>
        );
      })}
      <text className="sky-ring-label" x={0} y={R + 28} textAnchor="middle">
        Altitude: 0° at the rim (horizon), 90° at the centre (overhead)
      </text>
      {up.map((b) => {
        const p = polarPoint(b.altitudeDeg, b.azimuthDeg, R);
        const left = p.x > 40;
        return (
          <g key={b.body} className="sky-body">
            <circle cx={p.x} cy={p.y} r={b.body === 'Sun' || b.body === 'Moon' ? 6 : 4} />
            <text x={p.x + (left ? -9 : 9)} y={p.y + 4} textAnchor={left ? 'end' : 'start'}>
              {b.body}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function MoonDisc({ payload }: { payload: Sky }) {
  const mp = payload.moonPhase!;
  const mirrored = moonMirrored(mp.angleDeg, payload.place.latitudeDeg);
  const id = useId();
  return (
    <figure className="sky-moon">
      <svg viewBox="-50 -50 100 100" role="img" aria-labelledby={`${id}-t`}>
        <title id={`${id}-t`}>{`${mp.name}, ${mp.illuminationPct}% lit`}</title>
        <circle className="sky-moon-dark" cx={0} cy={0} r={40} />
        <path className="sky-moon-lit" d={moonLitPath(mp.angleDeg, 40)} transform={mirrored ? 'scale(-1 1)' : undefined} />
        <circle className="sky-moon-edge" cx={0} cy={0} r={40} />
      </svg>
      <figcaption>
        <strong>{mp.name}</strong>
        <br />
        {mp.illuminationPct}% lit, phase angle {mp.angleDeg}°
      </figcaption>
    </figure>
  );
}

const MARK: Record<string, string> = {
  rise: 'M 0 -6 L 6 5 L -6 5 Z', // triangle up
  set: 'M 0 6 L 6 -5 L -6 -5 Z', // triangle down
  culmination: 'M -5 0 A 5 5 0 1 0 5 0 A 5 5 0 1 0 -5 0 Z', // circle
  dawn: 'M 0 -6 L 6 0 L 0 6 L -6 0 Z', // diamond
  civil_dusk: 'M 0 -6 L 6 0 L 0 6 L -6 0 Z',
  nautical_dusk: 'M 0 -6 L 6 0 L 0 6 L -6 0 Z',
  astronomical_dusk: 'M 0 -6 L 6 0 L 0 6 L -6 0 Z',
};

function Timeline({ payload, titleId }: { payload: Sky; titleId: string }) {
  const rows = [...new Set(payload.events.map((e) => e.body))];
  const W = 640;
  const left = 70;
  const plot = W - left - 14;
  const H = 18 + rows.length * 30 + 34;
  const x = (h: number) => left + (plot * h) / 24;
  return (
    <svg className="sky-timeline" viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby={titleId}>
      <title id={titleId}>Timeline of the local day, 00:00 to 24:00. Every time is also listed in the table below.</title>
      {Array.from({ length: 9 }, (_, i) => i * 3).map((h) => (
        <g key={h}>
          <line className="sky-grid" x1={x(h)} x2={x(h)} y1={8} y2={H - 30} />
          <text className="sky-ring-label" x={x(h)} y={H - 16} textAnchor="middle">
            {String(h).padStart(2, '0')}
          </text>
        </g>
      ))}
      <text className="sky-ring-label" x={left + plot / 2} y={H - 3} textAnchor="middle">
        Local clock time, 24-hour ({payload.zone})
      </text>
      {rows.map((body, i) => {
        const y = 24 + i * 30;
        return (
          <g key={body}>
            <text className="sky-row-label" x={left - 8} y={y + 4} textAnchor="end">
              {body}
            </text>
            <line className="sky-row" x1={left} x2={left + plot} y1={y} y2={y} />
            {payload.events
              .filter((e) => e.body === body && e.at)
              .map((e, k) => (
                <path key={`${e.kind}-${k}`} className={`sky-mark sky-mark-${e.kind}`} d={MARK[e.kind]} transform={`translate(${x(localHours(e.at!))} ${y})`} />
              ))}
          </g>
        );
      })}
    </svg>
  );
}

const SkyArtifact: ArtifactRenderer<'sky'> = ({ artifact }) => {
  const { payload } = artifact;
  const id = useId();
  const place = payload.place.name ?? `${payload.place.latitudeDeg.toFixed(2)}°, ${payload.place.longitudeDeg.toFixed(2)}°`;
  const hasEvents = payload.events.length > 0;
  const happened = payload.events.filter((e) => e.at).length;
  return (
    <figure className="artifact artifact-sky">
      <figcaption>
        <h3>{artifact.title}</h3>
        <p className="sky-when">
          {place} · {localDate(payload.at)}
          {hasEvents ? '' : ` ${localClock(payload.at)}`} · {payload.zone} ({utcOffsetOf(payload.at)}) · local time
        </p>
      </figcaption>

      <div className="sky-visuals">
        {payload.bodies.length > 0 ? <PolarChart payload={payload} titleId={`${id}-ct`} descId={`${id}-cd`} /> : null}
        {payload.moonPhase ? <MoonDisc payload={payload} /> : null}
      </div>

      {payload.bodies.length > 0 ? (
        <table className="sky-table">
          <caption>Where each body is (degrees)</caption>
          <thead>
            <tr>
              <th scope="col">Body</th>
              <th scope="col">Altitude (°)</th>
              <th scope="col">Azimuth (°)</th>
              <th scope="col">Direction</th>
              <th scope="col">Up?</th>
            </tr>
          </thead>
          <tbody>
            {payload.bodies.map((b) => (
              <tr key={b.body}>
                <th scope="row">{b.body}</th>
                <td>{b.altitudeDeg.toFixed(1)}</td>
                <td>{b.azimuthDeg.toFixed(1)}</td>
                <td>{compassOf(b.azimuthDeg)}</td>
                <td>{b.altitudeDeg > 0 ? 'Above horizon' : 'Below horizon'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      {hasEvents ? (
        <>
          <Timeline payload={payload} titleId={`${id}-tt`} />
          <table className="sky-table">
            <caption>
              Events, local time in {payload.zone} ({happened} of {payload.events.length} happen this day)
            </caption>
            <thead>
              <tr>
                <th scope="col">Body</th>
                <th scope="col">Event</th>
                <th scope="col">Local time (24 h)</th>
              </tr>
            </thead>
            <tbody>
              {payload.events.map((e, i) => (
                <tr key={`${e.body}-${e.kind}-${i}`}>
                  <th scope="row">{e.body}</th>
                  <td>{EVENT_LABEL[e.kind] ?? e.kind}</td>
                  <td>{e.at ? localClock(e.at) : 'Does not happen this day'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="sky-legend">Timeline marks: ▲ rise, ▼ set, ● highest point, ◆ twilight (dawn or dusk).</p>
        </>
      ) : null}

      <section className="sky-summary" aria-labelledby={`${id}-sum`}>
        <h4 id={`${id}-sum`}>Text summary</h4>
        <p>{payload.summary}</p>
      </section>
      <Provenance provenance={artifact.provenance} zone={payload.zone} />
    </figure>
  );
};

export default SkyArtifact;
