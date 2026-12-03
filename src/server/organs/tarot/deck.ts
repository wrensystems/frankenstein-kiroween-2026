import { createHash } from 'node:crypto';

/**
 * Frankenstein tarot deck, version 1. 78 cards: 22 major, 56 minor in four
 * suits. Card names and suits are the traditional ones (a public tradition);
 * every prompt is written for this project and ends in a question for the
 * person (a few open with a short statement), never a meaning or a prediction.
 * A change to a card or its prompt is a new DECK_VERSION, and a draw ID carries
 * the version it was drawn from.
 */

export const DECK_ID = 'frankenstein-tarot';
export const DECK_VERSION = 1;

export interface Card {
  /** Stable ID, e.g. major-00-the-fool or cups-12-queen. */
  id: string;
  name: string;
  arcana: 'major' | 'minor';
  suit: 'wands' | 'cups' | 'swords' | 'pentacles' | null;
  /** 0-21 for major cards; 1-14 for minor cards (1 ace ... 10 ten, 11 page, 12 knight, 13 queen, 14 king). */
  number: number;
  /** An invitation to interpret, in the person's voice. */
  prompt: string;
}

const MAJOR: [string, string][] = [
  ['The Fool', 'What would you try if you were allowed to be a beginner?'],
  ['The Magician', 'Which tools are already on your table?'],
  ['The High Priestess', 'What do you know that you have not said aloud?'],
  ['The Empress', 'What in your life is growing without being pushed?'],
  ['The Emperor', 'Where would a firm, kind rule help you?'],
  ['The Hierophant', 'Which inherited custom do you keep, and which do you question?'],
  ['The Lovers', 'What choice are you making that is really about what you value?'],
  ['The Chariot', 'What two pulls are you steering, and toward what?'],
  ['Strength', 'Where does gentleness work better than force for you?'],
  ['The Hermit', 'What would you see if you carried your own light for a while, alone?'],
  ['Wheel of Fortune', 'What is turning right now that you cannot hold still?'],
  ['Justice', 'What would a fair account of this look like?'],
  ['The Hanged Man', 'What changes if you look at this upside down?'],
  ['Death', 'What has finished, and what is it making room for?'],
  ['Temperance', 'What two things in your life could be mixed in better proportion?'],
  ['The Devil', 'What chain do you wear that you could take off?'],
  ['The Tower', 'Which structure was already cracking before the shock?'],
  ['The Star', 'What small, steady hope are you tending?'],
  ['The Moon', 'What looks different in this light, and what do you not know yet?'],
  ['The Sun', 'Where does something simply feel warm and plain?'],
  ['Judgement', 'What call have you heard and not yet answered?'],
  ['The World', 'What have you finished, and how will you mark it?'],
];

const RANKS = ['Ace', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Page', 'Knight', 'Queen', 'King'];

const MINOR: Record<'wands' | 'cups' | 'swords' | 'pentacles', string[]> = {
  wands: [
    'What spark of interest could you give a little fuel today?',
    'You hold the plan. What lies beyond the edge of it?',
    'What have you sent out that you are watching for?',
    'What have you built that deserves a small celebration?',
    'Where is friction useful, and where is it only noise?',
    'What would being seen for your effort feel like?',
    'What are you defending from higher ground, and why?',
    'What is moving fast now, and what should be ready for it?',
    'You are tired but standing. What do you still guard?',
    'Which load could you set down or share?',
    'What new interest are you ready to follow, unsure as you are?',
    'Where does your eagerness run ahead of your plan?',
    'What does your confidence look like when it is warm?',
    'What are you leading toward, and who is walking with you?',
  ],
  cups: [
    'What feeling is being offered to you right now?',
    'Who meets you as an equal, and what passes between you?',
    'Whom would you like to celebrate with?',
    'What is being offered that you are not looking at?',
    'What spilled, and what still stands behind you?',
    'What from the past is gentle to revisit?',
    'Which of these wishes is a dream, and which is a plan?',
    'What are you leaving because it no longer fills you?',
    'What would feel like enough, just for today?',
    'What does a home of feeling look like to you?',
    'What quiet message from your feelings have you not opened?',
    'What would you do if you simply followed the feeling?',
    'How do you listen to others without losing yourself?',
    'How do you hold strong feeling and still stay steady?',
  ],
  swords: [
    'What clear thought cuts through the fog?',
    'What are you refusing to look at while you weigh both sides?',
    'What hurt wants to be named plainly?',
    'What kind of rest would help your mind?',
    'What did winning that argument cost?',
    'What would you carry with you across calmer water?',
    'What are you doing quietly, and who would you tell?',
    'Which of these bindings is loose enough to slip?',
    'What does the worry look like in daylight?',
    'What has run its course, so that morning can come?',
    'What question are you curious enough to ask out loud?',
    'Where could a little less speed make your point clearer?',
    'What do you see clearly that you have kept to yourself?',
    'What principle will you hold to, even when it is hard?',
  ],
  pentacles: [
    'What practical seed is in your hand today?',
    'How are you juggling, and what could you drop?',
    'Whose craft would improve what you are making?',
    'What do you hold tight, and what would loosening cost?',
    'Where is warmth nearby that you have not knocked on?',
    'What is fair to give, and what is fair to receive?',
    'What have you planted, and what does patience look like now?',
    'What small skill would you enjoy practising?',
    'What comfort have you earned, and how will you enjoy it?',
    'What do you want to last beyond you?',
    'What would you learn with your hands if you had time?',
    'What steady, slow work are you doing well?',
    'How do you make a place feel cared for?',
    'What do you grow, and what does it provide for others?',
  ],
};

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export const DECK: readonly Card[] = [
  ...MAJOR.map(([name, prompt], number): Card => ({ id: `major-${String(number).padStart(2, '0')}-${slug(name)}`, name, arcana: 'major', suit: null, number, prompt })),
  ...(Object.entries(MINOR) as [keyof typeof MINOR, string[]][]).flatMap(([suit, prompts]) =>
    prompts.map((prompt, i): Card => ({
      id: `${suit}-${String(i + 1).padStart(2, '0')}-${slug(RANKS[i]!)}`,
      name: `${RANKS[i]} of ${suit[0]!.toUpperCase()}${suit.slice(1)}`,
      arcana: 'minor',
      suit,
      number: i + 1,
      prompt,
    })),
  ),
];

// ---------------------------------------------------------------------------
// Draw IDs and the shuffle
// ---------------------------------------------------------------------------

const DRAW_ID = /^tarot-v1-[0-9a-f]{32}$/;
export const isDrawId = (s: string) => DRAW_ID.test(s);

/** The draw ID for 16 fresh random bytes from the operating system's CSPRNG. It is the whole shuffle seed. */
export const drawIdFromBytes = (bytes: Uint8Array) => `tarot-v${DECK_VERSION}-${Buffer.from(bytes).toString('hex')}`;

/** Unbiased integers in [0, n) from SHA-256(seed, counter). Same seed, same stream. */
function stream(seed: string) {
  let counter = 0;
  let block = Buffer.alloc(0);
  let pos = 0;
  const u32 = () => {
    if (pos + 4 > block.length) {
      block = createHash('sha256').update(seed).update(Buffer.from([counter >>> 24, counter >>> 16, counter >>> 8, counter].map((b) => b & 255))).digest();
      counter += 1;
      pos = 0;
    }
    const v = block.readUInt32BE(pos);
    pos += 4;
    return v;
  };
  return (n: number) => {
    const limit = Math.floor(0x1_0000_0000 / n) * n; // reject the biased tail
    let v = u32();
    while (v >= limit) v = u32();
    return v % n;
  };
}

/** Full deck order for a draw ID (Fisher-Yates over the stream). The first cards are the ones drawn. */
export function shuffled(drawId: string): Card[] {
  const next = stream(drawId);
  const cards = [...DECK];
  for (let i = cards.length - 1; i > 0; i--) {
    const j = next(i + 1);
    [cards[i], cards[j]] = [cards[j]!, cards[i]!];
  }
  return cards;
}
