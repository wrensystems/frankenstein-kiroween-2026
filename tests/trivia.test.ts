import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { execute } from '../src/server/executor';
import { discoverOrgans } from '../src/server/registry';
import { openStore } from '../src/server/store';
import { decodeEntities } from '../src/server/organs/trivia/entities';
import { resolveCategory } from '../src/server/organs/trivia';
import { host } from './helpers/recorded';

const rec = (name: string) => JSON.parse(readFileSync(new URL(`./recorded/opentdb/${name}.json`, import.meta.url), 'utf8')) as {
  retrievedAt: string; httpStatus: number; request: string; response: { response_code: number; results?: { question: string; correct_answer: string }[] };
};
const art = rec('art-medium');
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Recorded transport: serves one named recording and remembers every URL asked for. */
function transport(name: string) {
  const r = rec(name);
  const asked: string[] = [];
  const fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.host !== 'opentdb.com') throw new TypeError(`no recording for ${url.host}`);
    asked.push(url.toString());
    return json(r.response, r.httpStatus);
  }) as typeof globalThis.fetch;
  return { fetch, asked };
}

// Each test runs five minutes after the last, so the organ's own 5-second spacing never trips by accident.
let clock = Date.parse('2026-12-03T21:00:00.000Z');
beforeEach(() => {
  clock += 300_000;
});

function setup(name: string, store = openStore(':memory:')) {
  const t = transport(name);
  const deps = { registry: discoverOrgans(), store, now: () => new Date(clock), fetch: t.fetch };
  const call = (capability: string, args: unknown) => execute(deps, { capability, args }, host(new Date(clock)));
  return { ...t, call, store, deps };
}
async function ok(p: ReturnType<typeof execute>) {
  const out = await p;
  if (!out.ok) throw new Error(`${out.failure.state}: ${out.failure.message}`);
  return out.result;
}
type Q = { id: string; question: string; choices: string[]; token: string; category: string };

describe('trivia.ask', () => {
  it('asks Open Trivia DB for the category and difficulty, decodes entities and credits CC BY-SA 4.0', async () => {
    const s = setup('art-medium');
    const r = await ok(s.call('trivia.ask', { category: 'art', difficulty: 'medium', type: 'multiple', count: 3 }));
    const url = new URL(s.asked[0]!);
    expect(Object.fromEntries(url.searchParams)).toEqual({ amount: '3', category: '25', difficulty: 'medium', type: 'multiple' });
    const qs = (r.content as { questions: Q[] }).questions;
    expect(qs).toHaveLength(3);
    expect(qs[0]!.question).toContain("Mondrian's"); // &#039; in the recording
    expect(qs[1]!.question).toContain('"Last Supper"'); // &quot;
    expect(JSON.stringify(r)).not.toMatch(/&#0?39;|&quot;|&amp;/);
    expect(r.provenance).toMatchObject({
      execution: 'live', dataOrigin: 'public', source: { name: 'Open Trivia Database', url: 'https://opentdb.com' },
      rights: { status: 'licensed', license: 'CC-BY-SA-4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/' },
    });
    expect(r.artifacts[0]!.provenance.rights.credit).toMatch(/Open Trivia Database.*CC BY-SA 4\.0/);
    expect(JSON.stringify(r.artifacts[0]!.payload)).toMatch(/CC BY-SA 4\.0/);
  });

  it('does not reveal the answer: it is in neither the content nor the artifact, only sealed in the token', async () => {
    const s = setup('art-medium');
    const r = await ok(s.call('trivia.ask', { category: 'art', count: 3 }));
    const q = (r.content as { questions: Q[] }).questions.find((x) => x.question.includes('Guernica'))!;
    expect(Object.keys(q).sort()).toEqual(['category', 'choices', 'difficulty', 'id', 'question', 'token', 'type']);
    expect(q.token).not.toContain('Picasso');
    expect(Buffer.from(q.token, 'base64url').toString('utf8')).not.toContain('Picasso');
    expect(q.choices).toContain('Pablo Picasso');
    // The order of the choices does not put the right one first for every question.
    const all = (r.content as { questions: Q[] }).questions;
    const right = ['Green', 'Red and Blue', 'Pablo Picasso'];
    expect(all.map((x, i) => x.choices.indexOf(right[i]!))).not.toEqual([0, 0, 0]);
  });

  it('gives the same choice order for the same question, and different questions differ', async () => {
    const a = (await ok(setup('art-medium').call('trivia.ask', { category: 'art', count: 3 }))).content as { questions: Q[] };
    clock += 10_000;
    const b = (await ok(setup('art-medium').call('trivia.ask', { category: 'art', count: 3 }))).content as { questions: Q[] };
    expect(a.questions.map((q) => q.choices)).toEqual(b.questions.map((q) => q.choices));
    expect(new Set(a.questions.map((q) => q.id)).size).toBe(3);
  });

  it('says plainly when there are no questions for the filters', async () => {
    const out = await setup('no-results').call('trivia.ask', { category: 'Musicals', difficulty: 'hard', type: 'boolean', count: 5 });
    expect(out).toMatchObject({ ok: false, failure: { state: 'not_found' } });
  });

  it('names the wait when rate limited and nothing is cached', async () => {
    const out = await setup('rate-limited').call('trivia.ask', { count: 1 });
    expect(out).toMatchObject({ ok: false, failure: { state: 'quota', retryAfterMs: 5000 } });
  });

  it('serves the last dated questions for the same filters when the service limits the call, labelled cache', async () => {
    const store = openStore(':memory:');
    await ok(setup('art-medium', store).call('trivia.ask', { category: 'art', difficulty: 'medium', type: 'multiple', count: 3 }));
    clock += 60_000;
    const r = await ok(setup('rate-limited', store).call('trivia.ask', { category: 'art', difficulty: 'medium', type: 'multiple', count: 2 }));
    expect(r.provenance.execution).toBe('cache');
    expect(r.provenance.asOf).toMatch(/^\d{4}-\d{2}-\d{2}T/); // when the earlier answer was stored
    expect(r.provenance.note).toMatch(/Open Trivia DB is unavailable.*cached on \d{4}-\d{2}-\d{2}/);
    expect((r.content as { questions: Q[] }).questions).toHaveLength(2);
  });

  it('keeps to one request per five seconds by itself', async () => {
    const s = setup('art-medium');
    await ok(s.call('trivia.ask', { category: 'art', count: 1 }));
    clock += 2000;
    const second = await s.call('trivia.ask', { category: 'music', count: 1 });
    expect(s.asked).toHaveLength(1);
    expect(second).toMatchObject({ ok: false, failure: { state: 'quota', retryAfterMs: 3000 } });
  });

  it('refuses an unknown or ambiguous category and lists the real ones', async () => {
    const s = setup('art-medium');
    const out = await s.call('trivia.ask', { category: 'science' });
    expect(out).toMatchObject({ ok: false, failure: { state: 'invalid_arguments' } });
    expect(out.ok === false && out.failure.message).toMatch(/Science & Nature/);
    expect(s.asked).toHaveLength(0);
  });
});

describe('trivia.check', () => {
  async function asked() {
    const s = setup('art-medium');
    const r = await ok(s.call('trivia.ask', { category: 'art', count: 3 }));
    const q = (r.content as { questions: Q[] }).questions.find((x) => x.question.includes('Guernica'))!;
    return { s, q };
  }

  it('confirms the right answer', async () => {
    const { s, q } = await asked();
    const r = await ok(s.call('trivia.check', { token: q.token, answer: 'pablo picasso' }));
    expect(r.content).toMatchObject({ correct: true, correctAnswer: 'Pablo Picasso', questionId: q.id });
    expect(r.provenance).toMatchObject({ execution: 'local', rights: { license: 'CC-BY-SA-4.0' } });
  });

  it('reveals the answer after a wrong one, and accepts a choice letter', async () => {
    const { s, q } = await asked();
    const wrong = q.choices.find((c) => c !== 'Pablo Picasso')!;
    const r = await ok(s.call('trivia.check', { token: q.token, answer: wrong }));
    expect(r.content).toMatchObject({ correct: false, yourAnswer: wrong, correctAnswer: 'Pablo Picasso' });
    const letter = String.fromCharCode(65 + q.choices.indexOf('Pablo Picasso'));
    expect((await ok(s.call('trivia.check', { token: q.token, answer: letter }))).content).toMatchObject({ correct: true });
  });

  it('asks for a new question when the token is not ours, and rejects a non-choice', async () => {
    const { s, q } = await asked();
    const forged = await s.call('trivia.check', { token: `${q.token.slice(0, -4)}AAAA`, answer: 'A' });
    expect(forged).toMatchObject({ ok: false, failure: { state: 'not_found', nextStep: expect.stringMatching(/trivia\.ask/) } });
    const notAChoice = await s.call('trivia.check', { token: q.token, answer: 'Salvador Dali' });
    expect(notAChoice).toMatchObject({ ok: false, failure: { state: 'invalid_arguments' } });
  });
});

describe('entities and categories', () => {
  it('decodes numeric, named and Latin-1 entities once, and leaves unknown names alone', () => {
    expect(decodeEntities('Mondrian&#039;s &quot;Boogie&quot; &amp; caf&eacute; &Uuml;ber &#x27;x&#x27; &hellip; &ldquo;q&rdquo; &yuml; &bogus; &#0;')).toBe(
      'Mondrian\'s "Boogie" & café Über \'x\' … \u201cq\u201d ÿ &bogus; &#0;',
    );
    expect(decodeEntities('&amp;lt;')).toBe('&lt;');
  });

  it('resolves a category by number, name, short name or a unique piece', () => {
    expect(resolveCategory('25')).toBe(25);
    expect(resolveCategory('Art')).toBe(25);
    expect(resolveCategory('music')).toBe(12);
    expect(resolveCategory('mythology')).toBe(20);
    expect(resolveCategory('anime')).toBe(31);
    expect(() => resolveCategory('entertainment')).toThrow(/more than one/);
    expect(() => resolveCategory('cooking')).toThrow(/not a trivia category/);
  });
});
