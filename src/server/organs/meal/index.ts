import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Artifact, IsoTime, OrganFailure, type Organ, type OrganContext, type OrganResult, type Provenance } from '../../../shared/contracts';
import { EffectHandle, blockedMessage, effectIdentity, runEffect } from '../../connectors/effects';
import { canonicalJson } from '../../fingerprint';

/**
 * meal.log: record that the person ate one confirmed amount of one product. A write into the
 * habitat, so it runs only with an approval of this exact payload (the executor consumes it) and
 * goes through the effects ledger. The host stores the returned artifacts in the habitat after
 * the call; before that the organ checks that what it is handing over survives storage unchanged.
 *
 * - Only the person's confirmation of product, amount, unit and "I ate this" makes a record. A
 *   lookup or a packaging photo identifies a product; neither proves anything was eaten.
 * - How they felt is the person's own report, kept as a separate artifact, in their words.
 *   Nothing here is a measurement, a diagnosis or advice.
 * - The same approved meal (same product, amount, unit and time) is one action for the whole habitat:
 *   a second approval of it answers "already logged" and writes nothing.
 */

const NAMESPACE = 'habitat:meals';
const mealTarget = (a: { eatenAt: string }) => `${NAMESPACE}/${a.eatenAt.slice(0, 10)}`;

const Args = z.object({
  product: z.object({
    name: z.string().trim().min(1).max(200),
    brand: z.string().trim().min(1).max(120).optional(),
    barcode: z.string().trim().regex(/^\d{8,14}$/, 'A barcode is 8 to 14 digits').optional(),
  }),
  amount: z.number().positive().max(10_000).describe('How much was eaten, in the unit below'),
  unit: z.enum(['g', 'ml', 'serving']),
  eatenAt: IsoTime.describe('When it was eaten, with offset, as the person said'),
  identifiedBy: z.enum(['typed', 'barcode', 'search', 'packaging_photo']).describe('How the product was identified. Never evidence of eating.'),
  // The approval card lists every payload field as written, so the person reads "confirmation: I ate this" beside the amount and unit.
  confirmation: z.literal('I ate this').describe('Exactly "I ate this", only after the person said they ate this product in this amount'),
  felt: z.string().trim().min(1).max(500).optional().describe("How they felt, in the person's own words"),
});
type Args = z.infer<typeof Args>;

const Content = z.object({
  status: z.enum(['logged', 'already_logged']),
  mealId: z.string(),
  eatenAt: z.string(),
  product: z.string(),
  amount: z.number(),
  unit: z.enum(['g', 'ml', 'serving']),
  identifiedBy: z.string(),
  /** True when what was handed to the store was checked to be unchanged by a save and reload. */
  verified: z.boolean(),
  userReport: z.object({ text: z.string(), source: z.literal('person'), note: z.string() }).optional(),
  note: z.string().optional(),
});
type Content = z.infer<typeof Content>;

const APPROVED = 'Logged after the person approved a card showing this product, the amount and "I ate this".';
const FELT_NOTE = "In the person's own words. Not a measurement, and not a health or medical statement.";

function provenance(ctx: OrganContext, note: string): Provenance {
  const at = ctx.now().toISOString();
  return {
    source: { name: 'Meal log (entered by the person)' },
    retrievedAt: at,
    asOf: at,
    rights: { status: 'owner', credit: 'Entered by the person' },
    sensitivity: 'sensitive',
    dataOrigin: 'owner',
    execution: 'local',
    note,
  };
}

const HOW = {
  typed: 'The product was named by the person.',
  barcode: 'The product was read from a barcode.',
  search: 'The product was picked from a food search.',
  packaging_photo: 'The product was identified from a packaging photo. The photo shows the package, not that it was eaten.',
} as const;

function artifacts(a: Args, mealId: string, ctx: OrganContext): Artifact[] {
  // No nutrient estimate is made: `nutrients` stays empty, so the record says only what the person said.
  const meal: Artifact = {
    id: mealId,
    kind: 'nutrition',
    title: `Meal: ${a.product.name}`,
    payload: {
      food: { name: a.product.name, brand: a.product.brand, barcode: a.product.barcode },
      amount: { quantity: a.amount, unit: a.unit },
      nutrients: [],
      confirmedByPerson: true,
      eatenAt: a.eatenAt,
      status: 'written', // handed to the store after a round-trip check, not read back from it (see the shortcut below)
    },
    provenance: provenance(ctx, `${APPROVED} ${HOW[a.identifiedBy]}`),
  };
  const out: Artifact[] = [meal];
  if (a.felt) {
    out.push({
      id: `${mealId}-felt`,
      kind: 'text',
      title: `How you said you felt after ${a.product.name}`,
      payload: { format: 'plain', body: a.felt },
      provenance: provenance(ctx, FELT_NOTE),
    });
  }
  return out;
}

/** What the store will hold must equal what was built: the artifact schema, a JSON round trip, the meal's own fields. */
function checkRoundTrip(built: Artifact[], a: Args): string | undefined {
  for (const art of built) {
    const again = Artifact.safeParse(JSON.parse(JSON.stringify(art)));
    if (!again.success || canonicalJson(again.data) !== canonicalJson(art)) return `artifact ${art.id} changed in a save and reload`;
  }
  const first = built[0];
  const p = first?.kind === 'nutrition' ? first.payload : undefined;
  if (!p || !p.confirmedByPerson || p.food.name !== a.product.name || p.amount.quantity !== a.amount || p.amount.unit !== a.unit || p.eatenAt !== a.eatenAt) return 'the meal record does not carry the confirmed product, amount, unit and time';
  return undefined;
}

function content(a: Args, mealId: string, status: Content['status']): Content {
  return {
    status,
    mealId,
    eatenAt: a.eatenAt,
    product: a.product.name,
    amount: a.amount,
    unit: a.unit,
    identifiedBy: a.identifiedBy,
    verified: true,
    userReport: a.felt ? { text: a.felt, source: 'person', note: FELT_NOTE } : undefined,
  };
}

/**
 * One meal is one product (name, barcode), amount, unit and moment. Brand, how it was identified and the felt
 * note are not part of it, so logging the same meal again with different words about it is still the same meal.
 */
const mealIdFor = (a: Args) =>
  `meal_${createHash('sha256')
    .update(canonicalJson({ name: a.product.name.toLowerCase().replace(/\s+/g, ' '), barcode: a.product.barcode ?? null, amount: a.amount, unit: a.unit, at: new Date(a.eatenAt).toISOString() }))
    .digest('hex')
    .slice(0, 16)}`;

const meal: Organ<Args, Content> = {
  name: 'meal.log',
  title: 'Log a meal',
  description:
    "Record one meal the person confirmed eating (product, amount, unit, time), with an optional note of how they felt in their own words. Needs the person's approval. A food lookup or packaging photo alone is never a record of eating.",
  effect: 'write',
  args: Args,
  result: Content,
  allowedTargets: [NAMESPACE],
  target: mealTarget,
  requiredGrants: ['habitat:write'],
  dataClasses: ['health', 'habitat_text'],
  timeoutMs: 10_000,
  artifactKinds: ['nutrition', 'text'],
  connection: () => ({ state: 'ready' }),

  async run(a, ctx) {
    const spec = { capability: 'meal.log', destination: mealTarget(a) };
    effectIdentity(spec, ctx.host); // refuses without the approval the executor consumed
    const mealId = mealIdFor(a);
    const already = (): OrganResult<Content> => ({
      content: { ...content(a, mealId, 'already_logged'), userReport: undefined, note: a.felt ? 'This meal was already logged, so the new note about how you felt was not saved.' : undefined },
      artifacts: [],
      provenance: provenance(ctx, 'This meal was already logged; nothing was written again.'),
    });

    // The same meal in another turn, or with other words around it, is the same action. runEffect keys by turn and
    // by the whole approved payload, so look across all earlier attempts for this meal first (they carry the meal id).
    // shortcut: an attempt that crashed while dispatched has no meal id yet and is not matched here, only by its own payload.
    const earlier = ctx.effects.list().filter((e) => e.capability === spec.capability && e.remoteId === mealId);
    if (earlier.some((e) => e.status === 'confirmed')) return already();
    const unsettled = earlier.find((e) => e.status !== 'claimed');
    if (unsettled) throw new OrganFailure({ state: 'uncertain_effect', message: blockedMessage(unsettled.status, 'effects ledger'), nextStep: 'Do not log it again until the earlier attempt is settled.' });

    return runEffect<Content>(ctx, spec, {
      prepare: async () => {},
      replay: async () => already(),
      blocked: (status) => {
        throw new OrganFailure({ state: 'uncertain_effect', message: blockedMessage(status, 'effects ledger'), nextStep: 'Do not log it again until the earlier attempt is settled.' });
      },
      proceed: async (fx: EffectHandle) => {
        const built = artifacts(a, mealId, ctx);
        const problem = checkRoundTrip(built, a);
        if (problem) {
          fx.needsReview(problem, mealId);
          throw new OrganFailure({ state: 'uncertain_effect', message: `The meal was not logged: ${problem}.`, nextStep: 'Check the effects ledger before trying again.' });
        }
        // shortcut: the store insert happens after this returns and an organ cannot read artifacts, so this is a
        // round-trip check, not an independent read. Upgrade when OrganContext offers a habitat artifact read.
        fx.confirmed(mealId, { checked: 'round_trip', artifacts: built.length });
        return { content: content(a, mealId, 'logged'), artifacts: built, provenance: provenance(ctx, APPROVED) };
      },
    });
  },
};

export default meal;
