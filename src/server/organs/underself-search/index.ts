import type { z } from 'zod';
import type { Organ } from '../../../shared/contracts';
import { underself } from '../../connectors';
import { SearchArgs, SearchContent, UNDERSELF_ENDPOINT } from '../../connectors/underself';

/** dream.search: thin organ over the UnderSelf adapter (src/server/connectors/underself.ts). */
const organ: Organ<z.infer<typeof SearchArgs>, z.infer<typeof SearchContent>> = {
  name: 'dream.search',
  title: 'Search dreams',
  description: "Find dreams in the UnderSelf journal whose text or summary mention some words.",
  effect: 'read',
  args: SearchArgs,
  result: SearchContent,
  allowedTargets: [UNDERSELF_ENDPOINT],
  requiredGrants: ['dreams:read'],
  dataClasses: ['habitat_text'],
  timeoutMs: 15000,
  artifactKinds: ['text'],
  connection: () => underself().connection(),
  run: (args, ctx) => underself().search(args, ctx),
};

export default organ;
