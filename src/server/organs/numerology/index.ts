import { z } from 'zod';
import { OrganFailure, type Artifact, type Organ } from '../../../shared/contracts';
import { SYMBOLIC_LABEL, dataOriginArg, symbolicProvenance } from '../astrology/symbolic';

/**
 * numerology.reduce: a date or a name turned into one digit from 1 to 9 by a
 * named convention, with every step shown so the person can check the sum.
 * Arithmetic only. What the digit "means" is a question put to the person.
 */

const DATE_CONVENTION = 'digit-sum-1-9';
const NAME_CONVENTION = 'pythagorean-1-9';
const CONVENTION_NOTE =
  'Digit-sum conventions: add the digits, then add the digits of the result, until one digit from 1 to 9 is left. ' +
  'Master numbers (11, 22, 33) are not kept: they reduce like any other number. ' +
  `For names (${NAME_CONVENTION}) A to Z are numbered 1 to 9 in turn (A=1 ... I=9, J=1 ... R=9, S=1 ... Z=8); accents are dropped and anything that is not a letter A to Z is ignored.`;

/** One short question per digit, in this project's own words. */
const PROMPTS = [
  'Where in your life are you starting something, or standing on your own?',
  'Whom do you pair with, and where do you weigh two sides?',
  'What do you want to say or make, and who might hear it?',
  'What are you building, and what steadies it?',
  'What would change look like if you chose it?',
  'Whom or what do you look after, and who looks after you?',
  'What are you studying or turning over quietly?',
  'What do you want to be able to do, and what does it cost?',
  'What are you finishing, and what would you let go of?',
];

const Args = z
  .object({
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD')
      .refine((s) => {
        const [y, m, d] = s.split('-').map(Number) as [number, number, number];
        // Date.UTC maps years 0 to 99 to 1900 to 1999, so set the year after building the date.
        const t = new Date(0);
        t.setUTCFullYear(y, m - 1, d);
        return y >= 1 && t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
      }, 'not a real calendar date')
      .optional()
      .describe('A calendar date, YYYY-MM-DD. Its eight digits are added.'),
    name: z.string().trim().min(1).max(120).optional().describe('A name or phrase. Its letters are numbered and added.'),
    dataOrigin: dataOriginArg,
  })
  .refine((a) => a.date !== undefined || a.name !== undefined, { message: 'give a date, a name or both', path: ['date'] });

const Reading = z.object({
  subject: z.enum(['date', 'name']),
  input: z.string(),
  convention: z.string(),
  /** Each line is one step of the sum, in order. */
  steps: z.array(z.string()),
  total: z.number().int(),
  reduced: z.number().int().min(1).max(9),
  prompt: z.string(),
  ignored: z.string().optional(),
});

const Content = z.object({
  symbolic: z.literal(true),
  label: z.string(),
  conventionNote: z.string(),
  readings: z.array(Reading),
  invitation: z.string(),
  summary: z.string(),
});
type Reading = z.infer<typeof Reading>;

const digitSum = (n: number) => [...String(n)].reduce((a, d) => a + Number(d), 0);

/** Steps from a first total down to one digit, e.g. ["16 -> 1 + 6 = 7"]. Empty when the total is already one digit. */
function reductionSteps(total: number): { steps: string[]; reduced: number } {
  const steps: string[] = [];
  let n = total;
  while (n > 9) {
    const next = digitSum(n);
    steps.push(`${[...String(n)].join(' + ')} = ${next}`);
    n = next;
  }
  return { steps, reduced: n };
}

function dateReading(date: string): Reading {
  const digits = [...date.replaceAll('-', '')].map(Number);
  const total = digits.reduce((a, b) => a + b, 0);
  const r = reductionSteps(total);
  return {
    subject: 'date',
    input: date,
    convention: DATE_CONVENTION,
    steps: [`${date}: ${digits.join(' + ')} = ${total}`, ...r.steps],
    total,
    reduced: r.reduced,
    prompt: PROMPTS[r.reduced - 1]!,
  };
}

function nameReading(name: string): Reading {
  const letters = name.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();
  const words = letters.split(/[^A-Z]+/).filter(Boolean);
  if (words.length === 0) {
    throw new OrganFailure({
      state: 'invalid_arguments',
      message: 'The name has no letters from A to Z, so the Pythagorean table cannot number it.',
      nextStep: 'Give a name written with the Latin alphabet, or use a date instead.',
    });
  }
  const value = (ch: string) => ((ch.charCodeAt(0) - 65) % 9) + 1;
  const wordSteps = words.map((w) => {
    const vs = [...w].map(value);
    return { w, sum: vs.reduce((a, b) => a + b, 0), vs };
  });
  const total = wordSteps.reduce((a, w) => a + w.sum, 0);
  const r = reductionSteps(total);
  const ignored = [...new Set([...letters].filter((ch) => !/[A-Z\s]/.test(ch)))].join(' ');
  return {
    subject: 'name',
    input: name,
    convention: NAME_CONVENTION,
    steps: [
      ...wordSteps.map((w) => `${w.w}: ${[...w.w].map((ch, i) => `${ch}=${w.vs[i]}`).join(' ')} -> ${w.vs.join(' + ')} = ${w.sum}`),
      ...(wordSteps.length > 1 ? [`all words: ${wordSteps.map((w) => w.sum).join(' + ')} = ${total}`] : []),
      ...r.steps,
    ],
    total,
    reduced: r.reduced,
    prompt: PROMPTS[r.reduced - 1]!,
    ...(ignored ? { ignored: `Ignored: ${ignored}` } : {}),
  };
}

const numerology: Organ<z.infer<typeof Args>, z.infer<typeof Content>> = {
  name: 'numerology.reduce',
  title: 'Numerology digit sum',
  description:
    'Symbolic: reduce a date (digit-sum-1-9) or a name (pythagorean-1-9) to one digit from 1 to 9, showing every step. The digit is a prompt to reflect on, not scientific evidence and not a prediction.',
  effect: 'compute',
  args: Args,
  result: Content,
  allowedTargets: [],
  requiredGrants: [],
  dataClasses: [],
  timeoutMs: 1000,
  artifactKinds: ['text'],
  connection: () => ({ state: 'ready' }),

  async run(args, ctx) {
    const readings = [...(args.date ? [dateReading(args.date)] : []), ...(args.name ? [nameReading(args.name)] : [])];
    const invitation = 'A digit is only a label for a sum. Does it say anything to you, or would you rather leave it as arithmetic?';
    const summary = [
      SYMBOLIC_LABEL,
      ...readings.map((r) => `${r.subject === 'date' ? 'Date' : 'Name'} "${r.input}" (${r.convention}): ${r.steps.join('; ')}. Reduces to ${r.reduced}. ${r.prompt}${r.ignored ? ` ${r.ignored}.` : ''}`),
      CONVENTION_NOTE,
      invitation,
    ].join(' ');
    const body = [
      `_${SYMBOLIC_LABEL}_`,
      ...readings.map(
        (r) =>
          `**${r.subject === 'date' ? 'Date' : 'Name'}: ${r.input}** (convention \`${r.convention}\`)\n\n${r.steps.map((s) => `- ${s}`).join('\n')}\n\nReduces to **${r.reduced}**. ${r.prompt}${r.ignored ? ` _${r.ignored}._` : ''}`,
      ),
      CONVENTION_NOTE,
      invitation,
    ].join('\n\n');

    const provenance = symbolicProvenance(ctx, {
      source: { name: 'Frankenstein numerology.reduce', upstreamId: readings.map((r) => r.convention).join('+') },
      asOf: ctx.now().toISOString(),
      dataOrigin: args.dataOrigin,
      rights: { status: 'original', credit: 'Arithmetic and prompts written for Frankenstein.' },
      note: `Convention: ${readings.map((r) => r.convention).join(', ')}.`,
    });
    const artifact: Artifact = {
      id: 'numerology-reduce',
      kind: 'text',
      title: `Digit sum: ${readings.map((r) => `${r.input} → ${r.reduced}`).join('; ')} (symbolic)`,
      payload: { format: 'markdown', body },
      provenance,
    };
    return {
      content: { symbolic: true as const, label: SYMBOLIC_LABEL, conventionNote: CONVENTION_NOTE, readings, invitation, summary },
      artifacts: [artifact],
      provenance,
    };
  },
};

export default numerology;
