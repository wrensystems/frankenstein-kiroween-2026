import type { ClaimRecord, EffectiveTime, ObservationClass, RetrievalWhy } from '../../shared/contracts';

/**
 * How a remembered detail is known, in the person's words. Each class has its own
 * word and glyph: colour is never the only cue. Symbolic readings and model guesses
 * say outright that they are not facts about the person.
 */
export const CLASS_INFO: Record<ObservationClass, { label: string; glyph: string; plain: string }> = {
  user_report: { label: 'You told me', glyph: '\u270e', plain: 'You said this yourself.' },
  observation: { label: 'I observed', glyph: '\u25c9', plain: 'A camera, microphone or sensor showed this.' },
  imported_measurement: { label: 'Measured', glyph: '\u2316', plain: 'A number imported from a file or service, with its units.' },
  computed: { label: 'Worked out here', glyph: '\u25c6', plain: 'Calculated on this machine. Nobody told me.' },
  external_fact: { label: 'Public source', glyph: '\u25cb', plain: 'From a public service, not from you.' },
  model_inference: { label: 'My guess', glyph: '\u2047', plain: 'A model guessed this. It is not something you said.' },
  symbolic: { label: 'Symbolic reading', glyph: '\u2736', plain: 'A reading of cards, stars or myth. It is not a fact about you.' },
};

const UNCERTAINTY = { low: 'Fairly sure', medium: 'Somewhat unsure', high: 'Very unsure' } as const;
export const uncertaintyLabel = (u: ClaimRecord['uncertainty']) => UNCERTAINTY[u];

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

/** "On 3 Dec 2026", "From 1 Nov 2026 until now" or undefined when no time was given. */
export function whenLabel(t: EffectiveTime | null | undefined): string | undefined {
  if (!t) return undefined;
  if ('at' in t) return `On ${day(t.at)}`;
  return t.to ? `From ${day(t.from)} to ${day(t.to)}` : `From ${day(t.from)} until now`;
}

/** Where a claim came from, as one short phrase. */
export const SOURCE_KIND: Record<ClaimRecord['source']['kind'], string> = {
  turn_message: 'something said in our conversation',
  turn: 'one of our conversations',
  artifact: 'something on the table',
  tool_call: 'a lookup',
  import: 'an import',
  claim: 'another remembered detail',
};

/** Words that match nearly any sentence. A claim that matched only on these shares nothing real with the line. */
const COMMON = new Set(
  'back read from with that this have been were into then than them will your what when just also more some very here there came come like made make does done about not one two get got did say said use used see saw let way new old'.split(' '),
);

/**
 * Did this match rest on at least one word worth the name? Text matches that found nothing
 * but short or everyday words (or no words: the server's "newest things" fallback) are not
 * evidence the line has to do with the claim. Links and corrections always count.
 */
export function isRealMatch(why: Pick<RetrievalWhy, 'reason' | 'matchedTerms'>): boolean {
  if (why.reason !== 'text_match') return true;
  return why.matchedTerms.some((t) => /^\p{L}{4,}$/u.test(t) && !COMMON.has(t.toLowerCase()));
}

export const isOpen = (c: Pick<ClaimRecord, 'status'>) => c.status === 'active';
