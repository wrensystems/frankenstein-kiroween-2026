import type { ComponentType } from 'react';
import type { ArtifactKind, ArtifactOf, StoredArtifact } from '../../shared/contracts';

/**
 * A renderer lives at src/client/artifacts/<kind>/index.tsx and default-exports
 * a component of this type. The folder name is the artifact kind. The special
 * folder `fallback` renders any kind that has no folder yet.
 */
export interface RendererProps<K extends ArtifactKind = ArtifactKind> {
  artifact: ArtifactOf<K>;
  stored: StoredArtifact;
}

export type ArtifactRenderer<K extends ArtifactKind = ArtifactKind> = ComponentType<RendererProps<K>>;
