import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ArtifactOf, Provenance, StoredArtifact } from '../src/shared/contracts';
import { ArtifactView } from '../src/client/artifacts/registry';

// Server-side render of the nutrition renderer through the real registry (found by folder name).
const prov = (over: Partial<Provenance> = {}): Provenance => ({
  source: { name: 'Open Food Facts', url: 'https://world.openfoodfacts.org/product/3057640385148' },
  retrievedAt: '2026-12-03T12:00:00.000Z',
  rights: { status: 'licensed', license: 'ODbL-1.0', licenseUrl: 'https://opendatacommons.org/licenses/odbl/1-0/', credit: 'Open Food Facts contributors (ODbL-1.0; individual contents DbCL-1.0)' },
  sensitivity: 'public',
  dataOrigin: 'public',
  execution: 'live',
  ...over,
});
const html = (artifact: ArtifactOf<'nutrition'>) => renderToStaticMarkup(createElement(ArtifactView, { stored: { artifact, habitatId: 'h', turnId: null, createdAt: '2026-12-03T12:00:00.000Z' } satisfies StoredArtifact }));

const reference: ArtifactOf<'nutrition'> = {
  id: 'a',
  kind: 'nutrition',
  title: 'Volvic zest citron',
  provenance: prov(),
  payload: {
    food: { name: 'Volvic zest citron', brand: 'Volvic', barcode: '3057640385148' },
    amount: { quantity: 100, unit: 'ml' },
    nutrients: [
      { name: 'Energy', quantity: 5, unit: 'kcal' },
      { name: '< Salt', quantity: 0.01, unit: 'g' },
      { name: '~ Sugars', quantity: 1.2345, unit: 'g' },
    ],
    confirmedByPerson: false,
  },
};

describe('nutrition renderer', () => {
  it('shows a reference per 100 ml with units, spoken trace marks and the licence credit', () => {
    const out = html(reference);
    expect(out).toContain('Per 100 ml');
    expect(out).toContain('Energy');
    expect(out).toContain('5 kcal');
    expect(html({ ...reference, payload: { ...reference.payload, nutrients: [{ name: 'Energy', quantity: 2228, unit: 'kJ' }] } })).toContain('2228 kJ'); // large values are not cut to 3 digits
    expect(out).toMatch(/&lt;<\/span><span class="sr-only">less than <\/span>0\.01 g/); // visible "<", spoken "less than"
    expect(out).toMatch(/~<\/span><span class="sr-only">about <\/span>1\.23 g/);
    expect(out).toContain('Open Food Facts contributors');
    expect(out).toContain('href="https://opendatacommons.org/licenses/odbl/1-0/"');
    expect(out).toContain('does not say anyone ate it');
    expect(out).not.toContain('You said you ate this');
    expect(out).toContain('tabindex="0"'); // the table can be scrolled with the keyboard
  });

  it('says "100 g or 100 ml" when the source does not say which', () => {
    expect(html({ ...reference, payload: { ...reference.payload, amount: { quantity: 100, unit: 'g or ml' } } })).toContain('Per 100 g or 100 ml');
  });

  it('a logged meal says only what the person said: the product and the amount, never nutrients or feelings', () => {
    const meal: ArtifactOf<'nutrition'> = {
      ...reference,
      title: 'Meal: Oat drink',
      provenance: prov({ source: { name: 'Meal log (entered by the person)' }, rights: { status: 'owner', credit: 'Entered by the person' }, dataOrigin: 'owner', execution: 'local', sensitivity: 'sensitive' }),
      payload: {
        food: { name: 'Oat drink', brand: 'Oatly' },
        amount: { quantity: 250, unit: 'ml' },
        // even if a payload carried these, the card does not show them
        nutrients: [{ name: 'Energy', quantity: 110, unit: 'kcal' }],
        feeling: 'a bit heavy',
        confirmedByPerson: true,
        eatenAt: '2026-12-03T08:15:00-07:00',
        status: 'written',
      },
    };
    const out = html(meal);
    expect(out).toContain('You said you ate this');
    expect(out).toContain('Oat drink');
    expect(out).toContain('250 ml');
    expect(out).not.toContain('kcal');
    expect(out).not.toContain('heavy');
    expect(out).not.toContain('<table');
    expect(out).not.toContain('needs a look');
    expect(html({ ...meal, payload: { ...meal.payload, amount: { quantity: 2, unit: 'serving' } } })).toContain('2 servings');
    expect(html({ ...meal, payload: { ...meal.payload, status: 'needs_review' } })).toContain('needs a look');
  });
});
