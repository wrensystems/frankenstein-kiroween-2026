import { describe, expect, it } from 'vitest';
import type { HostContext } from '../src/shared/contracts';
import { execute } from '../src/server/executor';
import { discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';
import { DECK, shuffled } from '../src/server/organs/tarot/deck';

const NOW = new Date('2026-12-03T06:00:00.000Z');
const host: HostContext = { habitatId: 'hab_test', actor: { kind: 'person', id: 'ses_test' }, deadline: new Date(NOW.getTime() + 30_000).toISOString(), budget: {} };
const deps = { registry: discoverOrgans(), store: openStore(':memory:'), now: () => NOW };

const run = (args: unknown) => execute(deps, { capability: 'tarot.draw', args }, host);
async function call(args: unknown) {
  const out = await run(args);
  if (!out.ok) throw new Error(`tarot.draw failed: ${out.failure.state} ${out.failure.message}`);
  return out.result;
}
const ids = (r: { content: unknown }) => (r.content as any).cards.map((c: any) => c.cardId);

describe('tarot deck', () => {
  it('is 78 distinct cards with an original prompt each', () => {
    expect(DECK).toHaveLength(78);
    expect(new Set(DECK.map((c) => c.id)).size).toBe(78);
    expect(new Set(DECK.map((c) => c.prompt)).size).toBe(78);
    expect(DECK.filter((c) => c.arcana === 'major')).toHaveLength(22);
    for (const suit of ['wands', 'cups', 'swords', 'pentacles']) expect(DECK.filter((c) => c.suit === suit)).toHaveLength(14);
    for (const c of DECK) expect(c.prompt).toMatch(/\?$/); // a question, never a statement about the future
  });
});

describe('tarot.draw', () => {
  it('gives the same cards for the same draw ID, and a different order for a new draw', async () => {
    const first = await call({ spread: 'three' });
    const drawId = (first.content as any).drawId as string;
    expect(drawId).toMatch(/^tarot-v1-[0-9a-f]{32}$/);
    const again = await call({ spread: 'three', drawId });
    expect(ids(again)).toEqual(ids(first));
    expect(first.artifacts[0]!.id).toBe(drawId);

    const other = await call({ spread: 'three' });
    expect((other.content as any).drawId).not.toBe(drawId);
    const a = shuffled(drawId).map((c) => c.id);
    const b = shuffled((other.content as any).drawId).map((c) => c.id);
    expect(a).not.toEqual(b);
    expect([...a].sort()).toEqual(DECK.map((c) => c.id).sort()); // a permutation: nothing lost, nothing doubled
  });

  it('pins the shuffle for a known draw ID so a refactor cannot silently change old draws', () => {
    expect(shuffled('tarot-v1-00000000000000000000000000000000').slice(0, 3).map((c) => c.id)).toEqual(['swords-09-nine', 'major-10-wheel-of-fortune', 'pentacles-05-five']);
  });

  it('draws one or three different cards, each with a position and a question', async () => {
    const one = await call({ spread: 'one', question: 'What should I notice this week?' });
    expect((one.content as any).cards).toHaveLength(1);
    expect((one.content as any).question).toBe('What should I notice this week?');
    const three = (await call({ spread: 'three' })).content as any;
    expect(three.cards.map((c: any) => c.position)).toEqual(['Behind you', 'Here with you', 'Worth asking about']);
    expect(new Set(three.cards.map((c: any) => c.cardId)).size).toBe(3);
    for (const c of three.cards) expect(c.prompt).toMatch(/\?$/);
  });

  it('labels the draw symbolic, local and from the input, and refuses a foreign draw ID', async () => {
    const r = await call({ dataOrigin: 'fictional' });
    expect((r.content as any).symbolic).toBe(true);
    expect(r.provenance).toMatchObject({ execution: 'local', dataOrigin: 'fictional', rights: { status: 'original' } });
    expect(r.provenance.note).toMatch(/predicts nothing/);
    expect(r.artifacts[0]!.kind).toBe('tarot');
    const bad = await run({ drawId: 'tarot-v2-abc' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.failure.state).toBe('invalid_arguments');
  });
});
