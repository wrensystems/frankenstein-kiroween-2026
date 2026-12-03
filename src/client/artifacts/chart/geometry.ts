/** Pure chart geometry. No DOM, so tests run it in node. */

export interface Domain {
  min: number;
  max: number;
}

/** Steps tried for tick spacing, times a power of ten. 1.5 and 3 give 15 and 30, the natural steps for degrees. */
const STEPS = [1, 1.5, 2, 2.5, 3, 5];

/** Round tick values covering [min, max] with at most `maxCount` ticks. */
export function niceTicks(min: number, max: number, maxCount: number): number[] {
  const span = max - min;
  if (!(span > 0) || maxCount < 2) return [min];
  const base = 10 ** Math.floor(Math.log10(span / maxCount));
  for (const mult of [1, 10, 100]) {
    for (const s of STEPS) {
      const step = s * mult * base;
      const first = Math.ceil(min / step - 1e-9) * step;
      const ticks: number[] = [];
      for (let t = first; t <= max + step * 1e-9; t += step) ticks.push(Math.round(t / step) * step + 0); // + 0 turns -0 into 0
      if (ticks.length <= maxCount) return ticks;
    }
  }
  return [min, max];
}

/**
 * Domain for one axis. A full circle of degrees (unit "°", values inside 0 to
 * 360, spread over more than half the circle) is fixed at 0 to 360 so the signs
 * line up. Anything else is the data range with a little room, snapped outward to tick values.
 * shortcut: the degree rule is a guess from the unit text; give the payload a domain field when a second circular chart appears.
 */
export function domainOf(values: number[], unit: string | undefined, maxTicks: number): Domain {
  if (values.length === 0) return { min: 0, max: 1 };
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (unit === '\u00b0' && lo >= 0 && hi <= 360 && hi - lo > 180) return { min: 0, max: 360 };
  if (hi === lo) {
    lo -= 1;
    hi += 1;
  }
  const pad = (hi - lo) * 0.08;
  lo -= pad;
  hi += pad;
  const ticks = niceTicks(lo, hi, maxTicks);
  const step = ticks.length > 1 ? ticks[1]! - ticks[0]! : 1;
  return { min: Math.floor(lo / step + 1e-9) * step, max: Math.ceil(hi / step - 1e-9) * step };
}

export const scale = (d: Domain, v: number, from: number, to: number) => from + ((v - d.min) / (d.max - d.min)) * (to - from);

export interface LabelBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

const overlaps = (a: LabelBox, b: LabelBox) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export type Anchor = 'start' | 'middle' | 'end';

/**
 * Place one label per point beside its marker, covering neither another label nor
 * another point's marker, and staying inside `plot`. Tries right of the point, then
 * left, each nudged up and down, then centred above or below. A label that finds no
 * free spot keeps its first position (it overlaps rather than disappears).
 */
export function placeLabels(points: { x: number; y: number; text: string }[], plot: LabelBox, charWidth = 7, height = 13): { box: LabelBox; anchor: Anchor }[] {
  const R = 7; // marker half-size plus a little air
  const markers = points.map((p): LabelBox => ({ x: p.x - R, y: p.y - R, w: 2 * R, h: 2 * R }));
  const placed: LabelBox[] = [];
  return points.map((p, idx) => {
    const w = p.text.length * charWidth;
    const nudges = [0, -height, height, -2 * height, 2 * height, -3 * height, 3 * height, -4 * height, 4 * height];
    const right = p.x + 8 + w <= plot.x + plot.w;
    const side = (anchor: Anchor, dx: number) => nudges.map((dy) => ({ anchor, dx, dy }));
    const tries = [
      ...(right ? side('start', 8) : []),
      ...side('end', -8),
      ...(right ? [] : side('start', 8)),
      ...[-(R + height), R + height, -(R + 2 * height), R + 2 * height].map((dy) => ({ anchor: 'middle' as Anchor, dx: 0, dy })),
    ];
    let first: { box: LabelBox; anchor: Anchor } | undefined;
    for (const t of tries) {
      const x = t.anchor === 'start' ? p.x + t.dx : t.anchor === 'end' ? p.x + t.dx - w : p.x - w / 2;
      const box: LabelBox = { x, y: p.y + t.dy - height / 2, w, h: height };
      first ??= { box, anchor: t.anchor };
      const inside = box.x >= plot.x && box.x + box.w <= plot.x + plot.w && box.y >= plot.y && box.y + box.h <= plot.y + plot.h;
      if (inside && !placed.some((q) => overlaps(q, box)) && !markers.some((m, k) => k !== idx && overlaps(m, box))) {
        placed.push(box);
        return { box, anchor: t.anchor };
      }
    }
    placed.push(first!.box);
    return first!;
  });
}

/** Split a series into runs of consecutive points that have a value, so a gap breaks the line. */
export function runs<T extends { y: number | null }>(points: T[]): (T & { y: number })[][] {
  const out: (T & { y: number })[][] = [];
  let cur: (T & { y: number })[] = [];
  for (const p of points) {
    if (p.y === null) {
      if (cur.length) out.push(cur);
      cur = [];
    } else cur.push(p as T & { y: number });
  }
  if (cur.length) out.push(cur);
  return out;
}

/** x as a number: numbers pass through, ISO times become milliseconds. NaN for text that is not a time. */
export const xValue = (x: number | string): number => (typeof x === 'number' ? x : Date.parse(x));

/** Trim float noise for display: 29.5000001 becomes 29.5. */
export const shown = (v: number): string => String(Number(v.toFixed(2)));
