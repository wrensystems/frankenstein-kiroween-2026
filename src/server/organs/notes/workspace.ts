import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, realpath, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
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
const DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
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

const within = (parent: string, child: string) => {
  const r = relative(parent, child);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
};

/** The notes root: FRANKENSTEIN_WORKSPACE_ROOT, else %LOCALAPPDATA%\frankenstein\workspace (or the XDG data dir). */
export function workspaceRoot(): string {
  const env = process.env.FRANKENSTEIN_WORKSPACE_ROOT?.trim();
  const base = env || join(process.env.LOCALAPPDATA || process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'frankenstein', 'workspace');
  const root = resolve(base);
  if (env && !isAbsolute(env)) throw new OrganFailure({ state: 'unavailable', message: 'FRANKENSTEIN_WORKSPACE_ROOT must be an absolute path.', nextStep: 'Set FRANKENSTEIN_WORKSPACE_ROOT to a folder outside the repository, or unset it.' });
  if (within(process.cwd(), root)) throw new OrganFailure({ state: 'unavailable', message: 'The notes folder must be outside the repository.', nextStep: 'Set FRANKENSTEIN_WORKSPACE_ROOT to a folder outside the repository, or unset it.' });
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
  const dir = join(workspaceRoot(), habitatId);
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

export async function readNote(habitatId: string, notePath: string): Promise<{ body: string; bytes: number; mtime: Date }> {
  const r = await resolveNote(habitatId, notePath);
  if (r.size === undefined || !r.mtime) throw noteFailure(`There is no note at ${notePath}.`, 'not_found');
  if (r.size > MAX_READ_BYTES) throw noteFailure(`That note is larger than ${MAX_READ_BYTES} bytes; refused.`);
  // O_NOFOLLOW where the platform has it; elsewhere the checks above stand.
  const fh = await open(r.file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const body = await fh.readFile('utf8');
    return { body, bytes: Buffer.byteLength(body), mtime: r.mtime };
  } finally {
    await fh.close();
  }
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
  await writeExclusive(tmp, text);
  await rename(tmp, r.file);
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
