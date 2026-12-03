import type { ClaimLinkKind, DataOrigin, ObservationClass, Sensitivity } from '../../../shared/contracts';

/** Who wrote the entry down. Defaults follow the observation class (see authorFor in ../seed.ts). */
export type HistoryBy = 'person' | 'creature' | 'import' | 'service';

/** One dated record of a synthetic life. Becomes one claim. */
export interface HistoryEntry {
  /** Stable within a history; the claim's source ID is `hist:<habitat>:<key>`. */
  key: string;
  domain: string;
  cls: ObservationClass;
  text: string;
  /** When it is true: an instant, or [from, to] (to null = still true). ISO with the city's UTC offset. */
  at?: string;
  span?: [string, string | null];
  by?: HistoryBy;
  uncertainty?: 'low' | 'medium' | 'high';
  note?: string;
  sensitivity?: Sensitivity;
  /** Default true. False: the person did not agree to future use. */
  consent?: boolean;
  /** Never sent to a provider. */
  hidden?: boolean;
  origin?: DataOrigin;
  /** The person took it back. */
  withdrawn?: string;
  /** Key of an earlier entry this one corrects (the old one becomes superseded). */
  replaces?: string;
}

export type HistoryLink = [from: string, to: string, kind: ClaimLinkKind];

export interface History {
  habitatId: string;
  entries: HistoryEntry[];
  links: HistoryLink[];
}
