import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { HostContext, Outcome } from '../src/shared/contracts';
import { execute, resolveTarget } from '../src/server/executor';
import { payloadFingerprint } from '../src/server/fingerprint';
import { fixtureProvider } from '../src/server/inference/fixture';
import { pathProblem } from '../src/server/organs/notes/workspace';
import { discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';

// Offline: a throwaway folder under the OS temp dir stands in for the workspace root; it is removed afterwards.
const NOW = new Date('2026-12-03T12:00:00.000Z');
const registry = discoverOrgans();
const SCRATCH = mkdtempSync(join(tmpdir(), 'frank-notes-'));
const OUTSIDE = join(SCRATCH, 'outside'); // what an escape would reach
let ROOT = '';
let store: ReturnType<typeof openStore>;
const turns = new Set<string>();
let n = 0;

const host = (turnId: string, habitatId = 'hab_test'): HostContext => ({ habitatId, actor: { kind: 'person', id: 'ses_test' }, turnId, deadline: new Date(NOW.getTime() + 60_000).toISOString(), budget: {} });
const habitatDir = (id = 'hab_test') => join(ROOT, id);

function approve(capability: string, args: unknown) {
  const organ = registry.get(capability)!;
  const parsed = organ.args.parse(args);
  const target = resolveTarget(organ, parsed);
  if (!target.ok) throw new Error(target.message);
  const a = store.createApproval({ habitatId: 'hab_test', actorId: 'ses_test', capability, effect: organ.effect, target: target.target, payload: parsed, payloadFingerprint: payloadFingerprint(capability, target.target, parsed), ttlMs: 600_000 });
  store.approve('hab_test', 'ses_test', a.id);
}

async function call(capability: string, args: unknown, o: { turn?: string; approved?: boolean; habitat?: string } = {}) {
  const turn = o.turn ?? 'turn_1';
  if (!turns.has(turn)) {
    store.startTurn({ id: turn, habitatId: 'hab_test', sessionId: null, text: 'test', provider: fixtureProvider.info });
    turns.add(turn);
  }
  if (o.approved !== false && registry.get(capability)!.effect === 'write') approve(capability, args);
  return execute({ registry, store, now: () => NOW }, { capability, args }, host(turn, o.habitat));
}
const write = (args: unknown, o?: Parameters<typeof call>[2]) => call('notes.write', args, o);
const read = (args: unknown, o?: Parameters<typeof call>[2]) => call('notes.read', args, o);
const good = (o: Outcome) => {
  if (!o.ok) throw new Error(`${o.failure.state}: ${o.failure.message}`);
  return o.result;
};
const bad = (o: Outcome) => {
  if (o.ok) throw new Error('expected a failure');
  return o.failure;
};
/** Snapshot of everything under SCRATCH, to prove an attempt changed nothing. */
const tree = (dir = SCRATCH): string[] => readdirSync(dir, { withFileTypes: true, recursive: true }).map((e) => join(e.parentPath, e.name)).sort();

beforeEach(() => {
  ROOT = join(SCRATCH, `root${++n}`);
  mkdirSync(ROOT, { recursive: true });
  rmSync(OUTSIDE, { recursive: true, force: true });
  mkdirSync(OUTSIDE);
  writeFileSync(join(OUTSIDE, 'secret.md'), 'outside secret');
  process.env.FRANKENSTEIN_WORKSPACE_ROOT = ROOT;
  store = openStore(':memory:');
  store.upsertHabitat({ id: 'hab_test', name: 'Test (fictional)', dataOrigin: 'fictional', city: 'Chicago', zone: 'America/Chicago', description: 'test' });
  turns.clear();
});
afterAll(() => {
  delete process.env.FRANKENSTEIN_WORKSPACE_ROOT;
  rmSync(SCRATCH, { recursive: true, force: true });
});

// Every one of these was tried against the real organs below; all are refused.
const ESCAPES = [
  '../secret.md',
  '../../secret.md',
  'a/../../secret.md',
  'a/../b.md',
  './a.md',
  '/etc/passwd.md',
  '/secret.md',
  '\\secret.md',
  'C:\\Windows\\secret.md',
  'C:/secret.md',
  'C:secret.md',
  '\\\\server\\share\\secret.md',
  '//server/share/secret.md',
  'a\\..\\secret.md',
  '..\\secret.md',
  '%2e%2e/secret.md',
  'a%2f..%2fsecret.md',
  'note.md\0.txt',
  'note.md:hidden',
  'note.txt',
  'note.md.txt',
  'note',
  'note.MD',
  '.md',
  '.hidden.md',
  'a/.hidden/b.md',
  'dir/',
  'a//b.md',
  'a /b.md',
  'a./b.md',
  'note .md',
  'con.md',
  'a/NUL.md',
  'PROGRA~1/x.md',
  'a/b/c/d/e/f/g.md',
  '',
  ' ',
  'x'.repeat(201) + '.md',
];

describe('path rules', () => {
  it.each(ESCAPES)('refuses %j', (p) => {
    expect(pathProblem(p)).toBeTypeOf('string');
  });
  it.each(['a.md', 'journal/2026-12.md', 'Ideas for (a) walk - v2.md', 'café/été.md', 'a_b/c-d/e.f.md'])('allows %j', (p) => {
    expect(pathProblem(p)).toBeUndefined();
  });
});

describe('escape attempts against the organs', () => {
  it('reads refuse every escape and touch nothing', async () => {
    const before = tree();
    for (const p of ESCAPES) expect(bad(await read({ path: p })).state, p).toBe('invalid_arguments');
    expect(tree()).toEqual(before);
  });

  it('writes refuse every escape, even with an approval, and create nothing', async () => {
    const before = tree();
    for (const p of ESCAPES) {
      // An approval cannot even be previewed for a path the schema refuses; the organ never runs.
      const f = bad(await write({ path: p, content: 'x' }, { approved: false }));
      expect(f.state, p).toBe('invalid_arguments');
    }
    expect(tree()).toEqual(before);
    expect(store.effects('hab_test').list()).toEqual([]);
  });

  it('refuses a habitat id that is not a plain name', async () => {
    for (const habitat of ['..', '../evil', 'a/b', 'a\\b', '']) {
      const f = bad(await read({}, { habitat }));
      expect(['invalid_arguments', 'unknown_capability', 'unavailable']).toContain(f.state);
    }
    expect(existsSync(join(SCRATCH, 'evil'))).toBe(false);
  });

  it('refuses to read or write through a folder junction/link that points outside', async () => {
    good(await write({ path: 'real/ok.md', content: 'fine' }));
    symlinkSync(OUTSIDE, join(habitatDir(), 'portal'), 'junction');
    expect(bad(await read({ path: 'portal/secret.md' })).message).toMatch(/link/);
    const before = readdirSync(OUTSIDE);
    expect(bad(await write({ path: 'portal/planted.md', content: 'x' }, { turn: 'turn_2' })).message).toMatch(/link/);
    expect(readdirSync(OUTSIDE)).toEqual(before);
    expect(readFileSync(join(OUTSIDE, 'secret.md'), 'utf8')).toBe('outside secret');
    // the listing does not follow it either
    expect((good(await read({})).content as any).entries.map((e: any) => e.path)).toEqual(['real/ok.md']);
  });

  it('refuses a file symlink that points outside (where the OS lets a test make one)', async () => {
    good(await write({ path: 'seed.md', content: 'x' }));
    try {
      symlinkSync(join(OUTSIDE, 'secret.md'), join(habitatDir(), 'link.md'), 'file');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EPERM') return; // Windows without the symlink privilege
      throw e;
    }
    expect(bad(await read({ path: 'link.md' })).message).toMatch(/link/);
    expect(bad(await write({ path: 'link.md', content: 'x', mode: 'replace' }, { turn: 'turn_2' })).message).toMatch(/link/);
    expect(readFileSync(join(OUTSIDE, 'secret.md'), 'utf8')).toBe('outside secret');
  });

  it('refuses a hard link to a file outside', async () => {
    good(await write({ path: 'seed.md', content: 'x' }));
    linkSync(join(OUTSIDE, 'secret.md'), join(habitatDir(), 'hard.md'));
    expect(bad(await read({ path: 'hard.md' })).message).toMatch(/hard link/);
    expect(bad(await write({ path: 'hard.md', content: 'x', mode: 'replace' }, { turn: 'turn_2' })).message).toMatch(/hard link/);
    expect(readFileSync(join(OUTSIDE, 'secret.md'), 'utf8')).toBe('outside secret');
  });

  it('refuses a root inside the repository and a relative root', async () => {
    process.env.FRANKENSTEIN_WORKSPACE_ROOT = join(process.cwd(), 'notes-inside-repo');
    expect(bad(await read({})).state).toBe('unavailable');
    process.env.FRANKENSTEIN_WORKSPACE_ROOT = 'relative/folder';
    expect(bad(await read({})).state).toBe('unavailable');
    expect(existsSync(join(process.cwd(), 'notes-inside-repo'))).toBe(false);
  });
});

describe('notes.write', () => {
  it('is a write, and refuses without an approval', async () => {
    expect(registry.get('notes.write')!.effect).toBe('write');
    const f = bad(await write({ path: 'a.md', content: 'hello' }, { approved: false }));
    expect(f.state).toBe('permission_missing');
    expect(existsSync(habitatDir())).toBe(false);
    expect(store.effects('hab_test').list()).toEqual([]);
  });

  it('an approval of one text does not cover another', async () => {
    approve('notes.write', { path: 'a.md', content: 'hello' });
    expect(bad(await write({ path: 'a.md', content: 'hello!' }, { approved: false })).state).toBe('permission_missing');
    expect(bad(await write({ path: 'b.md', content: 'hello' }, { approved: false })).state).toBe('permission_missing');
    expect(existsSync(habitatDir())).toBe(false);
  });

  it('writes, reads the file back, compares, and settles the ledger as confirmed', async () => {
    const r = good(await write({ path: 'journal/2026-12.md', content: '# December\n\nFirst line.\n' }));
    expect(r.content).toMatchObject({ status: 'written', path: 'journal/2026-12.md', mode: 'create', verified: true });
    expect(readFileSync(join(habitatDir(), 'journal', '2026-12.md'), 'utf8')).toBe('# December\n\nFirst line.\n');
    expect(r.provenance).toMatchObject({ dataOrigin: 'owner', execution: 'local', sensitivity: 'personal' });
    expect(r.artifacts[0]).toMatchObject({ kind: 'text', title: 'journal/2026-12.md' });
    expect(store.effects('hab_test').list()[0]).toMatchObject({ capability: 'notes.write', status: 'confirmed', destination: 'notes:journal/2026-12.md' });
    expect(readdirSync(join(habitatDir(), 'journal'))).toEqual(['2026-12.md']); // no temp file left
    const back = good(await read({ path: 'journal/2026-12.md' }));
    expect((back.content as any).body).toBe('# December\n\nFirst line.\n');
  });

  it('create will not overwrite; append and replace are separate approvals', async () => {
    good(await write({ path: 'a.md', content: 'one\n' }));
    const f = bad(await write({ path: 'a.md', content: 'two\n' }, { turn: 'turn_2' }));
    expect(f.message).toMatch(/already a note/);
    expect(readFileSync(join(habitatDir(), 'a.md'), 'utf8')).toBe('one\n');
    good(await write({ path: 'a.md', content: 'two\n', mode: 'append' }, { turn: 'turn_3' }));
    expect(readFileSync(join(habitatDir(), 'a.md'), 'utf8')).toBe('one\ntwo\n');
    good(await write({ path: 'a.md', content: 'three\n', mode: 'replace' }, { turn: 'turn_4' }));
    expect(readFileSync(join(habitatDir(), 'a.md'), 'utf8')).toBe('three\n');
    expect(bad(await write({ path: 'none.md', content: 'x', mode: 'append' }, { turn: 'turn_5' })).message).toMatch(/no note/);
  });

  it('a repeated approval of the same append does not append twice', async () => {
    good(await write({ path: 'a.md', content: 'one\n' }));
    const args = { path: 'a.md', content: 'more\n', mode: 'append' };
    good(await write(args, { turn: 'turn_2' }));
    const again = good(await write(args, { turn: 'turn_2' })); // approved again, same turn
    expect(again.content).toMatchObject({ status: 'already_written' });
    expect(again.artifacts).toEqual([]);
    expect(readFileSync(join(habitatDir(), 'a.md'), 'utf8')).toBe('one\nmore\n');
  });

  it('keeps each habitat in its own folder', async () => {
    good(await write({ path: 'a.md', content: 'mine' }));
    expect(bad(await read({ path: 'a.md' }, { habitat: 'hab_other' })).state).toBe('not_found');
    expect((good(await read({}, { habitat: 'hab_other' })).content as any).entries).toEqual([]);
  });

  it('refuses NUL and oversized text', async () => {
    expect(bad(await write({ path: 'a.md', content: 'a\0b' }, { approved: false })).state).toBe('invalid_arguments');
    expect(bad(await write({ path: 'a.md', content: 'x'.repeat(100_001) }, { approved: false })).state).toBe('invalid_arguments');
  });
});

describe('notes.read', () => {
  it('lists Markdown notes only and reads one with its provenance', async () => {
    good(await write({ path: 'b.md', content: 'bee' }));
    good(await write({ path: 'dir/a.md', content: 'ay' }, { turn: 'turn_2' }));
    writeFileSync(join(habitatDir(), 'skip.txt'), 'not markdown');
    const list = good(await read({}));
    expect((list.content as any).entries.map((e: any) => e.path)).toEqual(['b.md', 'dir/a.md']);
    const one = good(await read({ path: 'dir/a.md' }));
    expect(one.content).toMatchObject({ kind: 'file', path: 'dir/a.md', body: 'ay', bytes: 2 });
    expect(one.provenance).toMatchObject({ dataOrigin: 'owner', execution: 'local' });
    expect(bad(await read({ path: 'missing.md' })).state).toBe('not_found');
  });
});
