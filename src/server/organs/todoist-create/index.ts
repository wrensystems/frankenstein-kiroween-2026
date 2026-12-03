import type { z } from 'zod';
import type { Organ } from '../../../shared/contracts';
import { todoist } from '../../connectors';
import { CreateArgs, CreateContent, TODOIST_ENDPOINT } from '../../connectors/todoist';

/** task.create: thin organ over the Todoist adapter (src/server/connectors/todoist.ts). */
const organ: Organ<z.infer<typeof CreateArgs>, z.infer<typeof CreateContent>> = {
  name: 'task.create',
  title: 'Create a task',
  description: "Create one task in the dedicated Todoist project, then read it back by ID. Needs the person's approval.",
  effect: 'write',
  args: CreateArgs,
  result: CreateContent,
  allowedTargets: [TODOIST_ENDPOINT],
  requiredGrants: ['data:read_write'],
  dataClasses: ['habitat_text'],
  timeoutMs: 30000,
  artifactKinds: ['task'],
  connection: () => todoist().connection(),
  run: (args, ctx) => todoist().create(args, ctx),
};

export default organ;
