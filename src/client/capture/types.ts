import type { StoredArtifact } from '../../shared/contracts';

/**
 * Capture interface. Campaign 006 extends these types (a `screen` kind, a
 * transcription step) without rewriting the capture components: every
 * component takes a `send` function and a `signal` of what it may do, and
 * reports what it holds through `CaptureResult`.
 */

/** First build: a still image or a short audio clip. 006 adds `screen`. */
export type CaptureKind = 'still' | 'audio';

/** Where the media came from. Sent as the contract's `capture` field. 006 adds the `screen` button. */
export type CaptureOrigin = 'upload' | 'camera' | 'microphone' | 'screen';

/** One piece of person-supplied media, held in the browser until the person sends it. */
export interface CaptureResult {
  kind: CaptureKind;
  origin: CaptureOrigin;
  blob: Blob;
  /** The type the browser really produced (for audio, the negotiated MediaRecorder type). */
  mime: string;
  width?: number;
  height?: number;
  durationMs?: number;
  /** Person-written description, optional. */
  alt?: string;
}

/** Sends one result to the server. Default: `uploadMedia`. 006 can wrap it to add a transcription request. */
export type CaptureSend = (result: CaptureResult, signal?: AbortSignal) => Promise<StoredArtifact>;

/** The visible state of one capture control. Every state has text for people who cannot see colour or motion. */
export type CapturePhase =
  | 'idle'
  | 'requesting' // permission prompt or device opening
  | 'live' // stream open, preview showing
  | 'recording'
  | 'captured' // one result held, stream already released
  | 'sending'
  | 'sent'
  | 'unavailable'; // blocked, missing, insecure or failed: typing still works

export type CaptureProblem = 'denied' | 'missing' | 'busy' | 'insecure' | 'unsupported' | 'failed';

export interface ProblemReport {
  problem: CaptureProblem;
  /** Plain words that say what happened and that typing still works. */
  message: string;
}

/** Server limits from GET /api/media/limits: `MEDIA_LIMITS` plus the transcription status. */
export interface MediaLimits {
  still: { maxBytes: number; mimes: readonly string[] };
  audio: { maxBytes: number; mimes: readonly string[]; maxDurationMs: number };
  /** `not_available` until Campaign 006 adds transcription. */
  transcription: string;
}

/** Props every capture control shares. */
export interface CaptureControlProps {
  send: CaptureSend;
  /** Called with the stored artifact after a successful send. */
  onSent: (stored: StoredArtifact) => void;
}

export const AUDIO_CAP_MS = 15_000;
