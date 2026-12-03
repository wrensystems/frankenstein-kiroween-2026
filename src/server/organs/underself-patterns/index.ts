import type { z } from 'zod';
import type { Organ } from '../../../shared/contracts';
import { underself } from '../../connectors';
import { PatternsArgs, PatternsContent, UNDERSELF_ENDPOINT } from '../../connectors/underself';

/** dream.patterns: thin organ over the UnderSelf adapter (src/server/connectors/underself.ts). */
const organ: Organ<z.infer<typeof PatternsArgs>, z.infer<typeof PatternsContent>> = {
  name: 'dream.patterns',
  title: 'Dream patterns',
  description: "Show the themes UnderSelf sees across the dream journal, recent recording activity and the Inner Map.",
  effect: 'read',
  args: PatternsArgs,
  result: PatternsContent,
  allowedTargets: [UNDERSELF_ENDPOINT],
  requiredGrants: ['dreams:read'],
  dataClasses: ['habitat_text'],
  timeoutMs: 15000,
  artifactKinds: ['text'],
  connection: () => underself().connection(),
  run: (args, ctx) => underself().patterns(args, ctx),
};

export default organ;
