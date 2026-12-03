import { z } from 'zod';
import { EffectStatus, OrganFailure, type Artifact, type Connection, type EffectRecord, type Failure, type OrganContext, type OrganResult, type ReconcileVerdict } from '../../shared/contracts';
import { payloadFingerprint } from '../fingerprint';
import { EffectHandle, blockedMessage, runEffect } from './effects';
import { readFailure, writeFailure, type WriteFailure } from './errors';
import { McpConnector, type CallResult, type OperationSpec } from './mcp';
import { connectorProvenance, type ConnectorEnv } from './provenance';

/**
 * Todoist adapter: create a task in one dedicated project over the hosted MCP
 * server, then read it back by ID. Documented at https://github.com/todoist/todoist-mcp
 * and the Todoist API v1 reference (see fixtures/connectors/README.md).
 *
 * Todoist documents no idempotency key. The write-once guarantee therefore lives
 * here: an effect key plus a ledger (see effects.ts), and an ambiguous create is
 * never retried.
 */

export const TODOIST_ENDPOINT = 'https://ai.todoist.net/mcp';
/** Exact destination an approval binds to: the one dedicated project. */
export const TASK_TARGET_PREFIX = 'todoist:project/';
export const taskTarget = (projectId: string) => `${TASK_TARGET_PREFIX}${projectId}`;
const RECONNECT = 'Reconnect Todoist and approve access again.';
const READ_MS = 15_000;
const WRITE_MS = 30_000;

export const TODOIST_OPERATIONS: OperationSpec[] = [
  {
    capability: 'task.create',
    tool: 'add-tasks',
    missingNextStep: 'Reconnect Todoist with access to add tasks.',
    expected: {
      type: 'object',
      always: ['tasks'],
      properties: {
        tasks: { type: 'array', items: { type: 'object', always: ['content'], properties: { content: { type: 'string' }, description: { type: 'string' }, projectId: { type: 'string' } } } },
      },
    },
  },
  {
    capability: 'task.get',
    tool: 'fetch-object',
    missingNextStep: 'Reconnect Todoist with access to read tasks.',
    expected: { type: 'object', always: ['type', 'id'], properties: { type: { type: 'string', enum: ['task'] }, id: { type: 'string' } } },
  },
  {
    // Not an organ: the independent scoped read that reconciles an ambiguous task.create.
    capability: 'task.find',
    tool: 'find-tasks',
    missingNextStep: 'Reconnect Todoist with access to read tasks; until then an unknown task create waits for you to check the project.',
    expected: { type: 'object', always: ['projectId'], properties: { projectId: { type: 'string' }, limit: { type: 'integer' }, cursor: { type: 'string' } } },
  },
];

const FIND_PAGE = 50;
/**
 * A reconciled task must have been added between shortly before our dispatch (clock skew) and the
 * end of the write's own timeout. shortcut: assumes the two clocks agree within a minute; an identical
 * task made by hand inside that window would still be adopted. Upgrade with an effect marker the
 * person approves in the payload.
 */
const ADDED_SKEW_MS = 60_000;
const ADDED_LATE_MS = WRITE_MS + 60_000;
const FIND_MAX_PAGES = 10;

export const CreateArgs = z.object({
  content: z.string().trim().min(1).max(500),
  description: z.string().trim().max(2000).optional(),
});
export const GetArgs = z.object({ taskId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'a Todoist task ID') });

const TaskView = z.object({ id: z.string(), content: z.string(), description: z.string(), projectId: z.string(), checked: z.boolean() });
const ReadBack = z.enum(['matched', 'mismatch', 'not_found', 'failed', 'skipped']);
export const CreateContent = z.object({
  status: EffectStatus,
  externalId: z.string().optional(),
  readBack: ReadBack,
  message: z.string(),
  task: TaskView.optional(),
});
export const GetContent = z.object({ task: TaskView });
type CreateContent = z.infer<typeof CreateContent>;
type GetContent = z.infer<typeof GetContent>;
type TaskView = z.infer<typeof TaskView>;

const UpTask = z.looseObject({ id: z.string(), content: z.string(), description: z.string().default(''), projectId: z.string(), checked: z.boolean().default(false), addedAt: z.string().optional() });
const UpAdd = z.looseObject({
  tasks: z.array(UpTask),
  failures: z.array(z.looseObject({ item: z.string(), error: z.string(), code: z.string().optional(), retryAfterSeconds: z.number().optional() })).default([]),
  successCount: z.number().int(),
});
const UpFetch = z.looseObject({ type: z.string(), id: z.string(), object: UpTask });
const UpFind = z.looseObject({ tasks: z.array(UpTask), nextCursor: z.string().optional(), hasMore: z.boolean().default(false) });

/** The literal sentence add-tasks uses when Todoist did not say whether a task was created. */
const UNREPORTED = /did not report whether this task was created/i;

export class TodoistAdapter {
  constructor(
    readonly connector: McpConnector,
    private readonly env: ConnectorEnv,
    private readonly projectId: () => string | undefined,
  ) {}

  connection(): Connection {
    const c = this.connector.connection();
    if (c.state === 'ready' && !this.projectId()) {
      return { ...c, state: 'unlinked', nextStep: 'Set FRANKENSTEIN_TODOIST_PROJECT to the dedicated project and restart (see Live services in the README). Tasks are only created there.' };
    }
    return c;
  }

  /** The dedicated project tasks may be created in, if one is chosen. */
  project(): string | undefined {
    return this.projectId();
  }

  /** Create one task in the dedicated project once, then verify it by ID. */
  async create(a: z.infer<typeof CreateArgs>, ctx: OrganContext): Promise<OrganResult<CreateContent>> {
    const project = this.projectId();
    if (!project) throw new OrganFailure({ state: 'unlinked', message: 'No dedicated Todoist project is chosen.', nextStep: 'Set FRANKENSTEIN_TODOIST_PROJECT to the dedicated project and restart (see Live services in the README).' });
    const want = { content: a.content, description: a.description ?? '' };

    return runEffect<CreateContent>(ctx, { capability: 'task.create', destination: taskTarget(project) }, {
      prepare: async () => {
        // The write and the read that verifies it must both be available before anything is claimed.
        await this.connector.require('task.create', ctx.signal);
        await this.connector.require('task.get', ctx.signal);
      },
      blocked: (status) => this.createResult(undefined, want, project, 'needs_review', 'skipped', blockedMessage(status, 'dedicated Todoist project')),
      replay: async (id) => {
        const back = id ? await this.readBack(id, ctx) : ({ kind: 'failed', reason: 'no remote ID was kept' } as const);
        const same = back.kind === 'ok' && sameTask(back.task, want, project);
        return this.createResult(id ?? undefined, want, project, same ? 'verified' : 'written', same ? 'matched' : 'failed', 'This approved task was already created once. It was read back from Todoist again and nothing was sent a second time.', back.kind === 'ok' ? back.task : undefined);
      },
      proceed: (fx) => this.proceedCreate(want, project, fx, ctx),
    });
  }

  private async proceedCreate(want: { content: string; description: string }, project: string, fx: EffectHandle, ctx: OrganContext): Promise<OrganResult<CreateContent>> {
    const sent = await this.write({ tasks: [{ content: want.content, ...(want.description ? { description: want.description } : {}), projectId: project }] }, ctx);
    if (sent.kind === 'rejected') {
      fx.released(sent.failure.message);
      throw new OrganFailure(sent.failure);
    }
    const unresolved = (why: string, id?: string) => {
      fx.unknown(why, id);
      return this.createResult(id, want, project, 'needs_review', 'skipped', `${why} Check the dedicated Todoist project before creating this task again; it may already be there.`);
    };
    if (sent.kind === 'uncertain') return unresolved(sent.reason);

    const up = UpAdd.safeParse(sent.structured);
    if (!up.success) return unresolved('Todoist answered in a shape this adapter does not recognise.');
    if (up.data.successCount !== 1 || up.data.tasks.length !== 1) {
      const fail = up.data.failures[0];
      // Only failures with a known meaning release the action. The wording and codes are not documented.
      if (fail && !UNREPORTED.test(fail.error) && this.knownFailure(fail)) {
        const f = this.failureOf(fail);
        fx.released(f.message);
        throw new OrganFailure(f);
      }
      return unresolved(fail?.error ?? 'Todoist did not say whether the task was created.');
    }

    const created = up.data.tasks[0]!;
    const back = await this.readBack(created.id, ctx);
    let status: z.infer<typeof EffectStatus>;
    let readBack: z.infer<typeof ReadBack>;
    let message: string;
    if (back.kind === 'ok') {
      const same = sameTask(back.task, want, project);
      status = same ? 'verified' : 'needs_review';
      readBack = same ? 'matched' : 'mismatch';
      message = same ? 'Created and read back from Todoist by its ID; text and project match.' : 'Created, but the task read back from Todoist differs from what was approved.';
    } else if (back.kind === 'not_found') {
      status = 'needs_review';
      readBack = 'not_found';
      message = 'Todoist said it created the task, but reading it back by ID found nothing.';
    } else {
      status = 'written';
      readBack = 'failed';
      message = `Todoist said it created the task. Reading it back failed (${back.reason}), so it is not verified yet.`;
    }
    if (status === 'verified') fx.confirmed(created.id, { readBack: 'matched', compared: ['content', 'description', 'projectId', 'checked'], readAt: ctx.now().toISOString() });
    else if (status === 'needs_review') fx.needsReview(message, created.id);
    else fx.unknown(message, created.id);
    const task = back.kind === 'ok' ? back.task : { id: created.id, content: created.content, description: created.description, projectId: created.projectId, checked: created.checked };
    return this.createResult(created.id, want, project, status, readBack, message, task);
  }

  private createResult(
    id: string | undefined,
    want: { content: string; description: string },
    project: string,
    status: z.infer<typeof EffectStatus>,
    readBack: z.infer<typeof ReadBack>,
    message: string,
    task?: TaskView,
  ): OrganResult<CreateContent> {
    const shown = task ?? { id: id ?? 'unconfirmed', content: want.content, description: want.description, projectId: project, checked: false };
    return {
      content: { status, externalId: id, readBack, message, task: task ?? undefined },
      artifacts: [this.taskArtifact(shown, status, message)],
      provenance: this.provenance(id, message),
    };
  }

  /** A failure whose meaning is known, so it is safe to say nothing was created. */
  private knownFailure(f: { error: string; code?: string; retryAfterSeconds?: number }): boolean {
    return f.retryAfterSeconds !== undefined || f.code === 'PROJECT_NOT_FOUND' || /not found|do not have access/i.test(f.error);
  }

  /**
   * Reconcile one `unknown` task.create with an independent scoped read; never a write.
   * The ledger keeps no task text, only the approved payload fingerprint, so each
   * active task in the dedicated project is fingerprinted the way the executor
   * fingerprinted the approval and compared. Exactly one match whose fields hold
   * (dedicated project, still open) is adopted. Several matches, or a known
   * remote ID that no longer reads back, need a person. No match is not proof of
   * absence, because find-tasks lists only active tasks and the person may have
   * completed it already, so that also needs a person.
   */
  async reconcile(effect: EffectRecord, ctx: OrganContext): Promise<ReconcileVerdict> {
    const project = this.projectId();
    const readAt = () => ctx.now().toISOString();
    if (!project || effect.destination !== taskTarget(project)) {
      return { status: 'needs_review', detail: { reason: 'the dedicated project changed since this task was approved', readAt: readAt() } };
    }
    const fingerprints = (t: { content: string; description: string }) => {
      const variants = [{ content: t.content }, { content: t.content, description: t.description }];
      if (t.description) variants.shift();
      return variants.map((args) => payloadFingerprint('task.create', effect.destination, args));
    };
    if (effect.remoteId) {
      const back = await this.readBack(effect.remoteId, ctx);
      if (back.kind === 'failed') return { status: 'still_unknown', detail: { read: 'fetch-object', reason: back.reason.slice(0, 200) } };
      if (back.kind === 'not_found') return { status: 'needs_review', detail: { read: 'fetch-object', remoteId: effect.remoteId, found: false, readAt: readAt() } };
      const same = fingerprints(back.task).includes(effect.payloadFingerprint) && !back.task.checked;
      return same
        ? { status: 'confirmed', remoteId: back.task.id, detail: { read: 'fetch-object', compared: ['payloadFingerprint', 'projectId', 'checked'], readAt: readAt() } }
        : { status: 'needs_review', detail: { read: 'fetch-object', remoteId: back.task.id, matched: false, readAt: readAt() } };
    }
    try {
      await this.connector.require('task.find', ctx.signal);
    } catch {
      return { status: 'still_unknown', detail: { read: 'find-tasks', reason: 'find-tasks is not available' } };
    }
    const matches: z.infer<typeof UpTask>[] = [];
    let cursor: string | undefined;
    let seen = 0;
    for (let page = 0; page < FIND_MAX_PAGES; page++) {
      let res: CallResult;
      try {
        res = await this.connector.call('task.find', { projectId: project, limit: FIND_PAGE, ...(cursor ? { cursor } : {}) }, { signal: ctx.signal, timeoutMs: READ_MS });
      } catch (err) {
        return { status: 'still_unknown', detail: { read: 'find-tasks', reason: (err as Error).message.slice(0, 200) } };
      }
      const up = UpFind.safeParse(res.structured);
      if (res.isError || !up.success) return { status: 'still_unknown', detail: { read: 'find-tasks', reason: res.text?.slice(0, 200) || 'unrecognised answer' } };
      seen += up.data.tasks.length;
      for (const t of up.data.tasks) if (t.projectId === project && fingerprints(t).includes(effect.payloadFingerprint)) matches.push(t);
      if (!up.data.hasMore || !up.data.nextCursor) break;
      cursor = up.data.nextCursor;
      if (page === FIND_MAX_PAGES - 1) return { status: 'still_unknown', detail: { read: 'find-tasks', reason: `more than ${FIND_MAX_PAGES * FIND_PAGE} active tasks in the project` } };
    }
    // Same text is not proof it is THIS create: a task written earlier by hand looks identical. Only a task
    // that Todoist says it added inside this attempt's dispatch window counts. Without a dispatch time or an
    // addedAt, nothing is adopted.
    const sent = effect.dispatchedAt ? Date.parse(effect.dispatchedAt) : NaN;
    const inWindow = matches.filter((t) => {
      const added = t.addedAt ? Date.parse(t.addedAt) : NaN;
      return Number.isFinite(sent) && Number.isFinite(added) && added >= sent - ADDED_SKEW_MS && added <= sent + ADDED_LATE_MS;
    });
    const detail = { read: 'find-tasks', projectId: project, activeTasksRead: seen, matches: matches.length, inDispatchWindow: inWindow.length, readAt: readAt() };
    if (inWindow.length === 1 && !inWindow[0]!.checked) {
      const t = inWindow[0]!;
      return { status: 'confirmed', remoteId: t.id, remoteUrl: this.env.mode === 'http' ? `https://app.todoist.com/app/task/${t.id}` : undefined, detail: { ...detail, compared: ['payloadFingerprint', 'projectId', 'checked', 'addedAt within dispatch window'] } };
    }
    const reason = inWindow.length > 1 ? 'several identical tasks were added in the dispatch window' : matches.length ? 'only identical tasks added outside this attempt\'s dispatch window' : 'no active matching task; a completed one would not be listed';
    return { status: 'needs_review', detail: { ...detail, reason } };
  }

  /** Read one task by ID, only inside the dedicated project. */
  async get(a: z.infer<typeof GetArgs>, ctx: OrganContext): Promise<OrganResult<GetContent>> {
    const task = await this.fetchTask(a.taskId, ctx);
    return { content: { task }, artifacts: [this.taskArtifact(task, undefined)], provenance: this.provenance(task.id) };
  }

  // Internals -----------------------------------------------------------------

  private provenance(upstreamId: string | undefined, note?: string) {
    return connectorProvenance(this.env, {
      service: 'Todoist',
      upstreamId,
      url: upstreamId ? `https://app.todoist.com/app/task/${upstreamId}` : undefined,
      credit: this.env.mode === 'fixture' ? 'Fictional task written for the Frankenstein fixtures.' : 'A task in your Todoist account.',
      sensitivity: 'personal',
      note,
    });
  }

  private taskArtifact(t: TaskView, status: z.infer<typeof EffectStatus> | undefined, note?: string): Artifact {
    return {
      id: `todoist-${t.id}`,
      kind: 'task',
      title: t.content,
      payload: {
        content: t.content,
        project: t.projectId,
        // A synthetic ID has no page to open, so no link in fixture mode.
        link: this.env.mode === 'http' ? `https://app.todoist.com/app/task/${t.id}` : undefined,
        status: status ?? 'verified',
        externalId: t.id,
      },
      provenance: this.provenance(t.id, note),
    };
  }

  private failureOf(f: { error: string; code?: string; retryAfterSeconds?: number }): Failure {
    if (f.retryAfterSeconds !== undefined) return { state: 'quota', message: f.error, retryAfterMs: f.retryAfterSeconds * 1000 };
    if (/not found|no access|do not have access/i.test(f.error) || f.code === 'PROJECT_NOT_FOUND') {
      return { state: 'not_found', message: f.error, nextStep: 'Check FRANKENSTEIN_TODOIST_PROJECT (see Live services in the README).' };
    }
    return { state: 'unavailable', message: f.error };
  }

  private async write(args: Record<string, unknown>, ctx: OrganContext): Promise<{ kind: 'ok'; structured: unknown } | WriteFailure> {
    let res: CallResult;
    try {
      res = await this.connector.call('task.create', args, { signal: ctx.signal, timeoutMs: WRITE_MS });
    } catch (err) {
      return writeFailure(err, 'Todoist', RECONNECT);
    }
    // A tool-level failure is not documented for Todoist (add-tasks reports failures in its result), so the safe reading is unknown.
    return res.isError ? { kind: 'uncertain', reason: res.text || 'Todoist reported a failure without saying what happened.' } : { kind: 'ok', structured: res.structured };
  }

  private async fetchTask(id: string, ctx: OrganContext): Promise<TaskView> {
    const project = this.projectId();
    if (!project) throw new OrganFailure({ state: 'unlinked', message: 'No dedicated Todoist project is chosen.', nextStep: 'Set FRANKENSTEIN_TODOIST_PROJECT to the dedicated project and restart (see Live services in the README).' });
    await this.connector.require('task.get', ctx.signal);
    let res: CallResult;
    try {
      res = await this.connector.call('task.get', { type: 'task', id }, { signal: ctx.signal, timeoutMs: READ_MS });
    } catch (err) {
      return readFailure(err, 'Todoist', RECONNECT);
    }
    if (res.isError) {
      const notFound = /not found/i.test(res.text);
      throw new OrganFailure({ state: notFound ? 'not_found' : 'unavailable', message: res.text || 'Todoist reported a failure.' });
    }
    const up = UpFetch.safeParse(res.structured);
    if (!up.success || up.data.type !== 'task') throw new OrganFailure({ state: 'invalid_result', message: 'Todoist returned task content outside its documented shape.' });
    const t = up.data.object;
    // Authority never comes from an ID someone typed: tasks outside the dedicated project are refused.
    if (t.projectId !== project) throw new OrganFailure({ state: 'not_found', message: 'That task is not in the dedicated Frankenstein project.' });
    return { id: t.id, content: t.content, description: t.description, projectId: t.projectId, checked: t.checked };
  }

  private async readBack(id: string, ctx: OrganContext): Promise<{ kind: 'ok'; task: TaskView } | { kind: 'not_found' } | { kind: 'failed'; reason: string }> {
    try {
      return { kind: 'ok', task: await this.fetchTask(id, ctx) };
    } catch (err) {
      if (err instanceof OrganFailure) return err.failure.state === 'not_found' ? { kind: 'not_found' } : { kind: 'failed', reason: err.failure.message };
      return { kind: 'failed', reason: (err as Error).message };
    }
  }
}

function sameTask(t: TaskView, want: { content: string; description: string }, project: string): boolean {
  return t.content === want.content && t.description === want.description && t.projectId === project && !t.checked;
}
