import { describe, expect, it } from 'vitest';
import type { EncounterHistory, Provenance, StoredArtifact, TurnEvent } from '../src/shared/contracts';
import { hostsOf } from '../src/client/components/format';
import { initialState, posture, reduce, searchKey, toBlocks, type Action, type EncounterState } from '../src/client/encounter/state';

const prov: Provenance = {
  source: { name: 'Test Museum' },
  retrievedAt: '2026-12-03T05:00:00.000Z',
  rights: { status: 'public_domain', credit: 'Test credit' },
  sensitivity: 'public',
  dataOrigin: 'public',
  execution: 'live',
};

function image(id: string, createdAt = '2026-12-03T05:00:02.000Z'): StoredArtifact {
  return {
    artifact: {
      id,
      kind: 'image',
      title: `Image ${id}`,
      provenance: prov,
      payload: { image: { url: 'https://example.org/a.jpg', alt: 'alt' }, embed: 'direct' },
    },
    habitatId: 'h',
    turnId: 't',
    createdAt,
  };
}

const play = (events: TurnEvent[], from: EncounterState = initialState): EncounterState =>
  events.reduce((s, event) => reduce(s, { type: 'event', event } as Action), from);

const turn = { text: 'lantern', evidenceIds: [] };

describe('encounter state', () => {
  it('follows a turn: thinking, waiting on the lookup, then speaking', () => {
    let s = reduce(initialState, { type: 'sent', turn, echo: true, attachments: [] });
    expect(s.phase).toBe('thinking');
    expect(s.busy).toBe(true);
    s = play(
      [
        { type: 'tool.proposed', callId: 'c1', capability: 'museum.find', args: { query: 'lantern' } },
        { type: 'tool.started', callId: 'c1' },
      ],
      s,
    );
    expect(s.phase).toBe('waiting');
    s = play(
      [
        { type: 'tool.completed', callId: 'c1', provenance: prov },
        { type: 'artifact', callId: 'c1', stored: image('a') },
        { type: 'artifact', callId: 'c1', stored: image('b') },
        { type: 'text', text: '2 results' },
        { type: 'turn.completed', turnId: 't', at: '2026-12-03T05:00:03.000Z' },
      ],
      s,
    );
    expect(s.phase).toBe('speaking');
    expect(s.busy).toBe(false);
    expect(s.observed['museum.find']).toBe('live');
    expect(reduce(s, { type: 'settle' }).phase).toBe('idle');

    const kinds = s.entries.map((e) => e.kind);
    expect(kinds).toEqual(['person', 'step', 'artifact', 'artifact', 'creature']);
    const step = s.entries.find((e) => e.kind === 'step');
    expect(step?.kind === 'step' && step.status).toBe('done');
  });

  it('lays artifacts from one call out as one spread, with the call that made them', () => {
    const s = play([
      { type: 'tool.proposed', callId: 'c1', capability: 'museum.find', args: { query: 'door' } },
      { type: 'artifact', callId: 'c1', stored: image('a') },
      { type: 'artifact', callId: 'c1', stored: image('b') },
      { type: 'text', text: 'done' },
    ]);
    const blocks = toBlocks(s.entries);
    expect(blocks.map((b) => b.kind)).toEqual(['spread', 'entry']);
    const spread = blocks[0];
    expect(spread?.kind === 'spread' && spread.items).toHaveLength(2);
    expect(spread?.kind === 'spread' && spread.items[0]?.capability).toBe('museum.find');
    expect(searchKey(spread?.kind === 'spread' ? spread.items[0]?.args : undefined)).toBe('query');
  });

  it('keeps what arrived, offers a retry and idles when a lookup fails', () => {
    let s = reduce(initialState, { type: 'sent', turn, echo: true, attachments: [] });
    s = play(
      [
        { type: 'tool.proposed', callId: 'c1', capability: 'museum.find', args: {} },
        { type: 'tool.started', callId: 'c1' },
        { type: 'tool.failed', callId: 'c1', failure: { state: 'timeout', message: 'Slow.', nextStep: 'Try again.' } },
        { type: 'turn.completed', turnId: 't', at: '2026-12-03T05:00:03.000Z' },
      ],
      s,
    );
    const step = s.entries.find((e) => e.kind === 'step');
    expect(step?.kind === 'step' && step.status).toBe('failed');
    expect(step?.kind === 'step' && step.retry).toEqual(turn);
    expect(s.phase).toBe('idle');
    expect(s.announcement).toBe('Slow.');
  });

  it('shows what the person attached before their words, and none on a retry', () => {
    const photo = image('p');
    const s = reduce(initialState, { type: 'sent', turn, echo: true, attachments: [photo] });
    expect(s.entries.map((e) => e.kind === 'artifact' && e.origin)).toEqual(['person', false]);
    const again = reduce(initialState, { type: 'sent', turn, echo: false, attachments: [] });
    expect(again.entries).toHaveLength(0);
  });

  it('replays history in time order without any call', () => {
    const history: EncounterHistory = {
      habitatId: 'h',
      turns: [
        {
          id: 't1',
          habitatId: 'h',
          status: 'completed',
          provider: { id: 'fixture', label: 'Fixture', kind: 'fixture', modalities: ['text'], toolCalling: false, egress: false },
          createdAt: '2026-12-03T05:00:00.000Z',
          completedAt: '2026-12-03T05:00:04.000Z',
          messages: [
            { role: 'person', text: 'lantern', at: '2026-12-03T05:00:00.000Z' },
            { role: 'creature', text: 'Found 1.', at: '2026-12-03T05:00:03.000Z' },
          ],
          toolCalls: [
            {
              id: 'c1',
              capability: 'museum.find',
              args: { query: 'lantern' },
              status: 'completed',
              provenance: { ...prov, execution: 'cache' },
              failure: null,
              startedAt: '2026-12-03T05:00:01.000Z',
              completedAt: '2026-12-03T05:00:02.000Z',
            },
          ],
          artifacts: [image('a', '2026-12-03T05:00:02.000Z')],
        },
      ],
    };
    const s = reduce(initialState, { type: 'history', history });
    expect(s.loaded).toBe(true);
    expect(s.entries.map((e) => e.kind)).toEqual(['person', 'step', 'artifact', 'creature']);
    expect(s.observed['museum.find']).toBe('cache');
    const art = s.entries[2];
    expect(art?.kind === 'artifact' && art.callId).toBe('c1');
  });

  it('matches replayed results to the call that made them when calls overlap', () => {
    // c2 starts before c1 finishes. Matching by start time would give c1's picture to c2.
    const call = (id: string, capability: string, startedAt: string, completedAt: string) => ({
      id,
      capability,
      args: { query: id },
      status: 'completed' as const,
      provenance: prov,
      failure: null,
      startedAt,
      completedAt,
    });
    const history: EncounterHistory = {
      habitatId: 'h',
      turns: [
        {
          id: 't1',
          habitatId: 'h',
          status: 'completed',
          provider: { id: 'f', label: 'F', kind: 'fixture', modalities: ['text'], toolCalling: false, egress: false },
          createdAt: '2026-12-03T05:00:00.000Z',
          completedAt: '2026-12-03T05:00:09.000Z',
          messages: [],
          toolCalls: [
            call('c1', 'museum.find', '2026-12-03T05:00:01.000Z', '2026-12-03T05:00:04.000Z'),
            call('c2', 'sky.position', '2026-12-03T05:00:02.000Z', '2026-12-03T05:00:08.000Z'),
          ],
          artifacts: [image('a', '2026-12-03T05:00:04.000Z'), image('b', '2026-12-03T05:00:08.000Z')],
        },
      ],
    };
    const s = reduce(initialState, { type: 'history', history });
    const byTitle = Object.fromEntries(
      s.entries.flatMap((e) => (e.kind === 'artifact' ? [[e.stored.artifact.id, [e.callId, e.capability]]] : [])),
    );
    expect(byTitle).toEqual({ a: ['c1', 'museum.find'], b: ['c2', 'sky.position'] });
    expect(toBlocks(s.entries).filter((b) => b.kind === 'spread')).toHaveLength(2);
  });

  it('names every host of a service that lists several', () => {
    expect(hostsOf('https://collectionapi.metmuseum.org, https://api.artic.edu')).toBe('collectionapi.metmuseum.org, api.artic.edu');
    expect(hostsOf('https://api.artic.edu')).toBe('api.artic.edu');
    expect(hostsOf(undefined)).toBeUndefined();
  });

  it('puts a reopened exhibit on the table as from the shelf', () => {
    const s = reduce(initialState, { type: 'reopen', stored: image('x') });
    const e = s.entries[0];
    expect(e?.kind === 'artifact' && e.origin).toBe('shelf');
  });

  it('listens only while someone is typing and nothing else is happening', () => {
    expect(posture(initialState, true)).toBe('listening');
    expect(posture(initialState, false)).toBe('idle');
    expect(posture({ ...initialState, phase: 'waiting' }, true)).toBe('waiting');
  });
});
