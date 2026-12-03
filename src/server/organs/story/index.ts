import { createHash } from 'node:crypto';
import { z } from 'zod';
import { OrganFailure, type Organ } from '../../../shared/contracts';
import { FRAMES, REFLECTION, VALUES, WHO, type Frame, type Opt, type Value } from './frames';

/**
 * story.dilemma: a short branching dilemma built from a seed (a theme, an
 * artwork title, a dream motif). Local and deterministic: the seed picks the
 * frame, the companion and the setting; the choice path picks every step after
 * that. Nothing is stored here. The state is `seed` + `path` (the index of the
 * choice taken at each step), so the caller asks for the next step by sending
 * the path from a choice back. Text is original (frames.ts). A fictional act in
 * the story is a game choice and is labelled so.
 */

const STEPS = 3;
const NOTICE = 'This is a story. Every choice in it is a game choice, not advice and not an act in the world.';

const Args = z.object({
  seed: z.string().trim().min(1).max(200).describe('What the story is about: a theme, an artwork title, a dream motif'),
  seedOrigin: z.enum(['fictional', 'owner', 'public']).default('owner').describe('Where the seed text came from'),
  path: z
    .array(z.number().int().min(0).max(2))
    .max(STEPS)
    .default([])
    .describe('Choices taken so far: the index of each chosen option, in order. Empty starts the story. Take it from a choice\'s own path.'),
});

const Choice = z.object({
  index: z.number().int(),
  label: z.string(),
  value: z.enum(VALUES),
  /** Send this as `path` to take the choice. */
  path: z.array(z.number().int()),
});

const Content = z.object({
  fiction: z.literal(true),
  notice: z.string(),
  /** The seed as given, so a renderer can send it back with a choice's path. */
  seed: z.string(),
  fingerprint: z.string(),
  title: z.string(),
  stepId: z.string(),
  stepNumber: z.number().int(),
  totalSteps: z.number().int(),
  path: z.array(z.number().int()),
  text: z.string(),
  choices: z.array(Choice),
  ending: z
    .object({ title: z.string(), values: z.array(z.enum(VALUES)), dominantValue: z.enum(VALUES), reflection: z.string(), openQuestion: z.string() })
    .optional(),
});

const digest = (seed: string) => createHash('sha256').update(seed.toLowerCase().replace(/\s+/g, ' ')).digest();

/** Words to show for the seed: one line, no quote marks, at most 60 characters. */
function subjectOf(seed: string): string {
  const one = (seed.split(/\r?\n/)[0] ?? '').replace(/["“”‘’`<>]/g, '').replace(/\s+/g, ' ').trim();
  if (one.length <= 60) return one || 'the unnamed thing';
  const cut = one.slice(0, 60);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 20))}…`;
}

/** What the seed decides: the frame and its slot values. Same seed, same answer. */
function setup(seed: string) {
  const d = digest(seed);
  const frame = FRAMES[d[0]! % FRAMES.length]!;
  const slots = { s: `“${subjectOf(seed)}”`, who: WHO[d[1]! % WHO.length]!, place: frame.places[d[2]! % frame.places.length]! };
  return { frame, slots, fingerprint: d.toString('hex').slice(0, 10) };
}

type Slots = ReturnType<typeof setup>['slots'];
const fill = (t: string, s: Slots) => t.replace(/\{(s|who|place)\}/g, (_, k: keyof Slots) => s[k]);

/**
 * The options offered at a step. The first choice decides which two of the three
 * middle options come at step 2 (the other two are never offered after it), and
 * which two of the three closing options come at step 3. The second choice shapes
 * the story text and the look back, not the options.
 */
function offered(frame: Frame, path: number[]): Opt[] {
  if (path.length === 0) return frame.first;
  const i = path[0]!;
  if (path.length === 1) return [frame.second[(i + 1) % 3]!, frame.second[(i + 2) % 3]!];
  return [frame.last[i]!, frame.last[(i + 1) % 3]!];
}

/** The options a path has taken, in order. Throws OrganFailure when a number is not offered. */
function taken(frame: Frame, path: number[]): Opt[] {
  const out: Opt[] = [];
  path.forEach((n, step) => {
    const options = offered(frame, path.slice(0, step));
    const opt = options[n];
    if (!opt) {
      throw new OrganFailure({
        state: 'invalid_arguments',
        message: `Choice ${n} is not offered at step ${step + 1}. That step has ${options.length} choices, numbered 0 to ${options.length - 1}.`,
        nextStep: 'Use the path from one of the choices in the last reply.',
      });
    }
    out.push(opt);
  });
  return out;
}

function dominant(values: Value[]): Value {
  const count = (v: Value) => values.filter((x) => x === v).length;
  const best = Math.max(...values.map(count));
  // Ties go to the last choice: it is the one the person made knowing the most.
  return [...values].reverse().find((v) => count(v) === best)!;
}

const story: Organ<z.infer<typeof Args>, z.infer<typeof Content>> = {
  name: 'story.dilemma',
  title: 'Branching dilemma',
  description:
    'Tell a short original dilemma story from a seed. Each step gives 2 or 3 choices; send a choice\'s path back to continue. The same seed and path always give the same step; another seed or another choice gives a different one. Choices are game choices in a story.',
  effect: 'compute',
  args: Args,
  result: Content,
  allowedTargets: [],
  requiredGrants: [],
  dataClasses: [],
  timeoutMs: 2000,
  artifactKinds: ['story'],
  connection: () => ({ state: 'ready' }),

  async run({ seed, seedOrigin, path }, ctx) {
    const { frame, slots, fingerprint } = setup(seed);
    const chosen = taken(frame, path);
    const f = (t: string) => fill(t, slots);
    const title = f(frame.title);
    const last = chosen[chosen.length - 1];
    const lead = last ? `${f(last.outcome)} ` : '';
    const done = path.length === STEPS;

    let text: string;
    /** The story itself, without the choice list and the notice: the renderer shows those its own way. */
    let narrative: string;
    let choices: z.infer<typeof Choice>[] = [];
    let ending: z.infer<typeof Content>['ending'];
    if (!done) {
      const prompt = f(frame.prompts[path.length]!);
      const body = path.length === 0 ? `${f(frame.setup)} ${prompt}` : `${lead}${prompt}`;
      narrative = body;
      choices = offered(frame, path).map((o, index) => ({ index, label: f(o.label), value: o.value, path: [...path, index] }));
      text = [`${title}. Step ${path.length + 1} of ${STEPS}.`, body, ...choices.map((c) => `Game choice ${c.index + 1}: ${c.label}`), NOTICE].join('\n\n');
    } else {
      const values = chosen.map((o) => o.value);
      const top = dominant(values);
      const endTitle = last!.end!;
      ending = { title: endTitle, values, dominantValue: top, reflection: REFLECTION[top], openQuestion: f(frame.open) };
      narrative = [`${lead}Ending: ${endTitle}.`, `Looking back, your choices leaned toward ${values.join(', then ')}. ${ending.reflection} ${ending.openQuestion}`].join('\n\n');
      text = [
        `${title}. The end.`,
        `${lead}Ending: ${endTitle}.`,
        `Looking back, your choices leaned toward ${values.join(', then ')}. ${ending.reflection} ${ending.openQuestion}`,
        NOTICE,
      ].join('\n\n');
    }

    const at = ctx.now().toISOString();
    const provenance = {
      source: { name: 'Frankenstein story generator', upstreamId: fingerprint },
      retrievedAt: at,
      asOf: at,
      rights: { status: 'original' as const, credit: 'Original story text written for Frankenstein. No third-party text.' },
      // Only the owner's own words are personal; a fictional or public seed is not.
      sensitivity: seedOrigin === 'owner' ? ('personal' as const) : ('public' as const),
      dataOrigin: seedOrigin,
      execution: 'local' as const,
      note: 'Generated locally from the seed and the choices made. A story, and every choice in it a game choice.',
    };
    const stepId = done ? 'ending' : `step-${path.length + 1}`;
    /** The node reached after the first `n` choices of this path. */
    const nodeIdOf = (n: number) => `${fingerprint}-${path.slice(0, n).join('') || 'start'}`;
    return {
      content: { fiction: true as const, notice: NOTICE, seed, fingerprint, title, stepId, stepNumber: Math.min(path.length + 1, STEPS), totalSteps: STEPS, path, text, choices, ending },
      artifacts: [
        {
          id: nodeIdOf(path.length),
          kind: 'story' as const,
          title: done ? `${title}: ${ending!.title}` : title,
          // The seed is the story's id: seed + path is all that is needed to ask for any step again. The renderer shows text as text, never as markup.
          payload: {
            storyId: seed,
            nodeId: nodeIdOf(path.length),
            text: narrative,
            choices: choices.map((c) => ({ id: String(c.index), label: c.label })),
            path: path.map((n, i) => ({ nodeId: nodeIdOf(i), choiceId: String(n) })),
            ending: done,
          },
          provenance,
        },
      ],
      provenance,
    };
  },
};

export default story;
