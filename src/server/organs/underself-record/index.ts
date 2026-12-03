import type { z } from 'zod';
import type { Organ } from '../../../shared/contracts';
import { underself } from '../../connectors';
import { RecordArgs, RecordContent, UNDERSELF_ENDPOINT } from '../../connectors/underself';

/** dream.record: thin organ over the UnderSelf adapter (src/server/connectors/underself.ts). */
const organ: Organ<z.infer<typeof RecordArgs>, z.infer<typeof RecordContent>> = {
  name: 'dream.record',
  title: 'Save a dream',
  description: "Save a dream to the UnderSelf journal without a reading, then read it back by ID. Needs the person's approval.",
  effect: 'write',
  args: RecordArgs,
  result: RecordContent,
  allowedTargets: [UNDERSELF_ENDPOINT],
  requiredGrants: ['dreams:write'],
  dataClasses: ['habitat_text'],
  timeoutMs: 30000,
  artifactKinds: ['dream'],
  connection: () => underself().connection(),
  run: (args, ctx) => underself().record(args, ctx),
};

export default organ;
