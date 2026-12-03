import { Meta } from '../../components/Meta';
import { dayAndClock } from '../../components/format';
import type { ArtifactRenderer } from '../types';
import './nutrition.css';

/**
 * Two things share this kind, and the card says which one it is.
 *
 * - A reference sheet (confirmedByPerson false): what a product contains per 100 g or 100 ml, as the
 *   source gives it. It never says anyone ate it. Source credit and licence sit under the table.
 * - A logged meal (confirmedByPerson true): "You said you ate this", the product and the amount. Nothing
 *   more: no nutrients, no estimate, no feeling, even if the payload carried them.
 *
 * Until the nutrition payload has fields for them, a trace mark travels as a leading "<", ">" or "~" and
 * a space in the nutrient name ("< Salt"), and "per 100 g or ml" as the unit "g or ml" (see food.lookup).
 */

const MARK = { '<': 'less than', '>': 'more than', '~': 'about' } as const;

function split(name: string): { mark?: keyof typeof MARK; label: string } {
  const m = /^([<>~]) (.+)$/.exec(name);
  return m ? { mark: m[1] as keyof typeof MARK, label: m[2]! } : { label: name };
}

/** Three significant digits, and never fewer than the whole-number digits (so 2228 kJ stays 2228), so 0.004 g does not read as 0. */
const show = (v: number) => String(Number(v.toPrecision(Math.max(3, String(Math.trunc(Math.abs(v))).length))));

function amountWords(quantity: number, unit: string): string {
  if (unit === 'serving') return `${show(quantity)} ${quantity === 1 ? 'serving' : 'servings'}`;
  return `${show(quantity)} ${unit}`;
}

const NutritionArtifact: ArtifactRenderer<'nutrition'> = ({ artifact }) => {
  const { food, amount, nutrients, confirmedByPerson, eatenAt, status } = artifact.payload;
  const p = artifact.provenance;
  const who = [food.brand, food.barcode ? `Barcode ${food.barcode}` : undefined].filter(Boolean).join(' \u00b7 ');

  if (confirmedByPerson) {
    return (
      <article className="nutrition nutrition--meal" aria-label={`Meal you logged: ${food.name}`}>
        <p className="nutrition__said">
          <span className="chip" data-status="done">
            You said you ate this
          </span>
        </p>
        <h3 className="nutrition__title">{food.name}</h3>
        {who ? <p className="nutrition__sub">{who}</p> : null}
        <p className="nutrition__amount">
          <span className="sr-only">Amount: </span>
          {amountWords(amount.quantity, amount.unit)}
        </p>
        {eatenAt ? (
          <p className="nutrition__sub">
            <time dateTime={eatenAt}>{dayAndClock(eatenAt)}</time>
          </p>
        ) : null}
        {status === 'needs_review' || status === 'failed' ? (
          <p className="nutrition__flag" role="status">
            This record needs a look before you rely on it.
          </p>
        ) : null}
        <Meta provenance={p} />
      </article>
    );
  }

  const basis = amount.unit === 'g or ml' ? `${show(amount.quantity)} g or ${show(amount.quantity)} ml` : `${show(amount.quantity)} ${amount.unit}`;
  return (
    <article className="nutrition" aria-label={`Nutrition for ${food.name}`}>
      <h3 className="nutrition__title">{food.name}</h3>
      {who ? <p className="nutrition__sub">{who}</p> : null}
      {nutrients.length ? (
        // Focusable so the table can be scrolled with the keyboard on a narrow screen.
        <div className="nutrition__scroll" role="region" aria-label={`Nutrients per ${basis}`} tabIndex={0}>
          <table className="nutrition__table">
            <caption>Per {basis}</caption>
            <thead>
              <tr>
                <th scope="col">Nutrient</th>
                <th scope="col">Amount</th>
              </tr>
            </thead>
            <tbody>
              {nutrients.map((n, i) => {
                const { mark, label } = split(n.name);
                return (
                  <tr key={`${n.name}-${n.unit}-${i}`}>
                    <th scope="row">{label}</th>
                    <td>
                      {mark ? (
                        <>
                          <span aria-hidden="true" className="nutrition__mark">
                            {mark}
                          </span>
                          <span className="sr-only">{MARK[mark]} </span>
                        </>
                      ) : null}
                      {show(n.quantity)} {n.unit}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="nutrition__sub">The source lists no nutrient values for this product.</p>
      )}
      <p className="nutrition__note">This describes the product. It does not say anyone ate it.</p>
      <p className="nutrition__credit">
        {p.rights.credit}
        {p.rights.license ? (
          <>
            {' \u00b7 '}
            {p.rights.licenseUrl ? (
              <a href={p.rights.licenseUrl} target="_blank" rel="noreferrer">
                {p.rights.license}
              </a>
            ) : (
              p.rights.license
            )}
          </>
        ) : null}
      </p>
      <Meta provenance={p} />
    </article>
  );
};

export default NutritionArtifact;
