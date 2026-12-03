import { describe, expect, it } from 'vitest';
import { execute } from '../src/server/executor';
import { discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';
import { FRAMES } from '../src/server/organs/story/frames';
import { host } from './helpers/recorded';

const NOW = new Date('2026-12-03T21:00:00.000Z');
const deps = { registry: discoverOrgans(), store: openStore(':memory:'), now: () => NOW };

async function step(seed: string, path: number[] = [], extra: object = {}) {
  const out = await execute(deps, { capability: 'story.dilemma', args: { seed, path, ...extra } }, host(NOW));
  if (!out.ok) throw new Error(`${out.failure.state}: ${out.failure.message}`);
  return out.result;
}
type Content = { title: string; text: string; stepId: string; path: number[]; choices: { index: number; label: string; path: number[] }[]; ending?: { title: string; values: string[] } };
const c = (r: { content: unknown }) => r.content as Content;

/** Every ending reachable from a seed, found by following each offered choice. */
async function walk(seed: string, path: number[] = []): Promise<{ path: number[]; r: Content }[]> {
  const r = c(await step(seed, path));
  if (r.choices.length === 0) return [{ path, r }];
  return (await Promise.all(r.choices.map((ch) => walk(seed, ch.path)))).flat();
}

describe('story.dilemma', () => {
  it('is registered, local, and returns a story artifact with original rights', async () => {
    expect(deps.registry.names()).toContain('story.dilemma');
    const r = await step('lantern study');
    expect(r.provenance).toMatchObject({ execution: 'local', rights: { status: 'original' } });
    expect(r.artifacts[0]).toMatchObject({ kind: 'story', payload: { storyId: 'lantern study', ending: false } });
  });

  it('gives the same step for the same seed and path, whatever the capitals or spacing of the seed', async () => {
    const a = c(await step('Lantern  Study', [1]));
    const b = c(await step('lantern study', [1]));
    expect(a.text.replace(/“[^”]*”/g, '')).toBe(b.text.replace(/“[^”]*”/g, ''));
    expect(c(await step('lantern study', [1])).text).toBe(b.text);
  });

  it('tells different stories for different seeds', async () => {
    const seeds = ['lantern study', 'a falling staircase', 'the blue door', 'justice', 'owl', 'a river at dusk', 'Gymnopédie', 'forgiveness'];
    const starts = await Promise.all(seeds.map(async (s) => c(await step(s)).text));
    expect(new Set(starts).size).toBe(seeds.length);
    // The seed picks among several frames, not one story with a different word in it.
    const frameTitles = new Set(starts.map((t) => t.split('.')[0]!.replace(/“[^”]*”/, '').trim()));
    expect(frameTitles.size).toBeGreaterThanOrEqual(3);
    expect(FRAMES.length).toBeGreaterThanOrEqual(5);
  });

  it('puts the seed in the story and keeps it as one quoted phrase', async () => {
    const r = c(await step('the blue door'));
    expect(r.text).toContain('“the blue door”');
  });

  it('offers 2 or 3 labelled game choices at every step, and the first choice changes what follows', async () => {
    const start = c(await step('lantern study'));
    expect(start.choices).toHaveLength(3);
    expect(start.stepId).toBe('step-1');
    expect(start.text).toMatch(/Game choice 1:/);
    expect(start.text).toMatch(/game choice, not advice/);
    const next = await Promise.all(start.choices.map(async (ch) => c(await step('lantern study', ch.path))));
    expect(new Set(next.map((n) => n.text)).size).toBe(3);
    // Each first choice leaves a different pair of options at step 2.
    expect(new Set(next.map((n) => n.choices.map((x) => x.label).join('|'))).size).toBe(3);
    for (const n of next) {
      expect(n.choices).toHaveLength(2);
      expect(n.stepId).toBe('step-2');
    }
  });

  it('reaches 12 different endings, each named, and no path ends early', async () => {
    const ends = await walk('lantern study');
    expect(ends).toHaveLength(12);
    expect(ends.every((e) => e.path.length === 3 && e.r.stepId === 'ending' && e.r.ending && e.r.choices.length === 0)).toBe(true);
    expect(new Set(ends.map((e) => e.r.text)).size).toBe(12);
    expect(new Set(ends.map((e) => e.r.ending!.title)).size).toBe(3);
  });

  it('lets the first choice decide which closing choices come at step 3', async () => {
    const start = c(await step('lantern study'));
    const closing = await Promise.all(
      start.choices.map(async (first) => {
        const middle = c(await step('lantern study', first.path));
        // Both middle choices lead to the same pair of closing choices: it is the first choice that decides.
        const pairs = await Promise.all(middle.choices.map(async (m) => c(await step('lantern study', m.path)).choices.map((x) => x.label).join('|')));
        expect(new Set(pairs).size).toBe(1);
        return pairs[0];
      }),
    );
    expect(new Set(closing).size).toBe(3);
  });

  it('makes the second choice change the text that follows it', async () => {
    const middle = c(await step('lantern study', [0]));
    const texts = await Promise.all(middle.choices.map(async (m) => c(await step('lantern study', m.path)).text));
    expect(new Set(texts).size).toBe(2);
  });

  it('treats only an owner seed as personal and gives the seed back for the next call', async () => {
    expect((await step('x', [], { seedOrigin: 'owner' })).provenance.sensitivity).toBe('personal');
    expect((await step('x', [], { seedOrigin: 'fictional' })).provenance.sensitivity).toBe('public');
    expect((await step('x', [], { seedOrigin: 'public' })).provenance.sensitivity).toBe('public');
    expect((await step('  The blue door ')).content).toMatchObject({ seed: 'The blue door' });
  });

  it('works for every frame: all paths end, and every ending says what it is', async () => {
    // Find one seed per frame by trying seeds until each frame title has appeared.
    const seen = new Map<string, string>();
    for (let i = 0; seen.size < FRAMES.length && i < 200; i++) {
      const seed = `seed ${i}`;
      const t = c(await step(seed)).title.replace(/“[^”]*”/, '').trim();
      if (!seen.has(t)) seen.set(t, seed);
    }
    expect(seen.size).toBe(FRAMES.length);
    for (const seed of seen.values()) {
      const ends = await walk(seed);
      expect(ends).toHaveLength(12);
      for (const e of ends) expect(e.r.text).toMatch(/Ending: .+\.\n/);
    }
  });

  it('refuses a choice that was not offered, with a next step', async () => {
    const out = await execute(deps, { capability: 'story.dilemma', args: { seed: 'x', path: [0, 2] } }, host(NOW));
    expect(out).toMatchObject({ ok: false, failure: { state: 'invalid_arguments' } });
    const tooLong = await execute(deps, { capability: 'story.dilemma', args: { seed: 'x', path: [0, 0, 0, 0] } }, host(NOW));
    expect(tooLong.ok).toBe(false);
  });

  it('puts the story id, the node, the path so far and the end in the story payload, and the choices lead on', async () => {
    type P = { storyId: string; nodeId: string; text: string; choices: { id: string; label: string }[]; path: { nodeId: string; choiceId: string }[]; ending: boolean };
    const payload = (r: { artifacts: { payload: unknown }[] }) => r.artifacts[0]!.payload as P;
    const start = payload(await step('lantern study'));
    expect(start.path).toEqual([]);
    expect(start.choices).toHaveLength(3);
    expect(start.text).not.toMatch(/Game choice|game choice, not advice/); // the renderer labels the choices itself
    // What a renderer does: path so far + the chosen id, sent back with the story id.
    const second = payload(await step(start.storyId, [Number(start.choices[1]!.id)]));
    expect(second.path).toEqual([{ nodeId: start.nodeId, choiceId: '1' }]);
    expect(second.nodeId).not.toBe(start.nodeId);
    const last = payload(await step(start.storyId, [1, Number(second.choices[0]!.id), 0]));
    expect(last).toMatchObject({ ending: true, choices: [] });
    expect(last.path).toHaveLength(3);
    expect(last.text).toMatch(/Ending: .+\.\n\nLooking back/);
  });

  it('accepts a seed of 200 characters and no more (it is the story id)', async () => {
    expect(c(await step('a'.repeat(200))).choices).toHaveLength(3);
    const out = await execute(deps, { capability: 'story.dilemma', args: { seed: 'a'.repeat(201) } }, host(NOW));
    expect(out).toMatchObject({ ok: false, failure: { state: 'invalid_arguments' } });
  });

  it('keeps the seed out of markup and carries its origin in provenance', async () => {
    const r = await step('![x](http://example.invalid/a.png) <script>', [], { seedOrigin: 'fictional' });
    expect(r.artifacts[0]).toMatchObject({ kind: 'story', provenance: { dataOrigin: 'fictional' } });
    expect(c(r).text).not.toMatch(/[<>]/);
  });
});
