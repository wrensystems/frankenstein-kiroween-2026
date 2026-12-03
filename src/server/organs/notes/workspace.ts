import { randomUUID } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OrganFailure } from '../../../shared/contracts';

/**
 * The scoped Markdown workspace behind notes.read and notes.write: one root folder outside the
 * repository, one subfolder per habitat, Markdown files only.
 *
 * A path from a person or a model is only ever a list of plain names under the habitat folder.
 * Refused: empty, absolute, drive or stream marks (":"), backslashes, ".." and ".", empty names,
 * names with a leading or trailing dot or space, Windows device names, "~", anything but letters,
 * digits, space, "_", "(", ")", "-", "." in a name, a last name that does not end in ".md", more
 * than six levels. Even a well-formed path is refused when a folder or file along it is a symbolic
 * link or junction, or the file has more than one hard link, so nothing reaches outside the folder.
 *
 * shortcut: a link planted between the check and the open is not defended against (no openat on
 * this platform); the folder is the person's own. Upgrade with a hosted mode.
 */

export const MAX_READ_BYTES = 1_000_000;
const MAX_DEPTH = 6;
const MAX_LIST = 200;

const NAME = /^[\p{L}\p{N}_()-]+(?:[ .][\p{L}\p{N}_()-]+)*$/u;
const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i; // Microsoft also reserves the superscript digits
const HABITAT = /^[A-Za-z0-9_-]{1,100}$/;

/** Why `p` is not an allowed note path, or undefined when it is. */
export function pathProblem(p: string): string | undefined {
  if (p.length === 0 || p.length > 200) return 'A note path is 1 to 200 characters.';
  if (isAbsolute(p) || p.startsWith('/') || p.startsWith('\\')) return 'A note path is relative to the notes folder, never absolute.';
  const parts = p.split('/');
  if (parts.length > MAX_DEPTH) return `A note path has at most ${MAX_DEPTH} levels.`;
  for (const part of parts) {
    if (part === '..' || part === '.') return 'A note path cannot contain "." or "..".';
    if (part.length === 0 || part.length > 100 || !NAME.test(part) || DEVICE.test(part)) return `"${part.slice(0, 40)}" is not an allowed name. Use letters, digits, spaces, "_", "-", "(" ")" and "."; "/" between folders.`;
  }
  if (!p.endsWith('.md')) return 'Only Markdown files are allowed: the path must end in .md.';
  return undefined;
}

export const noteFailure = (message: string, state: 'invalid_arguments' | 'not_found' = 'invalid_arguments') => new OrganFailure({ state, message });

/** True when `child` is `parent` or lies beneath it. A name that merely starts with ".." (e.g. "..notes") is a normal name. */
const within = (parent: string, child: string) => {
  const r = relative(parent, child);
  return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r));
};

/** realpath of `p`, or of its nearest existing parent with the missing names put back. */
async function realOrParent(p: string): Promise<string> {
  const missingNames: string[] = [];
  let cur = p;
  for (;;) {
    try {
      return join(await realpath(cur), ...missingNames.reverse());
    } catch (e) {
      const parent = resolve(cur, '..');
      if (!missing(e) || parent === cur) throw e;
      missingNames.push(cur.slice(parent.length).replace(/^[\\/]+/, ''));
      cur = parent;
    }
  }
}

/** The folder holding this code's package.json: the repository (or the built app) the server runs from. */
function repoRoot(): string | undefined {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    const parent = resolve(dir, '..');
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * The notes root: FRANKENSTEIN_WORKSPACE_ROOT, else %LOCALAPPDATA%\frankenstein\workspace (or the XDG data dir).
 * Returned with links resolved. Refused when it lies inside the repository (found from where this module lives,
 * not from the folder the server was started in), after resolving links on both sides.
 */
export async function workspaceRoot(): Promise<string> {
  const env = process.env.FRANKENSTEIN_WORKSPACE_ROOT?.trim();
  const next = 'Set FRANKENSTEIN_WORKSPACE_ROOT to a folder outside the repository, or unset it.';
  if (env && !isAbsolute(env)) throw new OrganFailure({ state: 'unavailable', message: 'FRANKENSTEIN_WORKSPACE_ROOT must be an absolute path.', nextStep: next });
  const base = env || join(process.env.LOCALAPPDATA || process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'frankenstein', 'workspace');
  const root = await realOrParent(resolve(base));
  const repo = repoRoot();
  if (repo && within(await realOrParent(repo), root)) throw new OrganFailure({ state: 'unavailable', message: 'The notes folder must be outside the repository.', nextStep: next });
  return root;
}

const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT' || (e as NodeJS.ErrnoException)?.code === 'ENOTDIR';

export interface Resolved {
  /** Absolute file path inside the habitat folder (the file may not exist yet). */
  file: string;
  /** Real habitat folder. */
  base: string;
  /** Existing file info, or undefined when the file does not exist. */
  size?: number;
  mtime?: Date;
}

/** Habitat folder, created when `create` is set. Refuses a habitat id that is not a plain name. */
async function habitatBase(habitatId: string, create: boolean): Promise<string> {
  if (!HABITAT.test(habitatId)) throw noteFailure('This habitat has no safe folder name.');
  const dir = join(await workspaceRoot(), habitatId);
  if (create) await mkdir(dir, { recursive: true });
  try {
    const base = await realpath(dir);
    if ((await lstat(dir)).isSymbolicLink()) throw noteFailure('The habitat notes folder is a link; refused.');
    return base;
  } catch (e) {
    if (e instanceof OrganFailure) throw e;
    if (missing(e)) throw noteFailure('There are no notes yet.', 'not_found');
    throw e;
  }
}

/** Walks the path one name at a time, refusing any link, and returns where the file is (or would be). */
export async function resolveNote(habitatId: string, notePath: string, opts: { create?: boolean } = {}): Promise<Resolved> {
  const problem = pathProblem(notePath);
  if (problem) throw noteFailure(problem);
  const base = await habitatBase(habitatId, !!opts.create);
  const parts = notePath.split('/');
  let cur = base;
  let exists = true;
  for (const [i, part] of parts.entries()) {
    cur = join(cur, part);
    if (!exists) continue;
    let st;
    try {
      st = await lstat(cur);
    } catch (e) {
      if (missing(e)) {
        exists = false;
        continue;
      }
      throw e;
    }
    if (st.isSymbolicLink()) throw noteFailure('A link in that path was refused: notes cannot follow links.');
    const last = i === parts.length - 1;
    if (last ? !st.isFile() : !st.isDirectory()) throw noteFailure(last ? 'That path is not a plain file.' : 'A name in that path is a file, not a folder.');
    if (last && st.nlink > 1) throw noteFailure('That file has more than one hard link; refused.');
    if (last) return { file: cur, base, size: st.size, mtime: st.mtime };
  }
  if (!within(base, cur)) throw noteFailure('That path leaves the notes folder.');
  return { file: cur, base };
}

/** The file exactly as stored. Compare and verify on these bytes, never on decoded text. */
export async function readNoteBytes(habitatId: string, notePath: string): Promise<{ raw: Buffer; mtime: Date }> {
  const r = await resolveNote(habitatId, notePath);
  if (r.size === undefined || !r.mtime) throw noteFailure(`There is no note at ${notePath}.`, 'not_found');
  if (r.size > MAX_READ_BYTES) throw noteFailure(`That note is larger than ${MAX_READ_BYTES} bytes; refused.`);
  // O_NOFOLLOW where the platform has it; elsewhere the checks above stand.
  const fh = await open(r.file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    return { raw: await fh.readFile(), mtime: r.mtime };
  } finally {
    await fh.close();
  }
}

/**
 * Text of a note that is plain UTF-8, byte for byte: no NUL (so no UTF-16) and no byte that is not valid UTF-8
 * (so no Windows-1252). A byte-order mark is kept as a character. Anything else is refused, not repaired, because
 * decoding it would replace bytes and a rewrite would then destroy the original.
 */
export function decodeNote(raw: Buffer, notePath: string): string {
  if (raw.includes(0)) throw noteFailure(`${notePath} contains NUL bytes (for example UTF-16 text), so it is not a plain UTF-8 note and was left alone.`);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
  } catch {
    throw noteFailure(`${notePath} is not valid UTF-8 (for example Windows-1252 text), so it was left alone.`);
  }
  if (!Buffer.from(text, 'utf8').equals(raw)) throw noteFailure(`${notePath} does not survive a UTF-8 round trip, so it was left alone.`);
  return text;
}

export async function readNote(habitatId: string, notePath: string): Promise<{ body: string; bytes: number; mtime: Date }> {
  const { raw, mtime } = await readNoteBytes(habitatId, notePath);
  return { body: decodeNote(raw, notePath), bytes: raw.length, mtime };
}

/** Writes `text` as the whole file. `create` refuses an existing file; otherwise the file is replaced in one rename. */
export async function writeNote(habitatId: string, notePath: string, text: string, create: boolean): Promise<void> {
  const r = await resolveNote(habitatId, notePath, { create: true });
  if (create && r.size !== undefined) throw noteFailure(`There is already a note at ${notePath}.`);
  const dir = resolve(r.file, '..');
  await mkdir(dir, { recursive: true });
  if (!within(r.base, await realpath(dir))) throw noteFailure('That path leaves the notes folder.');
  if (create) {
    await writeExclusive(r.file, text);
    return;
  }
  const tmp = join(dir, `.${randomUUID()}.tmp`);
  try {
    await writeExclusive(tmp, text);
    await rename(tmp, r.file);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined); // a held file (sync client, antivirus) must not leave a stray temp
    throw e;
  }
}

async function writeExclusive(file: string, text: string) {
  const fh = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    await fh.writeFile(text, 'utf8');
  } finally {
    await fh.close();
  }
}

export interface NoteEntry {
  path: string;
  bytes: number;
  modifiedAt: string;
}

/** Markdown files under the habitat folder, links and other file types skipped. */
export async function listNotes(habitatId: string): Promise<NoteEntry[]> {
  let base: string;
  try {
    base = await habitatBase(habitatId, false);
  } catch (e) {
    if (e instanceof OrganFailure && e.failure.state === 'not_found') return [];
    throw e;
  }
  const out: NoteEntry[] = [];
  const walk = async (dir: string, depth: number) => {
    for (const e of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= MAX_LIST) return;
      const full = join(dir, e.name);
      if (e.isDirectory() && depth < MAX_DEPTH) await walk(full, depth + 1);
      else if (e.isFile() && e.name.endsWith('.md')) {
        const rel = relative(base, full).split(sep).join('/');
        if (pathProblem(rel)) continue;
        const st = await lstat(full);
        out.push({ path: rel, bytes: st.size, modifiedAt: st.mtime.toISOString() });
      }
    }
  };
  await walk(base, 1);
  return out;
}
