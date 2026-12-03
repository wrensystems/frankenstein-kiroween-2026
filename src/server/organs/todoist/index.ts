import type { Organ } from '../../../shared/contracts';
import { todoist } from '../../connectors';
import { DISCOVERY_MS } from '../../connectors/mcp';
import { CreateArgs, CreateContent, GetArgs, GetContent, TASK_TARGET_PREFIX, TODOIST_ENDPOINT, taskTarget } from '../../connectors/todoist';

/**
 * Todoist capabilities. Organ timeouts must exceed everything one call can spend:
 * connecting and listing tools (DISCOVERY_MS), the remote call, and for a write the
 * read-back. Otherwise the executor gives up first and discards the adapter's own
 * needs_review answer.
 */
const READ_MS = DISCOVERY_MS + 25_000;
const WRITE_MS = DISCOVERY_MS + 30_000 + 25_000;

const organs: Organ<any, any>[] = [
  {
    name: 'task.create',
    title: 'Create a task',
    description: "Create one task in the dedicated Todoist project, then read it back by ID. Needs the person's approval.",
    effect: 'write',
    args: CreateArgs,
    result: CreateContent,
    allowedTargets: [TODOIST_ENDPOINT, TASK_TARGET_PREFIX],
    // The project is server configuration, never an argument. With none chosen the connection is
    // unlinked and the executor stops before an approval is asked for.
    target: () => taskTarget(todoist().project() ?? ''),
    requiredGrants: ['data:read_write'],
    dataClasses: ['habitat_text'],
    timeoutMs: WRITE_MS,
    artifactKinds: ['task'],
    connection: () => todoist().connection(),
    run: (args, ctx) => todoist().create(args, ctx),
    // Startup reconciliation of an unknown create: a scoped read of the dedicated project, never a write.
    reconcile: (effect, ctx) => todoist().reconcile(effect, ctx),
  },
  {
    name: 'task.get',
    title: 'Open a task',
    description: "Read one task by ID from the dedicated Todoist project.",
    effect: 'read',
    args: GetArgs,
    result: GetContent,
    allowedTargets: [TODOIST_ENDPOINT],
    requiredGrants: ['data:read'],
    dataClasses: ['habitat_text'],
    timeoutMs: READ_MS,
    artifactKinds: ['task'],
    connection: () => todoist().connection(),
    run: (args, ctx) => todoist().get(args, ctx),
  },
];

export default organs;
