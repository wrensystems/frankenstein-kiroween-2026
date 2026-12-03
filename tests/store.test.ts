import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrations } from '../src/server/migrations';
import { ftsQuery, migrate, openStore } from '../src/server/store';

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
    expect(a.claim({ ...claim, payloadFingerprint: 'sha256:bbbb2222' })).toMatchObject({ claimed: false, conflict: { mismatched: ['payloadFingerprint'] } });
    expect(a.claim({ ...claim, capability: 'task.update', destination: 'todoist:project/2' })).toMatchObject({ claimed: false, conflict: { mismatched: ['capability', 'destination'] } });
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

  it('retries an unknown effect only with proof, and marks interrupted dispatches unknown on startup', () => {
    const store = openStore(':memory:');
    store.upsertHabitat({ id: 'hab_a', name: 'A (fictional)', dataOrigin: 'fictional', city: 'Chicago', zone: 'America/Chicago', description: 'a' });
    const a = store.effects('hab_a');
    const claim = { effectKey: 'task.create:retry0001', capability: 'task.create', destination: 'todoist:project/1', payloadFingerprint: 'sha256:cccc3333' };
    a.claim(claim);
    a.update(claim.effectKey, { status: 'dispatched' });
    expect(store.markInterruptedDispatches()).toBe(1);
    expect(a.get(claim.effectKey)?.status).toBe('unknown');
    expect(() => a.update(claim.effectKey, { status: 'claimed' })).toThrow(/not allowed/);
    const retried = a.retryAfterProof(claim.effectKey, { kind: 'readback_absent', observedAt: '2026-12-03T01:00:00.000Z', detail: { read: 'GET /tasks?filter=key' } });
    expect(retried.status).toBe('claimed');
    expect(retried.detail).toMatchObject({ retriedFrom: 'unknown', nonApplication: { kind: 'readback_absent' } });
    expect(() => a.retryAfterProof(claim.effectKey, { kind: 'readback_absent', observedAt: '2026-12-03T01:00:00.000Z', detail: {} })).toThrow(/needs status unknown/);
  });

  it('public cache refuses private, sensitive or non-displayable results', () => {
    const store = openStore(':memory:');
    const c = store.publicCache('x.find');
    const pub = { source: { name: 'Museum' }, retrievedAt: '2026-12-03T00:00:00.000Z', rights: { status: 'public_domain' as const, credit: 'CC0' }, sensitivity: 'public' as const, dataOrigin: 'public' as const, execution: 'live' as const };
    c.put('k', { a: 1 }, 'owl', pub);
    expect(c.get('k')?.value).toEqual({ a: 1 });
    expect(() => c.put('k2', {}, 'x', { ...pub, dataOrigin: 'owner' })).toThrow(/refuses/);
    expect(() => c.put('k3', {}, 'x', { ...pub, sensitivity: 'personal' })).toThrow(/refuses/);
    expect(() => c.put('k4', {}, 'x', { ...pub, rights: { status: 'unknown', credit: '?' } })).toThrow(/refuses/);
  });

  it('enforces habitat-composite references on child rows', () => {
    const store = openStore(':memory:');
    for (const id of ['hab_a', 'hab_b']) store.upsertHabitat({ id, name: id, dataOrigin: 'fictional', city: 'Chicago', zone: 'America/Chicago', description: id });
    store.startTurn({ id: 'turn_a', habitatId: 'hab_a', sessionId: null, text: 'hi', provider: { id: 'fixture', label: 'Fixture', kind: 'fixture', modalities: ['text'], toolCalling: false, egress: false } });
    expect(() => store.addCreatureText('turn_a', 'hab_b', 'cross-habitat')).toThrow(/FOREIGN KEY/);
    expect(() => store.startToolCall({ id: 'call_x', turnId: 'turn_a', habitatId: 'hab_b', capability: 'museum.find', args: {} })).toThrow(/FOREIGN KEY/);
    expect(store.getTurnRecord('hab_b', 'turn_a')).toBeUndefined();
  });

  it('migrates a version-3 database to composite keys without losing rows', () => {
    const db = new Database(':memory:');
    for (const m of migrations.filter((m) => m.version <= 3)) db.exec(m.sql);
    db.pragma('user_version = 3');
    db.exec(`INSERT INTO habitats VALUES ('hab_a','A','fictional','Chicago','America/Chicago','a','2026-12-01T00:00:00.000Z');
      INSERT INTO turns VALUES ('turn_1','hab_a',NULL,'owl','{}','completed','2026-12-01T00:00:00.000Z',NULL);
      INSERT INTO turn_messages (turn_id, habitat_id, role, text, created_at) VALUES ('turn_1','hab_a','person','owl','2026-12-01T00:00:00.000Z');
      INSERT INTO effects (id, habitat_id, effect_key, capability, destination, payload_fingerprint, status, turn_id, claimed_at, updated_at)
        VALUES ('eff_1','hab_a','task.create:k0000001','task.create','todoist:p/1','sha256:dddd4444','claimed','turn_1','2026-12-01T00:00:00.000Z','2026-12-01T00:00:00.000Z');`);
    migrate(db);
    expect(db.pragma('user_version', { simple: true })).toBe(migrations.at(-1)!.version);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.prepare(`SELECT count(*) c FROM turn_messages WHERE habitat_id='hab_a' AND turn_id='turn_1'`).get()).toEqual({ c: 1 });
    expect(db.prepare(`SELECT rowid FROM turn_messages_fts WHERE turn_messages_fts MATCH 'owl'`).all()).toHaveLength(1);
    expect(db.prepare(`SELECT status FROM effects WHERE id='eff_1'`).get()).toEqual({ status: 'claimed' });
  });

  it('quotes free text into a safe FTS5 query', () => {
    expect(ftsQuery('blue "door" OR*')).toBe('"blue" OR "door" OR "or"');
    expect(ftsQuery('  ...  ')).toBeUndefined();
  });
});
