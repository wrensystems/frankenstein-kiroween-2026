import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Artifact, type HostContext, type StoredArtifact } from '../src/shared/contracts';
import { execute } from '../src/server/executor';
import { discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';
import ChartArtifact from '../src/client/artifacts/chart';
import { domainOf, niceTicks, placeLabels, runs } from '../src/client/artifacts/chart/geometry';
import TarotArtifact from '../src/client/artifacts/tarot';

const NOW = new Date('2026-12-03T06:00:00.000Z');
const host: HostContext = { habitatId: 'hab_test', actor: { kind: 'person', id: 'ses_test' }, deadline: new Date(NOW.getTime() + 30_000).toISOString(), budget: {} };
const deps = { registry: discoverOrgans(), store: openStore(':memory:'), now: () => NOW };

async function call(capability: string, args: unknown) {
  const out = await execute(deps, { capability, args }, host);
  if (!out.ok) throw new Error(`${capability} failed: ${out.failure.state} ${out.failure.message}`);
  return out.result;
}
const render = (R: any, artifact: Artifact) =>
  renderToStaticMarkup(createElement(R, { artifact, stored: { artifact, habitatId: 'hab_test', turnId: null, createdAt: NOW.toISOString() } satisfies StoredArtifact }));
const greenwich = { name: 'Greenwich', latitudeDeg: 51.4769, longitudeDeg: 0 };

describe('chart geometry', () => {
  it('puts ticks every 30 degrees on a full circle and keeps the circle fixed', () => {
    expect(niceTicks(0, 360, 13)).toEqual([0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330, 360]);
    expect(domainOf([12.3, 200.1, 301.9], '°', 13)).toEqual({ min: 0, max: 360 });
    expect(domainOf([-3, 4], '°', 6).min).toBeLessThanOrEqual(-3);
  });

  it('keeps labels of close points apart and inside the plot', () => {
    const plot = { x: 0, y: 0, w: 300, h: 200 };
    const placed = placeLabels([{ x: 100, y: 100, text: 'Mars' }, { x: 102, y: 100, text: 'Jupiter' }, { x: 290, y: 100, text: 'Pluto' }], plot);
    const [a, b, c] = placed.map((p) => p.box);
    expect(a!.y + a!.h <= b!.y || b!.y + b!.h <= a!.y).toBe(true);
    expect(c!.x + c!.w).toBeLessThanOrEqual(plot.w);
    expect(placed[2]!.anchor).toBe('end');
  });

  it('breaks a line at a gap', () => {
    expect(runs([{ y: 1 }, { y: 2 }, { y: null }, { y: 3 }]).map((r) => r.length)).toEqual([2, 1]);
  });
});

describe('tarot and chart renderers', () => {
  it('shows a tarot draw with its label, every question, the draw ID and the source', async () => {
    const r = await call('tarot.draw', { spread: 'three', dataOrigin: 'fictional' });
    const a = r.artifacts[0]!;
    expect(Artifact.parse(a).kind).toBe('tarot');
    const html = render(TarotArtifact, a);
    expect(html).toContain('Symbolic');
    expect(html).toContain('predicts nothing');
    for (const c of (r.content as any).cards) {
      expect(html).toContain(c.position);
      expect(html).toContain(c.name);
      expect(html).toContain(c.prompt.replace(/'/g, '&#x27;'));
    }
    expect(html).toContain((r.content as any).drawId);
    expect(html).toContain('Worked out here');
  });

  it('shows the astrology chart with units, labelled markers, the label and a table of numbers', async () => {
    const r = await call('astrology.signs', { place: greenwich, zone: 'UTC', date: '2026-12-03', time: '12:00' });
    const a = r.artifacts[0]!;
    expect(a.kind).toBe('chart');
    const html = render(ChartArtifact, a);
    expect(html).toContain('not scientific evidence');
    expect(html).toContain('Ecliptic longitude');
    expect(html).toContain('>360<');
    expect(html).toContain('Show the numbers');
    for (const body of ['Sun', 'Moon', 'Pluto', 'Ascendant']) expect(html).toContain(`>${body}<`);
    expect(html).toContain('role="img"');
  });

  it('draws a line chart with a gap and says "no data" in the table', () => {
    const a = Artifact.parse({
      id: 'c1',
      kind: 'chart',
      title: 'Hourly cloud',
      payload: {
        xAxis: { label: 'Time' },
        yAxis: { label: 'Cloud cover', unit: '%' },
        series: [{ name: 'Cloud', points: [{ x: '2026-12-03T00:00:00Z', y: 10 }, { x: '2026-12-03T01:00:00Z', y: null }, { x: '2026-12-03T02:00:00Z', y: 40 }] }],
        summary: 'Cloud cover, with one hour missing.',
      },
      provenance: { source: { name: 'Test' }, retrievedAt: NOW.toISOString(), rights: { status: 'original', credit: 'Test' }, sensitivity: 'public', dataOrigin: 'fictional', execution: 'simulated' },
    });
    const html = render(ChartArtifact, a);
    expect(html).toContain('no data');
    expect(html).toContain('Simulated');
    expect(html).toContain('Cloud cover (%)');
  });
});
