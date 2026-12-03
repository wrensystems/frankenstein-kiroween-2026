import { describe, expect, it } from 'vitest';
import { migrations } from '../src/server/migrations';
import { ftsQuery, openStore } from '../src/server/store';

describe('store', () => {
  it('migrates to the latest version with foreign keys, WAL-ready pragmas and FTS5', () => {
    const store = openStore(':memory:');
    expect(store.db.pragma('user_version', { simple: true })).toBe(migrations.at(-1)!.version);
    expect(store.db.pragma('foreign_keys', { simple: true })).toBe(1);
    const fts = store.db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%_fts'`).all();
    expect(fts.length).toBeGreaterThanOrEqual(2);
  });

  it('stores any artifact kind generically, scoped to an existing habitat', () => {
    const store = openStore(':memory:');
    store.upsertHabitat({ id: 'hab_a', name: 'A (fictional)', dataOrigin: 'fictional', city: 'Chicago', zone: 'America/Chicago', description: 'a' });
    const stored = store.insertArtifact(
      {
        id: 'placeholder',
        kind: 'sound',
        title: 'Motif',
        payload: { motif: { notes: [{ midi: 60, startBeats: 0, beats: 1, velocity: 0.8 }], tempoBpm: 90, timbre: 'sine' }, editable: ['tempoBpm'] },
        provenance: { source: { name: 'Frankenstein' }, retrievedAt: '2026-12-03T00:00:00.000Z', rights: { status: 'original', credit: 'Original motif' }, sensitivity: 'public', dataOrigin: 'fictional', execution: 'local' },
      },
      { habitatId: 'hab_a' },
    );
    expect(stored.artifact.id).toMatch(/^art_/);
    expect(store.getArtifact('hab_a', stored.artifact.id)?.artifact.kind).toBe('sound');
    expect(store.getArtifact('hab_b', stored.artifact.id)).toBeUndefined();
    expect(() => store.insertArtifact(stored.artifact, { habitatId: 'hab_missing' })).toThrow(/FOREIGN KEY/);
  });

  it('claims an effect once per habitat and moves it only along allowed transitions', () => {
    const store = openStore(':memory:');
    for (const id of ['hab_a', 'hab_b']) store.upsertHabitat({ id, name: `${id} (fictional)`, dataOrigin: 'fictional', city: 'Chicago', zone: 'America/Chicago', description: id });
    const claim = { effectKey: 'task.create:abc12345', capability: 'task.create', destination: 'todoist:project/1', payloadFingerprint: 'sha256:aaaa1111' };
    const a = store.effects('hab_a');
    const first = a.claim(claim);
    expect(first.claimed).toBe(true);
    expect(first.effect.status).toBe('claimed');
    const again = a.claim(claim);
    expect(again).toMatchObject({ claimed: false, effect: { id: first.effect.id } });
    expect(a.claim({ ...claim, payloadFingerprint: 'sha256:bbbb2222' })).toMatchObject({ claimed: false, conflict: 'payload_fingerprint_mismatch' });
    expect(store.effects('hab_b').claim(claim).claimed).toBe(true); // scoped per habitat

    expect(() => a.update(claim.effectKey, { status: 'confirmed' })).toThrow(/not allowed/);
    const sent = a.update(claim.effectKey, { status: 'dispatched' });
    expect(sent.dispatchedAt).not.toBeNull();
    const done = a.update(claim.effectKey, { status: 'confirmed', remoteId: 'task_9', remoteUrl: 'https://example.invalid/task_9', detail: { readBackAt: '2026-12-03T00:00:00.000Z' } });
    expect(done).toMatchObject({ status: 'confirmed', remoteId: 'task_9' });
    expect(done.confirmedAt).not.toBeNull();
    expect(() => a.update(claim.effectKey, { status: 'unknown' })).toThrow(/not allowed/);
    expect(a.list('confirmed')).toHaveLength(1);
  });

  it('quotes free text into a safe FTS5 query', () => {
    expect(ftsQuery('blue "door" OR*')).toBe('"blue" OR "door" OR "or"');
    expect(ftsQuery('  ...  ')).toBeUndefined();
  });
});
