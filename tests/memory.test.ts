import { describe, expect, it } from 'vitest';
import { RetrievalResult, ClaimDetail, ClaimRecord } from '../src/shared/contracts';
import { buildApp } from '../src/server/app';
import { fixtureProvider } from '../src/server/inference/fixture';
import { createRecall, proposeClaim, seed } from '../src/server/memory';
import { discoverOrgans } from '../src/server/registry';
import { seedHabitats } from '../src/server/seed';
import { openStore } from '../src/server/store';
import { recordedFetch } from './helpers/recorded';

const AT = '2026-12-03T12:00:00.000Z';
const IDA = 'hab_marrow_lane';
const TOMAS = 'hab_tidewater';

function world() {
  const store = openStore(':memory:', () => new Date(AT));
  seedHabitats(store);
  const recall = createRecall(store, () => new Date(AT));
  return { store, recall, ask: (habitat: string, text: string, more: object = {}) => RetrievalResult.parse(recall.retrieve(habitat, { text, at: AT, ...more }) as unknown) };
}
const texts = (r: RetrievalResult) => r.claims.map((c) => c.claim.text);

describe('memory: a correction wins in a fresh session, and forget removes it', () => {
  it('returns the corrected claim with a why that cites the correction and the superseded claim', async () => {
    const store = openStore(':memory:');
    // A habitat with no seeded history, so only what this test says can come back.
    const blank = 'hab_blank';
    store.upsertHabitat({ id: blank, name: 'Blank (fictional)', dataOrigin: 'fictional', city: 'Halifax', zone: 'America/Halifax', description: 'Empty synthetic habitat.' });
    const app = await buildApp({ services: { store, registry: discoverOrgans(), provider: fixtureProvider, defaultHabitatId: blank, now: () => new Date(), fetch: recordedFetch } });
    const session = async () => String((await app.inject({ method: 'GET', url: '/api/session' })).headers['set-cookie']).split(';')[0]!;
    const post = (cookie: string, url: string, payload: unknown) => app.inject({ method: 'POST', url, headers: { cookie, 'content-type': 'application/json' }, payload: JSON.stringify(payload) });

    // Session one: an old preference, then an explicit correction.
    const one = await session();
    const saved = await post(one, '/api/memory/claims', {
      text: 'I take my tea with milk and sugar',
      source: { kind: 'turn_message', id: 'msg_1' },
      author: { kind: 'person', id: 'ignored' },
      observationClass: 'user_report',
      domain: 'food',
      dataOrigin: 'fictional',
      consentFutureUse: true,
    });
    expect(saved.statusCode).toBe(201);
    const old = ClaimRecord.parse(saved.json());
    const corrected = await post(one, `/api/memory/claims/${old.id}/actions`, { action: 'correct', text: 'I stopped milk and sugar; I drink my tea black now' });
    const fix = ClaimDetail.parse(corrected.json());
    expect(fix.claim.observationClass).toBe('user_report');
    expect(fix.links.map((l) => l.kind)).toEqual(['supersedes']);

    // Session two (a fresh session and turn): the corrected claim comes back, the old one does not.
    const two = await session();
    expect(two).not.toBe(one);
    const res = RetrievalResult.parse((await post(two, '/api/memory/recall', { text: 'How do I take my tea?' })).json());
    expect(res.claims.map((c) => c.claim.id)).toEqual([fix.claim.id]);
    expect(res.withheld).toContainEqual({ claimId: old.id, reason: 'superseded' });
    expect(res.claims[0]!.why).toMatchObject({ reason: 'correction', via: { claimId: old.id, link: 'supersedes' } });
    expect(res.claims[0]!.why.explanation).toContain('milk and sugar');
    expect(res.claims[0]!.why.explanation).toContain('You corrected this');

    // The inspect route answers "why" for the same words, and a model-guess cannot be saved as the person's own.
    const inspected = (await app.inject({ method: 'GET', url: `/api/memory/claims/${fix.claim.id}?q=tea`, headers: { cookie: two } })).json() as { why: { reason: string } };
    expect(inspected.why.reason).toBe('correction');
    const guess = await post(two, '/api/memory/claims', { ...(saved.json() as object), observationClass: 'model_inference' });
    expect(guess.statusCode).toBe(422);

    // Forget: content is gone from the claim, from search and from recall.
    const forgot = await post(two, `/api/memory/claims/${fix.claim.id}/actions`, { action: 'forget' });
    expect(ClaimDetail.parse(forgot.json()).claim).toMatchObject({ status: 'forgotten', text: '' });
    expect(store.memory(blank).search('black', { status: ['active', 'superseded', 'withdrawn', 'forgotten'] })).toEqual([]);
    const after = RetrievalResult.parse((await post(two, '/api/memory/recall', { text: 'tea black' })).json());
    expect(after.claims).toEqual([]);
    expect((await post(two, `/api/memory/claims/${fix.claim.id}/actions`, { action: 'remember' })).statusCode).toBe(409);
    await app.close();
    store.close();
  });
});

describe('memory: two synthetic lives', () => {
  it('seeds both histories once, with every observation class, and the same opening leads to different suggestions', () => {
    const { store, ask } = world();
    // seedHabitats already ran the seed hook; calling it again adds nothing.
    expect(store.memory(IDA).list({ limit: 1000 }).length).toBeGreaterThan(25);
    expect(store.memory(TOMAS).list({ limit: 1000 }).length).toBeGreaterThan(25);
    expect(seed(store, IDA)).toBe(0);
    expect(seed(store, TOMAS)).toBe(0);
    expect(seed(store, 'hab_unknown')).toBe(0);
    for (const h of [IDA, TOMAS]) {
      const all = store.memory(h).list({ limit: 1000 });
      expect(new Set(all.map((c) => c.observationClass)).size).toBe(7);
      // A user_report is always the person's (or an import of their own records); a guess is never one.
      expect(all.filter((c) => c.observationClass === 'user_report').every((c) => c.author.kind === 'person' || c.author.kind === 'import')).toBe(true);
      expect(all.filter((c) => c.observationClass === 'model_inference').every((c) => c.author.kind === 'creature')).toBe(true);
      expect(all.some((c) => c.status === 'withdrawn')).toBe(true);
      expect(all.some((c) => c.status === 'superseded')).toBe(true);
    }

    const opening = 'What should we do tonight?';
    const ida = ask(IDA, opening);
    const tomas = ask(TOMAS, opening);
    expect(texts(ida).some((t) => /Theo.*clock/.test(t))).toBe(true); // the open promise
    expect(texts(tomas).some((t) => /painting for her birthday|promised Ines/.test(t))).toBe(true);
    expect(texts(ida).join(' ')).toMatch(/owl|lantern|door/);
    expect(texts(tomas).join(' ')).toMatch(/moth|harbour|gouache|fog/);
    expect(texts(ida).some((t) => /moth|harbour/.test(t))).toBe(false);
    expect(texts(tomas).some((t) => /owl|lantern|Theo/.test(t))).toBe(false);
    expect(ida.claims.some((c) => c.why.reason === 'linked' && c.why.via)).toBe(true);
    expect(ida.claims.every((c) => c.why.explanation.length > 0)).toBe(true);
  });

  it('cites both sides of a contradiction, prefers a person over a model guess, and keeps back withdrawn and corrected claims', () => {
    const { store, ask } = world();
    const bun = ask(IDA, 'Should I bring rye or a cinnamon bun?');
    expect(bun.conflicts).toHaveLength(1);
    const pair = [bun.conflicts[0]!.a, bun.conflicts[0]!.b].map((id) => bun.claims.find((c) => c.claim.id === id)!.claim.text);
    expect(pair.join(' ')).toMatch(/rye/);
    expect(pair.join(' ')).toMatch(/cinnamon/);

    const crowds = ask(TOMAS, 'a festival with crowds this evening');
    expect(texts(crowds).join(' ')).toContain('quiet evenings');
    expect(texts(crowds).join(' ')).not.toContain('busy waterfront festivals');
    const gouache = ask(TOMAS, 'my paint');
    expect(gouache.claims.find((c) => /gouache/.test(c.claim.text))?.why.reason).toBe('correction');
    expect(texts(gouache).join(' ')).not.toContain('watercolour on cold-press');
    expect(texts(ask(TOMAS, 'model railway trains')).join(' ')).not.toContain('railway');
    expect(ask(TOMAS, 'model railway trains').withheld.map((w) => w.reason)).toContain('withdrawn');
    // A guess stays a guess: the label survives retrieval.
    const dreams = ask(IDA, 'doors and lanterns in my dreams');
    expect(dreams.claims.find((c) => c.claim.observationClass === 'model_inference')?.why.explanation).toContain('not something you said');
  });

  it('withholds by consent, by model use, and until the person agrees to a model proposal', () => {
    const { store, recall, ask } = world();
    expect(texts(ask(IDA, 'slept sleep hours')).length).toBeGreaterThan(0);
    const forModel = ask(IDA, 'slept sleep hours', { forProvider: true });
    expect(forModel.claims).toEqual([]);
    expect(forModel.withheld.some((w) => w.reason === 'excluded_from_model')).toBe(true);
    expect(texts(ask(IDA, 'foggy all shift')).join(' ')).not.toContain('foggy'); // consent: said for today only
    expect(ask(IDA, 'foggy all shift').withheld.map((w) => w.reason)).toContain('no_consent');

    const p = proposeClaim(store, IDA, { text: 'Ida may like quiet mornings by the river', domain: 'interests', source: { kind: 'turn', id: 'trn_1' } });
    expect(p).toMatchObject({ observationClass: 'model_inference', author: { kind: 'creature' }, consentFutureUse: false });
    expect(ask(IDA, 'quiet mornings river').claims.map((c) => c.claim.id)).not.toContain(p.id);
    store.memory(IDA).setFlags(p.id, { consentFutureUse: true });
    const back = (recall.retrieve(IDA, { text: 'quiet mornings river', at: AT }) as RetrievalResult).claims.find((c) => c.claim.id === p.id);
    expect(back?.claim.observationClass).toBe('model_inference');
  });
});
