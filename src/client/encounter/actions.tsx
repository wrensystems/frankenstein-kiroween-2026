import { createContext, useContext } from 'react';
import type { ExhibitSaveRequest, StoredArtifact } from '../../shared/contracts';

/**
 * What an artifact on the table may ask the encounter to do. Renderers read this
 * instead of receiving callbacks, so the registry's renderer contract stays
 * `{ artifact, stored }`. Outside an encounter (tests, previews) it is undefined
 * and the renderer simply omits those controls.
 */
export interface EncounterActions {
  /** Run one capability again with new arguments, as an explicit control. */
  invoke(capability: string, args: unknown, text: string): void;
  busy: boolean;
  /** The creature's own question, taken up: it joins the conversation and the message box gets focus. */
  bringQuestion(question: string): void;
  saveExhibit(req: ExhibitSaveRequest): Promise<StoredArtifact>;
  /** Stored artifact IDs already kept in an exhibit this session. */
  keptIds: ReadonlySet<string>;
}

export const ActionsContext = createContext<EncounterActions | undefined>(undefined);
export const useActions = () => useContext(ActionsContext);

/** The call that produced the artifact being rendered, if known. */
export interface Origin {
  capability?: string;
  args?: unknown;
  /** Where it came from: this turn, the shelf, or the person. */
  origin?: 'turn' | 'shelf' | 'person' | 'work';
}

export const OriginContext = createContext<Origin>({});
export const useOrigin = () => useContext(OriginContext);
