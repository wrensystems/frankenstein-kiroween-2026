import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { OrganFailure, type Artifact, type Organ } from '../../../shared/contracts';
import { SYMBOLIC_LABEL, dataOriginArg, symbolicProvenance } from '../astrology/symbolic';
import { DECK, DECK_ID, DECK_VERSION, drawIdFromBytes, isDrawId, shuffled } from './deck';

/**
 * tarot.draw: draw one or three cards from an original, versioned 78-card deck.
 * The shuffle seed is 16 bytes from the operating system's CSPRNG and is the
 * draw ID, so the same draw ID always gives the same cards (replay, share, undo
 * a reload) and a new draw gives a new order. Cards carry a question to look at,
 * never a prediction.
 */

const SPREADS = {
  one: ['On the table'],
  three: ['Behind you', 'Here with you', 'Worth asking about'],
} as const;

const Args = z.object({
  spread: z.enum(['one', 'three']).default('one').describe('one card, or three (behind you, here with you, worth asking about)'),
  question: z.string().trim().min(1).max(300).optional().describe('What the person is wondering about, in their words. Optional.'),
  drawId: z.string().optional().describe('A draw ID from an earlier draw, to see the same cards again. Leave out for a fresh shuffle.'),
  dataOrigin: dataOriginArg,
});

const Content = z.object({
  symbolic: z.literal(true),
  label: z.string(),
  deck: z.object({ id: z.string(), version: z.number().int(), size: z.number().int() }),
  drawId: z.string(),
  method: z.string(),
  spread: z.enum(['one', 'three']),
  question: z.string().optional(),
  cards: z.array(
    z.object({
      position: z.string(),
      cardId: z.string(),
      name: z.string(),
      arcana: z.enum(['major', 'minor']),
      suit: z.string().nullable(),
      number: z.number().int(),
      prompt: z.string(),
    }),
  ),
  invitation: z.string(),
  summary: z.string(),
});

const METHOD =
  'The draw ID is 16 random bytes from the operating system. It seeds a Fisher-Yates shuffle of all 78 cards (SHA-256 stream, no modulo bias). The same draw ID gives the same cards.';

const DECK_NAME = 'Frankenstein tarot';
const TRADITION = 'Tarot, a symbolic tradition for reflection. Not scientific evidence, and it predicts nothing.';

const tarot: Organ<z.infer<typeof Args>, z.infer<typeof Content>> = {
  name: 'tarot.draw',
  title: 'Tarot draw',
  description:
    'Symbolic: draw one or three cards from an original 78-card deck, each with a question to reflect on. Same draw ID, same cards. An invitation to interpret, not a prediction and not scientific evidence.',
  effect: 'compute',
  args: Args,
  result: Content,
  allowedTargets: [],
  requiredGrants: [],
  dataClasses: [],
  timeoutMs: 2000,
  artifactKinds: ['tarot'],
  connection: () => ({ state: 'ready' }),

  async run(args, ctx) {
    if (args.drawId !== undefined && !isDrawId(args.drawId)) {
      throw new OrganFailure({
        state: 'invalid_arguments',
        message: `"${args.drawId.slice(0, 60)}" is not a draw ID from deck version ${DECK_VERSION}.`,
        nextStep: 'Leave drawId out for a fresh draw, or pass an ID that looks like tarot-v1-<32 hex characters>.',
      });
    }
    const drawId = args.drawId ?? drawIdFromBytes(randomBytes(16));
    const positions = SPREADS[args.spread];
    const drawn = shuffled(drawId).slice(0, positions.length);
    const cards = drawn.map((c, i) => ({
      position: positions[i]!,
      cardId: c.id,
      name: c.name,
      arcana: c.arcana,
      suit: c.suit,
      number: c.number,
      prompt: c.prompt,
    }));

    const invitation = 'Take what is useful and leave the rest. Which card catches your eye first, and what does it bring up for you?';
    const lines = cards.map((c) => `${c.position}: ${c.name}. ${c.prompt}`);
    const summary = [
      SYMBOLIC_LABEL,
      args.question ? `Your question: ${args.question}` : '',
      `Draw ${drawId} (${DECK_ID} deck, version ${DECK_VERSION}, ${DECK.length} cards).`,
      lines.join(' '),
      invitation,
    ]
      .filter(Boolean)
      .join(' ');

    const provenance = symbolicProvenance(ctx, {
      source: { name: `Frankenstein tarot deck, version ${DECK_VERSION}`, upstreamId: drawId },
      asOf: ctx.now().toISOString(),
      dataOrigin: args.dataOrigin,
      rights: { status: 'original', credit: 'Original deck and prompts written for Frankenstein. Card names follow the traditional tarot; no third-party card text or images.' },
      note: args.drawId ? 'Replay of an earlier draw ID.' : 'Fresh shuffle.',
    });

    const artifact: Artifact = {
      id: drawId,
      kind: 'tarot',
      title: `Tarot, ${args.spread === 'one' ? 'one card' : 'three cards'}: ${cards.map((c) => c.name).join(', ')} (symbolic)`,
      payload: {
        deck: { name: DECK_NAME, version: String(DECK_VERSION) },
        drawId,
        spread: args.spread === 'one' ? 'One card' : 'Three cards',
        tradition: TRADITION,
        cards: cards.map((c) => ({
          position: c.position,
          card: c.name,
          arcana: c.arcana,
          ...(c.suit ? { suit: c.suit[0]!.toUpperCase() + c.suit.slice(1) } : {}),
          reversed: false, // shortcut: no reversals are drawn, add them with a new deck version
          prompt: c.prompt,
        })),
        drawnAt: provenance.retrievedAt,
      },
      provenance,
    };
    return {
      content: {
        symbolic: true as const,
        label: SYMBOLIC_LABEL,
        deck: { id: DECK_ID, version: DECK_VERSION, size: DECK.length },
        drawId,
        method: METHOD,
        spread: args.spread,
        ...(args.question ? { question: args.question } : {}),
        cards,
        invitation,
        summary,
      },
      artifacts: [artifact],
      provenance,
    };
  },
};

export default tarot;
