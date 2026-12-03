import { useId, type ReactNode } from 'react';
import type { ArtifactOf } from '../../../shared/contracts';
import { Meta } from '../../components/Meta';
import { Provenance } from '../../components/Provenance';
import type { ArtifactRenderer } from '../types';
import { domainOf, niceTicks, placeLabels, runs, scale, shown, xValue, type Domain } from './geometry';
import './chart.css';

type Payload = ArtifactOf<'chart'>['payload'];

const W = 320;
const H = 300;
const M = { left: 38, right: 12, top: 12, bottom: 26 };
const PLOT = { x: M.left, y: M.top, w: W - M.left - M.right, h: H - M.top - M.bottom };
const SHAPES = ['circle', 'square', 'diamond', 'triangle', 'cross', 'plus'] as const;
const GLYPH: Record<(typeof SHAPES)[number], string> = { circle: '\u25cf', square: '\u25a0', diamond: '\u25c6', triangle: '\u25b2', cross: '\u2715', plus: '\u271a' };

/** One marker at (x, y). Every series has its own shape and tone, so colour is never the only cue. */
function Marker({ shape, x, y }: { shape: (typeof SHAPES)[number]; x: number; y: number }) {
  const r = 4.5;
  switch (shape) {
    case 'square':
      return <rect x={x - r} y={y - r} width={2 * r} height={2 * r} />;
    case 'diamond':
      return <path d={`M${x} ${y - r - 1}L${x + r + 1} ${y}L${x} ${y + r + 1}L${x - r - 1} ${y}Z`} />;
    case 'triangle':
      return <path d={`M${x} ${y - r - 1}L${x + r + 1} ${y + r}L${x - r - 1} ${y + r}Z`} />;
    case 'cross':
      return <path className="chart__stroke-mark" d={`M${x - r} ${y - r}L${x + r} ${y + r}M${x + r} ${y - r}L${x - r} ${y + r}`} />;
    case 'plus':
      return <path className="chart__stroke-mark" d={`M${x - r - 1} ${y}H${x + r + 1}M${x} ${y - r - 1}V${y + r + 1}`} />;
    default:
      return <circle cx={x} cy={y} r={r} />;
  }
}

const axisCaption = (a: Payload['xAxis']) => (a.unit ? `${a.label} (${a.unit})` : a.label);

/**
 * A plain data chart: points and lines on two labelled axes, units named, gaps left as gaps.
 * The summary is the first thing a screen reader gets and is shown in full; every value is
 * also in a table. Single-point series are drawn as labelled markers (a placement, not a trend).
 */
const ChartArtifact: ArtifactRenderer<'chart'> = ({ artifact }) => {
  const { xAxis, yAxis, series, summary } = artifact.payload;
  const titleId = useId();
  const sumId = useId();

  const timeMode = series.some((s) => s.points.some((p) => typeof p.x === 'string'));
  const xs = series.flatMap((s) => s.points.map((p) => xValue(p.x))).filter((v) => Number.isFinite(v));
  const ys = series.flatMap((s) => s.points.map((p) => p.y)).filter((v): v is number => v !== null);

  let xd: Domain;
  let xTicks: number[];
  if (timeMode) {
    const lo = Math.min(...xs);
    const hi = Math.max(...xs);
    xd = hi > lo ? { min: lo, max: hi } : { min: lo - 36e5, max: hi + 36e5 };
    xTicks = Array.from({ length: 5 }, (_, i) => xd.min + ((xd.max - xd.min) * i) / 4);
  } else {
    xd = domainOf(xs, xAxis.unit, 13);
    xTicks = niceTicks(xd.min, xd.max, 13);
  }
  const yd = domainOf(ys, yAxis.unit, 6);
  const yTicks = niceTicks(yd.min, yd.max, 6);
  const px = (v: number) => scale(xd, v, PLOT.x, PLOT.x + PLOT.w);
  const py = (v: number) => scale(yd, v, PLOT.y + PLOT.h, PLOT.y);

  // Drop x tick labels that would touch their neighbour; the grid line stays.
  const labelEvery = Math.max(1, Math.ceil(30 / (xTicks.length > 1 ? Math.abs(px(xTicks[1]!) - px(xTicks[0]!)) : 30)));
  const span = xd.max - xd.min;
  const xText = (v: number) =>
    !timeMode
      ? shown(v)
      : span < 2 * 864e5
        ? new Date(v).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
        : new Date(v).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

  const single = series.every((s) => s.points.filter((p) => p.y !== null).length <= 1);
  // Tone cycles fastest and shape every sixth series, so 36 series each get their own pair.
  const marked = series.map((s, i) => ({ s, i, shape: SHAPES[Math.floor(i / 6) % SHAPES.length]!, tone: i % 6 }));
  // shortcut: direct labels only for up to 12 labelled points; past that they cover each other, so the legend names them instead.
  const direct = single && series.length <= 12;
  const labelled = direct
    ? marked.flatMap((m) => m.s.points.filter((p) => p.y !== null && Number.isFinite(xValue(p.x))).map((p) => ({ m, x: px(xValue(p.x)), y: py(p.y!), text: m.s.name })))
    : [];
  const labels = placeLabels(labelled, { x: PLOT.x, y: PLOT.y, w: PLOT.w, h: PLOT.h });

  const body: ReactNode[] = [];
  marked.forEach(({ s, i, shape, tone }) => {
    const drawn = s.points.filter((p) => Number.isFinite(xValue(p.x)));
    const lines = runs(drawn.map((p) => ({ x: px(xValue(p.x)), y: p.y === null ? null : py(p.y) })));
    body.push(
      <g key={i} className="chart__series" data-tone={tone}>
        {single
          ? null
          : lines
              .filter((r) => r.length > 1)
              .map((r, k) => <path key={k} className="chart__line" data-dash={i % 3} d={r.map((p, j) => `${j ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('')} />)}
        {lines.flat().map((p, k) => (
          <Marker key={k} shape={shape} x={p.x} y={p.y} />
        ))}
      </g>,
    );
  });

  return (
    <article className="chart-sheet" aria-labelledby={titleId}>
      <h3 className="chart-sheet__title" id={titleId}>
        {artifact.title}
      </h3>
      <figure className="chart-sheet__figure">
        <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby={titleId} aria-describedby={sumId} focusable="false">
          <rect className="chart__frame" x={PLOT.x} y={PLOT.y} width={PLOT.w} height={PLOT.h} />
          {yTicks.map((t) => (
            <g key={`y${t}`}>
              <line className="chart__grid" x1={PLOT.x} x2={PLOT.x + PLOT.w} y1={py(t)} y2={py(t)} />
              <text className="chart__tick" x={PLOT.x - 5} y={py(t)} textAnchor="end" dominantBaseline="middle">
                {shown(t)}
              </text>
            </g>
          ))}
          {xTicks.map((t, i) => (
            <g key={`x${t}`}>
              <line className="chart__grid chart__grid--x" x1={px(t)} x2={px(t)} y1={PLOT.y} y2={PLOT.y + PLOT.h} />
              {i % labelEvery === 0 ? (
                <text className="chart__tick" x={px(t)} y={PLOT.y + PLOT.h + 14} textAnchor="middle">
                  {xText(t)}
                </text>
              ) : null}
            </g>
          ))}
          {body}
          {labelled.map((l, k) => (
            <text key={k} className="chart__label" data-tone={l.m.tone} x={labels[k]!.anchor === 'start' ? labels[k]!.box.x : labels[k]!.anchor === 'end' ? labels[k]!.box.x + labels[k]!.box.w : labels[k]!.box.x + labels[k]!.box.w / 2} y={labels[k]!.box.y + labels[k]!.box.h / 2} textAnchor={labels[k]!.anchor} dominantBaseline="middle">
              {l.text}
            </text>
          ))}
        </svg>
        <figcaption className="chart-sheet__axes">
          <span>
            <strong>Across:</strong> {axisCaption(xAxis)}
            {timeMode ? ', in your time zone' : ''}
          </span>
          <span>
            <strong>Up:</strong> {axisCaption(yAxis)}
          </span>
        </figcaption>
      </figure>

      <p className="chart-sheet__summary" id={sumId}>
        {summary}
      </p>

      {!direct ? (
        <ul className="chart-sheet__legend" aria-label="Series">
          {marked.map(({ s, i, shape, tone }) => (
            <li key={i}>
              <span aria-hidden="true" className="chart-sheet__swatch" data-tone={tone}>
                {GLYPH[shape]}
              </span>{' '}
              {s.name}
            </li>
          ))}
        </ul>
      ) : null}

      <details className="chart-sheet__details">
        <summary>Show the numbers</summary>
        <div className="chart-sheet__table" role="region" aria-label="Chart values" tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col">Series</th>
                <th scope="col">{axisCaption(xAxis)}</th>
                <th scope="col">{axisCaption(yAxis)}</th>
              </tr>
            </thead>
            <tbody>
              {series.flatMap((s, i) =>
                s.points.map((p, k) => (
                  <tr key={`${i}-${k}`}>
                    <th scope="row">{s.name}</th>
                    <td>{typeof p.x === 'number' ? shown(p.x) : p.x}</td>
                    <td>{p.y === null ? 'no data' : shown(p.y)}</td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
      </details>

      <Meta provenance={artifact.provenance} />
      <details className="chart-sheet__details">
        <summary>Where this came from</summary>
        <Provenance provenance={artifact.provenance} />
      </details>
    </article>
  );
};

export default ChartArtifact;
