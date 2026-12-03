import { HabitatFixture, type Artifact, type HabitatSummary } from '../shared/contracts';
import type { Store } from './store';

/** Synthetic habitats from fixtures/habitats/*.json, resolved at build time. */
const files = import.meta.glob<{ default: unknown }>('../../fixtures/habitats/*.json', { eager: true });

export function habitatFixtures(): HabitatFixture[] {
  return Object.values(files)
    .map((m) => HabitatFixture.parse(m.default))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Upsert every habitat and seed any history entries it does not have yet. */
export function seedHabitats(store: Store): HabitatSummary[] {
  const fixtures = habitatFixtures();
  for (const f of fixtures) seedHabitat(store, f);
  return fixtures.map(({ history: _h, ...summary }) => summary);
}

export function seedHabitat(store: Store, f: HabitatFixture): void {
  const { history, ...summary } = f;
  store.db.transaction(() => {
    store.upsertHabitat(summary);
    for (const h of history) {
      if (store.hasSeed(f.id, h.key)) continue;
      // Store UTC so created_at sorts correctly.
      const at = new Date(h.at).toISOString();
      const artifact = {
        id: h.key,
        kind: h.kind,
        title: h.title,
        payload: h.payload,
        provenance: {
          source: { name: `Synthetic habitat: ${f.name}` },
          retrievedAt: at,
          asOf: at,
          rights: { status: 'original', credit: 'Invented for this synthetic habitat.' },
          sensitivity: 'personal',
          dataOrigin: 'fictional',
          execution: 'local',
        },
      } as Artifact;
      store.insertArtifact(artifact, { habitatId: f.id, at, seedKey: h.key });
    }
  })();
}

/** Clear one habitat's encounters and artifacts, then reseed its history. */
export function resetHabitat(store: Store, habitatId: string) {
  const f = habitatFixtures().find((h) => h.id === habitatId);
  if (!f) return undefined;
  const removed = store.clearHabitat(habitatId);
  seedHabitat(store, f);
  return removed;
}
