import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { execute, resolveTarget } from '../src/server/executor';
import { payloadFingerprint } from '../src/server/fingerprint';
import { fixtureProvider } from '../src/server/inference/fixture';
import { discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';

// The read-back after a write returns something other than what was written (a sync tool or another program
// changed the file in between). The write must not be reported as done.
const tamper = vi.hoisted(() => ({ on: false }));
vi.mock('../src/server/organs/notes/workspace', async (importActual) => {
  const actual = await importActual<typeof import('../src/server/organs/notes/workspace')>();
  return { ...actual, readNoteBytes: async (...a: Parameters<typeof actual.readNoteBytes>) => ({ ...(await actual.readNoteBytes(...a)), ...(tamper.on ? { raw: Buffer.from('changed behind our back') } : {}) }) };
});

const SCRATCH = mkdtempSync(join(tmpdir(), 'frank-notes-rb-'));
process.env.FRANKENSTEIN_WORKSPACE_ROOT = SCRATCH;
afterAll(() => {
  delete process.env.FRANKENSTEIN_WORKSPACE_ROOT;
  rmSync(SCRATCH, { recursive: true, force: true });
});

describe('notes.write read-back', () => {
  it('a mismatch is needs_review, not success, and the same text is not written again', async () => {
    const registry = discoverOrgans();
    const store = openStore(':memory:');
    store.upsertHabitat({ id: 'hab_test', name: 'Test (fictional)', dataOrigin: 'fictional', city: 'Chicago', zone: 'America/Chicago', description: 'test' });
    store.startTurn({ id: 'turn_1', habitatId: 'hab_test', sessionId: null, text: 'test', provider: fixtureProvider.info });
    const NOW = new Date('2026-12-03T12:00:00.000Z');
    const args = { path: 'a.md', content: 'hello' };
    const run = async () => {
      const organ = registry.get('notes.write')!;
      const parsed = organ.args.parse(args);
      const t = resolveTarget(organ, parsed);
      if (!t.ok) throw new Error(t.message);
      const a = store.createApproval({ habitatId: 'hab_test', actorId: 'ses_test', capability: 'notes.write', effect: 'write', target: t.target, payload: parsed, payloadFingerprint: payloadFingerprint('notes.write', t.target, parsed), ttlMs: 600_000 });
      store.approve('hab_test', 'ses_test', a.id);
      return execute({ registry, store, now: () => NOW }, { capability: 'notes.write', args }, { habitatId: 'hab_test', actor: { kind: 'person', id: 'ses_test' }, turnId: 'turn_1', deadline: new Date(NOW.getTime() + 60_000).toISOString(), budget: {} });
    };

    tamper.on = true;
    const first = await run();
    expect(first.ok).toBe(false);
    if (!first.ok) expect(first.failure).toMatchObject({ state: 'uncertain_effect', message: expect.stringContaining('differs from what was approved') });
    expect(store.effects('hab_test').list()[0]).toMatchObject({ status: 'needs_review' });

    tamper.on = false;
    const second = await run();
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.failure.message).toMatch(/already a note/); // create never overwrites
    expect(store.effects('hab_test').list()).toMatchObject([{ status: 'needs_review' }]);
  });
});
