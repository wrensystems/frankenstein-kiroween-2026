import { ArtifactKind, type StoredArtifact } from '../../shared/contracts';
import { Provenance } from '../components/Provenance';
import type { ArtifactRenderer } from './types';

/** Renderers discovered from ./<kind>/index.tsx. Adding a kind never edits this file. */
const modules = import.meta.glob<{ default: ArtifactRenderer<any> }>('./*/index.tsx', { eager: true });

const renderers = new Map<string, ArtifactRenderer<any>>();
for (const [path, mod] of Object.entries(modules)) {
  const folder = path.split('/')[1]!;
  if (folder !== 'fallback' && !ArtifactKind.safeParse(folder).success) {
    console.warn(`Ignoring renderer folder "${folder}": not an artifact kind.`);
    continue;
  }
  renderers.set(folder, mod.default);
}

/** Last resort when neither a kind renderer nor the fallback folder exists. */
function Minimal({ stored }: { stored: StoredArtifact }) {
  return (
    <figure className="artifact">
      <figcaption>
        <strong>{stored.artifact.title}</strong> <span>({stored.artifact.kind})</span>
      </figcaption>
      <Provenance provenance={stored.artifact.provenance} />
    </figure>
  );
}

export function ArtifactView({ stored }: { stored: StoredArtifact }) {
  const R = renderers.get(stored.artifact.kind) ?? renderers.get('fallback');
  if (!R) return <Minimal stored={stored} />;
  return <R artifact={stored.artifact} stored={stored} />;
}
