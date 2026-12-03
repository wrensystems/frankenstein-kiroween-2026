import { z } from 'zod';
import { OrganFailure, type Artifact, type Organ, type OrganContext, type OrganResult, type Provenance } from '../../../shared/contracts';
import { blockedMessage, runEffect, type EffectHandle } from '../../connectors/effects';
import { MAX_READ_BYTES, decodeNote, listNotes, noteFailure, pathProblem, readNote, readNoteBytes, resolveNote, workspaceRoot, writeNote } from './workspace';

/**
 * notes.read and notes.write: a scoped Markdown workspace on this machine. One folder per habitat
 * under one root outside the repository (see workspace.ts for the path rules). Reading needs no
 * approval. Writing is a write: it runs only with an approval of this exact path, mode and text,
 * goes through the effects ledger, then reads the file back and compares its bytes with what was meant
 * to be there. A mismatch is needs_review, never a quiet success. A note that is not plain UTF-8 is never
 * appended to or replaced (see decodeNote), and every approval is a new intent: the same append approved
 * in a later turn appends again, while a repeat inside one turn answers from the file and writes nothing.
 */

const NotePath = z
  .string()
  .superRefine((p, ctx) => {
    const problem = pathProblem(p);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  })
  .describe('Path inside the notes folder, e.g. journal/2026-12.md. Markdown only.');

const MAX_CHARS = 100_000;

const ReadArgs = z.object({ path: NotePath.optional().describe('Leave out to list the notes.') });
const ReadContent = z.object({
  kind: z.enum(['file', 'list']),
  path: z.string().optional(),
  body: z.string().optional(),
  bytes: z.number().int().nonnegative().optional(),
  entries: z.array(z.object({ path: z.string(), bytes: z.number(), modifiedAt: z.string() })).default([]),
});

const WriteArgs = z.object({
  path: NotePath,
  content: z.string().max(MAX_CHARS).refine((s) => !s.includes('\0'), 'Notes are text; a NUL character is not allowed.'),
  mode: z.enum(['create', 'append', 'replace']).default('create').describe('create fails if the note exists; append adds the text to the end exactly as given; replace overwrites.'),
});
type WriteArgs = z.infer<typeof WriteArgs>;
const WriteContent = z.object({
  /** needs_review: this write was done earlier, but the note no longer holds that text. Nothing was written again. */
  status: z.enum(['written', 'already_written', 'needs_review']),
  path: z.string(),
  mode: z.enum(['create', 'append', 'replace']),
  bytes: z.number().int().nonnegative(),
  /** True when the file's bytes were read back just now and matched what was approved. */
  verified: z.boolean(),
});
type WriteContent = z.infer<typeof WriteContent>;

const noteTarget = (a: { path: string }) => `notes:${a.path}`;

function provenance(ctx: OrganContext, note: string, asOf?: Date): Provenance {
  const at = ctx.now().toISOString();
  return {
    source: { name: 'Notes workspace' },
    retrievedAt: at,
    asOf: (asOf ?? ctx.now()).toISOString(),
    rights: { status: 'owner', credit: 'Written by the person' },
    sensitivity: 'personal',
    dataOrigin: 'owner',
    execution: 'local',
    note,
  };
}

/**
 * The `note` payload (src/shared/contracts.ts) has no field for the read-back state. Until it has, the state is the
 * first word of provenance.note, which the renderer reads: "Read:" (read as it is), "Verified:" (written, then read
 * back and matched byte for byte) or "Needs review:" (what is there is not what was approved).
 */
const noteArtifact = (path: string, body: string, p: Provenance): Artifact => ({
  id: `note-${path}`,
  kind: 'note',
  title: path,
  payload: { format: 'markdown', body, path, root: 'Notes workspace', sources: [] },
  provenance: p,
});

const connection = async () => {
  try {
    await workspaceRoot();
    return { state: 'ready' as const };
  } catch (e) {
    return { state: 'unavailable' as const, nextStep: e instanceof OrganFailure ? e.failure.nextStep ?? e.failure.message : 'Set FRANKENSTEIN_WORKSPACE_ROOT.' };
  }
};

const read: Organ<z.infer<typeof ReadArgs>, z.infer<typeof ReadContent>> = {
  name: 'notes.read',
  title: 'Read a note',
  description: 'Read one Markdown note from the notes workspace on this machine, or list the notes when no path is given.',
  effect: 'read',
  args: ReadArgs,
  result: ReadContent,
  allowedTargets: ['notes:'],
  requiredGrants: [],
  dataClasses: [],
  timeoutMs: 10_000,
  artifactKinds: ['note'],
  connection,

  async run({ path }, ctx) {
    if (path === undefined) {
      const entries = await listNotes(ctx.host.habitatId);
      return { content: { kind: 'list', entries }, artifacts: [], provenance: provenance(ctx, `${entries.length} Markdown note(s) in the notes workspace on this machine.`) };
    }
    const got = await readNote(ctx.host.habitatId, path);
    const prov = provenance(ctx, `Read: from ${path} in the notes workspace on this machine.`, got.mtime);
    return { content: { kind: 'file', path, body: got.body, bytes: got.bytes, entries: [] }, artifacts: [noteArtifact(path, got.body, prov)], provenance: prov };
  },
};

const write: Organ<WriteArgs, WriteContent> = {
  name: 'notes.write',
  title: 'Write a note',
  description: "Create, append to or replace one Markdown note in the notes workspace on this machine, then read it back to check. Needs the person's approval of the exact path, mode and text.",
  effect: 'write',
  args: WriteArgs,
  result: WriteContent,
  allowedTargets: ['notes:'],
  target: noteTarget,
  requiredGrants: ['workspace:write'],
  dataClasses: [],
  timeoutMs: 10_000,
  artifactKinds: ['note'],
  connection,

  async run(a, ctx) {
    const habitat = ctx.host.habitatId;
    const spec = { capability: 'notes.write', destination: noteTarget(a) };
    const done = (status: WriteContent['status'], bytes: number): WriteContent => ({ status, path: a.path, mode: a.mode, bytes, verified: true });
    const held = (status: Parameters<typeof blockedMessage>[0]): never => {
      throw new OrganFailure({ state: 'uncertain_effect', message: blockedMessage(status, 'effects ledger'), nextStep: 'Read the note to see what is there before writing again.' });
    };

    return runEffect<WriteContent>(ctx, spec, {
      // Everything that can be refused before anything is claimed: the path, and a create over an existing note.
      prepare: async () => {
        const r = await resolveNote(habitat, a.path, { create: true });
        if (a.mode === 'create' && r.size !== undefined) throw noteFailure(`There is already a note at ${a.path}. Use append or replace, with approval.`);
        if (a.mode === 'append' && r.size === undefined) throw noteFailure(`There is no note at ${a.path} to append to. Use create.`);
        if (r.size !== undefined) {
          // append and replace change a note that exists: refuse one that is not plain UTF-8, or too big to check, before anything is claimed.
          const existing = await readNote(habitat, a.path);
          if (a.mode === 'append' && existing.bytes + Buffer.byteLength(a.content) > MAX_READ_BYTES) throw noteFailure(`That would make ${a.path} larger than ${MAX_READ_BYTES} bytes; refused.`);
        }
      },
      // The same approved write again: answer from the file, never from the ledger alone.
      replay: async () => {
        const want = Buffer.from(a.content, 'utf8');
        const now = await readNoteBytes(habitat, a.path).catch(() => undefined);
        const same = !!now && (a.mode === 'append' ? now.raw.length >= want.length && now.raw.subarray(now.raw.length - want.length).equals(want) : now.raw.equals(want));
        if (!now || !same) {
          const prov = provenance(ctx, `Needs review: this write was approved and done earlier, but ${a.path} no longer ends with, or holds, that text. Nothing was written again. Open the note and look.`, now?.mtime);
          // Show what is there now, so the person can compare it with what was approved. Text that is not plain UTF-8 is not shown.
          let shown: Artifact[] = [];
          try {
            if (now) shown = [noteArtifact(a.path, decodeNote(now.raw, a.path), prov)];
          } catch {
            shown = [];
          }
          return { content: { ...done('needs_review', now?.raw.length ?? 0), verified: false }, artifacts: shown, provenance: prov };
        }
        return { content: done('already_written', now.raw.length), artifacts: [], provenance: provenance(ctx, 'This write was already done and the note still holds that text; nothing was written again.', now.mtime) };
      },
      blocked: (status) => held(status),
      proceed: async (fx: EffectHandle): Promise<OrganResult<WriteContent>> => {
        let expected = a.content;
        try {
          // Read what is there now, as strict UTF-8: a note that is not plain UTF-8 is refused here, before any byte moves.
          const existing = a.mode === 'create' ? undefined : await readNote(habitat, a.path).catch((e) => (e instanceof OrganFailure && e.failure.state === 'not_found' ? undefined : Promise.reject(e)));
          if (a.mode === 'append') expected = (existing?.body ?? '') + a.content;
          await writeNote(habitat, a.path, expected, a.mode === 'create');
        } catch (e) {
          // A refusal before any byte moved is safe to retry with a new approval; anything else may have written.
          if (e instanceof OrganFailure && e.failure.state !== 'unavailable') {
            fx.released(e.failure.message);
            throw e;
          }
          fx.unknown(`write stopped: ${(e as Error).message}`);
          throw new OrganFailure({ state: 'uncertain_effect', message: `Writing ${a.path} stopped (${(e as Error).message}); the note may or may not have changed.`, nextStep: 'Read the note to see what is there before writing again.' });
        }
        // Independent read: resolve the path again and compare the file's bytes with what should be there.
        const back = await readNoteBytes(habitat, a.path).catch(() => undefined);
        if (!back || !back.raw.equals(Buffer.from(expected, 'utf8'))) {
          fx.needsReview(back ? 'the note read back differs from what was written' : 'the note could not be read back', a.path);
          throw new OrganFailure({ state: 'uncertain_effect', message: `Wrote ${a.path}, but ${back ? 'what is there now differs from what was approved' : 'it could not be read back to check'}.`, nextStep: 'Open the note and compare it before writing again.' });
        }
        fx.confirmed(a.path, { bytes: back.raw.length, readBack: 'matched' });
        const prov = provenance(ctx, `Verified: written to ${a.path} in the notes workspace on this machine, then read back and matched byte for byte.`, back.mtime);
        return { content: done('written', back.raw.length), artifacts: [noteArtifact(a.path, decodeNote(back.raw, a.path), prov)], provenance: prov };
      },
    });
  },
};

export default [read, write] as Organ<any, any>[];
