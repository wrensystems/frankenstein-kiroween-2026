import type { z } from 'zod';
import type { Organ } from '../../../shared/contracts';
import { underself } from '../../connectors';
import { GetArgs, GetContent, UNDERSELF_ENDPOINT } from '../../connectors/underself';

/** dream.get: thin organ over the UnderSelf adapter (src/server/connectors/underself.ts). */
const organ: Organ<z.infer<typeof GetArgs>, z.infer<typeof GetContent>> = {
  name: 'dream.get',
  title: 'Open a dream',
  description: "Open one UnderSelf dream by ID with its text, summary and latest reading.",
  effect: 'read',
  args: GetArgs,
  result: GetContent,
  allowedTargets: [UNDERSELF_ENDPOINT],
  requiredGrants: ['dreams:read'],
  dataClasses: ['habitat_text'],
  timeoutMs: 15000,
  artifactKinds: ['dream'],
  connection: () => underself().connection(),
  run: (args, ctx) => underself().get(args, ctx),
};

export default organ;
