import type { z } from 'zod';
import type { Organ } from '../../../shared/contracts';
import { underself } from '../../connectors';
import { ListArgs, ListContent, UNDERSELF_ENDPOINT } from '../../connectors/underself';

/** dream.list: thin organ over the UnderSelf adapter (src/server/connectors/underself.ts). */
const organ: Organ<z.infer<typeof ListArgs>, z.infer<typeof ListContent>> = {
  name: 'dream.list',
  title: 'List dreams',
  description: "List dreams in the UnderSelf journal, newest first.",
  effect: 'read',
  args: ListArgs,
  result: ListContent,
  allowedTargets: [UNDERSELF_ENDPOINT],
  requiredGrants: ['dreams:read'],
  dataClasses: ['habitat_text'],
  timeoutMs: 15000,
  artifactKinds: ['text'],
  connection: () => underself().connection(),
  run: (args, ctx) => underself().list(args, ctx),
};

export default organ;
