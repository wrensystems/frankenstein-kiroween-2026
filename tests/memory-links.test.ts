import { describe, expect, it } from 'vitest';
import { RetrievalResult, type ClaimInput } from '../src/shared/contracts';
import { createRecall } from '../src/server/memory';
import { openStore } from '../src/server/store';

const AT = '2026-12-03T12:00:00.000Z';
const H = 'hab_blank';

function blank() {
  const store = openStore(':memory:', () => new Date(AT));
  store.upsertHabitat({ id: H, name: 'Blank (fictional)', dataOrigin: 'fictional', city: 'Halifax', zone: 'America/Halifax', description: 'Empty synthetic habitat.' });
  const recall = createRecall(store, () => new Date(AT));
  const mem = store.memory(H);
  const claim = (text: string, over: Partial<ClaimInput> = {}): ClaimInput => ({
    text,
    source: { kind: 'turn_message', id: 'msg_1' },
    author: { kind: 'person', id: 'ses_1' },
    observationClass: 'user_report',
    domain: 'boats',
    dataOrigin: 'fictional',
    consentFutureUse: true,
    ...over,
  });
  const ask = (text: string, more: object = {}) => RetrievalResult.parse(recall.retrieve(H, { text, at: AT, ...more }) as unknown);
  return { mem, claim, ask };
}

describe('memory links follow a correction', () => {
  it('moves a corrected claim\'s supporting link and contradiction to its replacement, from either side, and never returns the old claim', () => {
    const { mem, claim, ask } = blank();
    const old = mem.add(claim('I rent a canal boat every spring'));
    const licence = mem.add(claim('The licence was paid in March'));
    const denial = mem.add(claim('Never hire vessels'));
    mem.link({ fromClaimId: licence.id, toClaimId: old.id, kind: 'supports' });
    mem.link({ fromClaimId: denial.id, toClaimId: old.id, kind: 'contradicts' });
    const fix = mem.supersede(old.id, claim('I bought my canal boat outright')).claim;

    const ids = (r: RetrievalResult) => r.claims.map((c) => c.claim.id).sort();

    // From the correction's side.
    const fromFix = ask('canal boat outright');
    expect(ids(fromFix)).toEqual([fix.id, licence.id, denial.id].sort());
    expect(fromFix.claims.find((c) => c.claim.id === licence.id)?.why).toMatchObject({ reason: 'linked', via: { claimId: fix.id, link: 'supports' } });
    expect(fromFix.conflicts.map((k) => [k.a, k.b].sort())).toEqual([[fix.id, denial.id].sort()]);

    // From the supporting claim's side: the correction arrives, the old claim does not.
    const fromLicence = ask('licence March');
    expect(ids(fromLicence)).toContain(fix.id);
    expect(ids(fromLicence)).not.toContain(old.id);
    expect(fromLicence.claims.find((c) => c.claim.id === fix.id)?.why).toMatchObject({ reason: 'correction', via: { claimId: old.id } });

    // From the contradicting claim's side: the conflict names the correction.
    const fromDenial = ask('never hire vessels');
    expect(ids(fromDenial)).not.toContain(old.id);
    expect(fromDenial.conflicts.map((k) => [k.a, k.b].sort())).toEqual([[fix.id, denial.id].sort()]);

    // No link in any result points at the old claim, except the person's own "corrects" link.
    for (const r of [fromFix, fromLicence, fromDenial]) {
      for (const c of r.claims) for (const l of c.links) if (l.kind !== 'supersedes') expect([l.fromClaimId, l.toClaimId]).not.toContain(old.id);
    }
  });
});

describe('memory links in provider retrieval', () => {
  it('returns a link only when both claims are visible, and keeps withheld claims out of the claims list', () => {
    const { mem, claim, ask } = blank();
    const a = mem.add(claim('Walks the quay at dawn', { domain: 'walks' }));
    const excluded = mem.add(claim('Dawn walks help with grief', { domain: 'walks', excludedFromModel: true }));
    const noConsent = mem.add(claim('Dawn walks began after the move', { domain: 'walks', consentFutureUse: false }));
    const elsewhere = mem.add(claim('Dawn walks end at the bakery', { domain: 'food' }));
    const open = mem.add(claim('Dawn walks pass the lamp-post', { domain: 'walks' }));
    for (const other of [excluded, noConsent, elsewhere, open]) mem.link({ fromClaimId: other.id, toClaimId: a.id, kind: 'supports' });

    const provider = ask('quay', { forProvider: true, domains: ['walks'] });
    expect(provider.claims.map((c) => c.claim.id).sort()).toEqual([a.id, open.id].sort());
    const links = [...new Map(provider.claims.flatMap((c) => c.links).map((l) => [l.id, l])).values()];
    expect(links.map((l) => [l.fromClaimId, l.toClaimId])).toEqual([[open.id, a.id]]);
    const wire = JSON.stringify(provider.claims);
    for (const hidden of [excluded, noConsent, elsewhere]) expect(wire).not.toContain(hidden.id);
    expect(wire).not.toContain('grief');

    // The person's own view (not a provider call) sees the excluded claim and its link, but still not the no-consent one.
    const mine = ask('quay', { domains: ['walks'] });
    expect(mine.claims.map((c) => c.claim.id)).toContain(excluded.id);
    expect(mine.claims.map((c) => c.claim.id)).not.toContain(noConsent.id);
    expect(JSON.stringify(mine.claims)).not.toContain(noConsent.id);
  });
});
