import type { z } from 'zod';
import type { Organ } from '../../../shared/contracts';
import { underself } from '../../connectors';
import { AnalyzeArgs, AnalyzeContent, UNDERSELF_ENDPOINT } from '../../connectors/underself';

/** dream.analyze: thin organ over the UnderSelf adapter (src/server/connectors/underself.ts). */
const organ: Organ<z.infer<typeof AnalyzeArgs>, z.infer<typeof AnalyzeContent>> = {
  name: 'dream.analyze',
  title: 'Get a dream reading',
  description: "Ask UnderSelf for a symbolic reading of a saved dream, then read it back. Uses a separate monthly allowance. Needs the person's approval.",
  effect: 'write',
  args: AnalyzeArgs,
  result: AnalyzeContent,
  allowedTargets: [UNDERSELF_ENDPOINT],
  requiredGrants: ['dreams:write'],
  dataClasses: ['habitat_text'],
  timeoutMs: 140000,
  artifactKinds: ['dream'],
  connection: () => underself().connection(),
  run: (args, ctx) => underself().analyze(args, ctx),
};

export default organ;
