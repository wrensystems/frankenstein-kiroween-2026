import type { z } from 'zod';
import type { Organ } from '../../../shared/contracts';
import { todoist } from '../../connectors';
import { GetArgs, GetContent, TODOIST_ENDPOINT } from '../../connectors/todoist';

/** task.get: thin organ over the Todoist adapter (src/server/connectors/todoist.ts). */
const organ: Organ<z.infer<typeof GetArgs>, z.infer<typeof GetContent>> = {
  name: 'task.get',
  title: 'Open a task',
  description: "Read one task by ID from the dedicated Todoist project.",
  effect: 'read',
  args: GetArgs,
  result: GetContent,
  allowedTargets: [TODOIST_ENDPOINT],
  requiredGrants: ['data:read'],
  dataClasses: ['habitat_text'],
  timeoutMs: 15000,
  artifactKinds: ['task'],
  connection: () => todoist().connection(),
  run: (args, ctx) => todoist().get(args, ctx),
};

export default organ;
