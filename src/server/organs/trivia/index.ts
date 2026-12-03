import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { OrganFailure, type Organ, type OrganContext, type Provenance } from '../../../shared/contracts';
import { decodeEntities } from './entities';

/**
 * trivia.ask and trivia.check: questions from the Open Trivia Database
 * (opentdb.com, no key, CC BY-SA 4.0), and the answer check as a second call.
 *
 * The first call never carries the answer in the clear. It returns a sealed
 * token (AES-256-GCM, a key made when the server starts) that holds the right
 * answer and the choices; trivia.check opens it. That keeps the answer from the
 * model and the page until the person has chosen, and needs no stored state.
 * shortcut: the key lives in memory, so a token stops working when the server
 * restarts (check says so and asks for a new question); keep a key in config if
 * trivia must survive restarts.
 * OpenTDB allows one request per 5 seconds per IP: this organ keeps to that,
 * and falls back to its last dated answer for the same filters.
 */

const API = 'https://opentdb.com/api.php';
const MIN_GAP_MS = 5000;
const LIVE_TIMEOUT_MS = 7000;
/** Questions fetched per request (the service allows up to 50); the ones not shown stay in the cache pool. */
const POOL_SIZE = 5;
const LICENSE_URL = 'https://creativecommons.org/licenses/by-sa/4.0/';
const CREDIT = 'Question from the Open Trivia Database (opentdb.com), licensed CC BY-SA 4.0.';

/** Open Trivia DB category list (https://opentdb.com/api_category.php, recorded 2026-12-03). */
export const CATEGORIES: Record<number, string> = {
  9: 'General Knowledge', 10: 'Entertainment: Books', 11: 'Entertainment: Film', 12: 'Entertainment: Music', 13: 'Entertainment: Musicals & Theatres',
  14: 'Entertainment: Television', 15: 'Entertainment: Video Games', 16: 'Entertainment: Board Games', 17: 'Science & Nature', 18: 'Science: Computers',
  19: 'Science: Mathematics', 20: 'Mythology', 21: 'Sports', 22: 'Geography', 23: 'History', 24: 'Politics', 25: 'Art', 26: 'Celebrities', 27: 'Animals',
  28: 'Vehicles', 29: 'Entertainment: Comics', 30: 'Science: Gadgets', 31: 'Entertainment: Japanese Anime & Manga', 32: 'Entertainment: Cartoon & Animations',
};

/** A category from a number, a full name, the part after the colon, or a unique piece of a name. */
export function resolveCategory(input: string): number {
  const q = input.trim().toLowerCase();
  const entries = Object.entries(CATEGORIES).map(([id, name]) => ({ id: Number(id), name: name.toLowerCase() }));
  const found =
    entries.find((e) => String(e.id) === q) ??
    entries.find((e) => e.name === q) ??
    entries.find((e) => e.name.split(': ')[1] === q);
  if (found) return found.id;
  const partial = entries.filter((e) => e.name.includes(q));
  if (partial.length === 1) return partial[0]!.id;
  throw new OrganFailure({
    state: 'invalid_arguments',
    message: partial.length ? `"${input}" fits more than one category: ${partial.map((e) => CATEGORIES[e.id]).join('; ')}.` : `"${input}" is not a trivia category.`,
    nextStep: `Use one of: ${Object.values(CATEGORIES).join('; ')}.`,
  });
}

// --- sealed tokens ------------------------------------------------------------

const KEY = randomBytes(32);
const Sealed = z.object({ q: z.string(), a: z.string(), c: z.array(z.string()) });

function seal(v: z.infer<typeof Sealed>): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', KEY, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(v), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

function open(token: string): z.infer<typeof Sealed> | undefined {
  try {
    const raw = Buffer.from(token, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', KEY, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Sealed.parse(JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')));
  } catch {
    return undefined;
  }
}

// --- upstream -----------------------------------------------------------------

const Upstream = z.object({
  response_code: z.number().int(),
  results: z.array(
    z.object({
      type: z.enum(['multiple', 'boolean']),
      difficulty: z.enum(['easy', 'medium', 'hard']),
      category: z.string(),
      question: z.string(),
      correct_answer: z.string(),
      incorrect_answers: z.array(z.string()).min(1).max(3),
    }),
  ),
});

/** One decoded question as kept in the dated cache. The answer stays server-side. */
const Stored = z.object({
  question: z.string(), type: z.enum(['multiple', 'boolean']), difficulty: z.enum(['easy', 'medium', 'hard']), category: z.string(),
  correct: z.string(), choices: z.array(z.string()),
});
type Stored = z.infer<typeof Stored>;

/** The questions kept for one set of filters, with the time they were fetched and how many have been shown. */
const Pool = z.object({ questions: z.array(Stored), fetchedAt: z.string(), cursor: z.number().int().nonnegative() });

/** Made from the question text alone: an id built from the answer too could be matched against each choice. */
const idOf = (s: Pick<Stored, 'question'>) => createHash('sha256').update(s.question).digest('hex').slice(0, 12);

function decode(raw: z.infer<typeof Upstream>['results'][number]): Stored {
  const correct = decodeEntities(raw.correct_answer).trim();
  const wrong = raw.incorrect_answers.map((a) => decodeEntities(a).trim());
  const question = decodeEntities(raw.question).trim();
  // True/False keeps its order; four-way questions are put in a fixed order that does not reveal the answer.
  const choices =
    raw.type === 'boolean'
      ? ['True', 'False']
      : [correct, ...wrong].sort((a, b) => createHash('sha256').update(`${question}|${a}`).digest('hex').localeCompare(createHash('sha256').update(`${question}|${b}`).digest('hex')));
  return { question, type: raw.type, difficulty: raw.difficulty, category: decodeEntities(raw.category), correct, choices };
}

let lastLiveAt = 0;

async function fetchLive(url: string, ctx: OrganContext): Promise<Stored[]> {
  const gap = MIN_GAP_MS - (ctx.now().getTime() - lastLiveAt);
  if (gap > 0) throw new OrganFailure({ state: 'quota', message: 'Open Trivia DB allows one request every 5 seconds.', retryAfterMs: gap, nextStep: 'Ask again in a few seconds.' });
  lastLiveAt = ctx.now().getTime();
  const res = await ctx.fetch(url, { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(LIVE_TIMEOUT_MS)]), headers: { accept: 'application/json' } });
  if (res.status === 429) throw new OrganFailure({ state: 'quota', message: 'Open Trivia DB is rate limiting this server.', retryAfterMs: MIN_GAP_MS, nextStep: 'Ask again in a few seconds.' });
  if (!res.ok) throw new OrganFailure({ state: 'unavailable', message: `Open Trivia DB answered HTTP ${res.status}.` });
  const body = Upstream.safeParse(await res.json());
  if (!body.success) throw new OrganFailure({ state: 'invalid_result', message: 'Open Trivia DB sent a reply in a shape this organ does not know.' });
  switch (body.data.response_code) {
    case 0:
      return body.data.results.map(decode);
    case 1:
      throw new OrganFailure({ state: 'not_found', message: 'Open Trivia DB has no questions for that category, difficulty and type.', nextStep: 'Try another difficulty or leave the category out.' });
    case 5:
      throw new OrganFailure({ state: 'quota', message: 'Open Trivia DB is rate limiting this server.', retryAfterMs: MIN_GAP_MS, nextStep: 'Ask again in a few seconds.' });
    default:
      throw new OrganFailure({ state: 'unavailable', message: `Open Trivia DB answered with response code ${body.data.response_code}.` });
  }
}

const provenanceFor = (ctx: OrganContext, id: string, over: Partial<Provenance> = {}): Provenance => {
  const at = ctx.now().toISOString();
  return {
    source: { name: 'Open Trivia Database', url: 'https://opentdb.com', upstreamId: id },
    retrievedAt: at,
    asOf: at,
    rights: { status: 'licensed', license: 'CC-BY-SA-4.0', licenseUrl: LICENSE_URL, credit: CREDIT },
    sensitivity: 'public',
    dataOrigin: 'public',
    execution: 'live',
    ...over,
  };
};

const letter = (i: number) => String.fromCharCode(65 + i);

// --- trivia.ask ---------------------------------------------------------------

const AskArgs = z.object({
  category: z.string().trim().min(1).max(60).optional().describe('A category name or number, e.g. "Art", "music", 17. Leave out for any.'),
  difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
  type: z.enum(['multiple', 'boolean']).optional().describe('multiple: four choices. boolean: true or false.'),
  count: z.number().int().min(1).max(5).default(1),
});

const AskContent = z.object({
  questions: z.array(
    z.object({
      id: z.string(),
      category: z.string(),
      difficulty: z.string(),
      type: z.string(),
      question: z.string(),
      choices: z.array(z.string()),
      /** Pass to trivia.check with the person's answer. Holds the right answer, sealed. */
      token: z.string(),
    }),
  ),
  execution: z.enum(['live', 'cache']),
  note: z.string().optional(),
});

const ask: Organ<z.infer<typeof AskArgs>, z.infer<typeof AskContent>> = {
  name: 'trivia.ask',
  title: 'Trivia question',
  description: 'Ask a trivia question from the Open Trivia Database. The answer is not included: call trivia.check with the token and the person\'s answer.',
  effect: 'read',
  args: AskArgs,
  result: AskContent,
  allowedTargets: ['https://opentdb.com/api.php'],
  requiredGrants: [],
  dataClasses: ['public_query'],
  timeoutMs: 9000,
  artifactKinds: ['text'],
  connection: () => ({ state: 'ready', service: 'https://opentdb.com' }),

  async run({ category, difficulty, type, count }, ctx) {
    const cat = category === undefined ? undefined : resolveCategory(category);
    const params = new URLSearchParams({ amount: String(POOL_SIZE) });
    if (cat) params.set('category', String(cat));
    if (difficulty) params.set('difficulty', difficulty);
    if (type) params.set('type', type);
    const poolKey = `pool|${cat ?? 'any'}|${difficulty ?? 'any'}|${type ?? 'any'}`;

    let questions: Stored[];
    let execution: 'live' | 'cache' = 'live';
    let asOf: string | undefined;
    let note: string | undefined;
    try {
      if (process.env.FRANKENSTEIN_OFFLINE === '1') throw new Error('offline mode is on');
      // Ask for a full batch and keep the rest: the next ask can use an unseen question if the service says wait.
      const fetched = await fetchLive(`${API}?${params}`, ctx);
      questions = fetched.slice(0, count);
      const pool: z.infer<typeof Pool> = { questions: fetched, fetchedAt: ctx.now().toISOString(), cursor: questions.length };
      ctx.publicCache.put(poolKey, pool, fetched.map((q) => q.question).join(' '), provenanceFor(ctx, poolKey));
    } catch (err) {
      const why = err instanceof OrganFailure ? err.failure.message : (err as Error).message;
      const hit = ctx.publicCache.get<unknown>(poolKey);
      // A "no such questions" answer is final: older questions would not fit either.
      if (!hit || (err instanceof OrganFailure && err.failure.state === 'not_found')) {
        if (err instanceof OrganFailure) throw err;
        throw new OrganFailure({ state: 'unavailable', message: `Open Trivia DB could not be reached (${why}) and no earlier question for these filters is cached.`, nextStep: 'Try again in a moment.' });
      }
      // Serve the next questions not yet shown from this pool, and move the cursor on.
      const pool = Pool.parse(hit.value);
      const len = pool.questions.length;
      const n = Math.min(count, len);
      questions = Array.from({ length: n }, (_, k) => pool.questions[(pool.cursor + k) % len]!);
      const repeats = pool.cursor + n > len;
      ctx.publicCache.put(poolKey, { ...pool, cursor: pool.cursor + n }, pool.questions.map((q) => q.question).join(' '), provenanceFor(ctx, poolKey));
      execution = 'cache';
      asOf = pool.fetchedAt;
      note =
        `Open Trivia DB is unavailable (${why}). Showing questions cached on ${pool.fetchedAt.slice(0, 10)}.` +
        (repeats ? ' Every cached question for these filters has been shown, so some repeat.' : '');
    }

    const shown = questions.map((q) => {
      const id = idOf(q);
      return { stored: q, id, token: seal({ q: id, a: q.correct, c: q.choices }) };
    });
    const over: Partial<Provenance> = execution === 'cache' ? { execution: 'cache', asOf, note } : {};
    return {
      content: {
        questions: shown.map(({ stored: q, id, token }) => ({ id, category: q.category, difficulty: q.difficulty, type: q.type, question: q.question, choices: q.choices, token })),
        execution,
        note,
      },
      artifacts: shown.map(({ stored: q, id }) => ({
        id: `trivia-${id}`,
        kind: 'text' as const,
        title: `Trivia: ${q.category}`,
        payload: {
          format: 'plain' as const,
          body: [`${q.category}, ${q.difficulty}.`, q.question, q.choices.map((c, i) => `${letter(i)}. ${c}`).join('\n'), CREDIT].join('\n\n'),
        },
        provenance: provenanceFor(ctx, id, over),
      })),
      provenance: provenanceFor(ctx, 'trivia.ask', over),
    };
  },
};

// --- trivia.check -------------------------------------------------------------

const CheckArgs = z.object({
  token: z.string().trim().min(20).max(2000).describe('The token from trivia.ask'),
  answer: z.string().trim().min(1).max(300).describe('What the person chose: the choice text, or its letter (A, B, C, D). Never a guess made to see the answer.'),
});

const CheckContent = z.object({ questionId: z.string(), correct: z.boolean(), yourAnswer: z.string(), correctAnswer: z.string() });

const check: Organ<z.infer<typeof CheckArgs>, z.infer<typeof CheckContent>> = {
  name: 'trivia.check',
  title: 'Trivia answer check',
  description:
    'Check the answer the PERSON chose for a question from trivia.ask, and reveal the right one. Call it only with the person\'s own pick, after they have made it. This is a convention, not a guard: any valid choice returns the answer, so calling it with a guess to peek spoils the game.',
  effect: 'compute',
  args: CheckArgs,
  result: CheckContent,
  allowedTargets: [],
  requiredGrants: [],
  dataClasses: [],
  timeoutMs: 2000,
  artifactKinds: ['text'],
  connection: () => ({ state: 'ready' }),

  async run({ token, answer }, ctx) {
    const sealed = open(token);
    if (!sealed) {
      throw new OrganFailure({
        state: 'not_found',
        message: 'That question token is not one this server issued, or the server restarted since.',
        nextStep: 'Ask a new question with trivia.ask.',
      });
    }
    // The text of a choice wins over a letter, so a choice that is itself "B" can still be picked.
    const byText = sealed.c.find((c) => c.toLowerCase() === answer.toLowerCase());
    const yourAnswer = byText ?? (/^[A-Za-z]$/.test(answer) ? sealed.c[answer.toUpperCase().charCodeAt(0) - 65] : undefined);
    if (!yourAnswer) {
      throw new OrganFailure({ state: 'invalid_arguments', message: `"${answer}" is not one of the choices.`, nextStep: `Choose one of: ${sealed.c.join('; ')}.` });
    }
    const correct = yourAnswer === sealed.a;
    const provenance = provenanceFor(ctx, sealed.q, { execution: 'local', note: 'Checked locally against the answer sealed in the question token.' });
    return {
      content: { questionId: sealed.q, correct, yourAnswer, correctAnswer: sealed.a },
      artifacts: [
        {
          id: `trivia-${sealed.q}-answer`,
          kind: 'text' as const,
          title: correct ? 'Trivia: correct' : 'Trivia: not quite',
          payload: { format: 'plain' as const, body: `${correct ? 'Correct.' : `Not quite. You chose ${yourAnswer}.`} The answer is ${sealed.a}.\n\n${CREDIT}` },
          provenance,
        },
      ],
      provenance,
    };
  },
};

export default [ask, check] as Organ<any, any>[];
