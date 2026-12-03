import { DataOrigin, type OrganContext, type Provenance, type Rights, type SourceIdentity } from '../../../shared/contracts';

/**
 * Shared by astrology.signs, tarot.draw and numerology.reduce. These organs give
 * symbols to look at, not facts about the world or the future. Every result says
 * so in the same words, and its provenance keeps the data origin of the input.
 */

export const SYMBOLIC_LABEL =
  'Symbolic reading. This is a tradition for reflection, not scientific evidence, and it predicts nothing. It is yours to accept, change or ignore.';

export const dataOriginArg = DataOrigin.default('owner').describe('Where the input came from: fictional (invented), owner (this person, the default) or public');

export function symbolicProvenance(
  ctx: OrganContext,
  p: { source: SourceIdentity; asOf: string; dataOrigin: DataOrigin; rights: Rights; note: string },
): Provenance {
  return {
    source: p.source,
    retrievedAt: ctx.now().toISOString(),
    asOf: p.asOf,
    rights: p.rights,
    sensitivity: p.dataOrigin === 'owner' ? 'personal' : 'public',
    dataOrigin: p.dataOrigin,
    execution: 'local',
    note: `${SYMBOLIC_LABEL} ${p.note}`,
  };
}
