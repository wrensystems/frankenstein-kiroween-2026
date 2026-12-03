import { HabitatSummary } from '../shared/contracts';
import type { Store } from './store';

/** Synthetic habitats from fixtures/habitats/*.json, resolved at build time. */
const files = import.meta.glob<{ default: unknown }>('../../fixtures/habitats/*.json', { eager: true });

export function seedHabitats(store: Store): HabitatSummary[] {
  const habitats = Object.values(files)
    .map((m) => HabitatSummary.parse(m.default))
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const h of habitats) store.upsertHabitat(h);
  return habitats;
}
