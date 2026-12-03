import type { MediaLimits, ProblemReport } from './types';

const TYPING = ' You can still type your message.';

/** Stop every track of a stream. Safe on undefined and on streams already stopped. */
export function stopStream(stream: MediaStream | null | undefined): void {
  stream?.getTracks().forEach((t) => t.stop());
}

/** Camera and microphone need localhost or HTTPS and a browser that has the API. */
export function mediaSupport(): ProblemReport | undefined {
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    return { problem: 'insecure', message: 'Camera and microphone only work on localhost or HTTPS.' + TYPING };
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    return { problem: 'unsupported', message: 'This browser cannot reach a camera or microphone.' + TYPING };
  }
  return undefined;
}

/** Turn a getUserMedia error into one clear sentence. */
export function classifyMediaError(e: unknown, device: 'camera' | 'microphone'): ProblemReport {
  const name = e instanceof DOMException || (e && typeof e === 'object' && 'name' in e) ? String((e as { name: unknown }).name) : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return { problem: 'denied', message: `The ${device} was blocked. Allow it in the browser's site settings to try again.` + TYPING };
    case 'NotFoundError':
    case 'OverconstrainedError':
      return { problem: 'missing', message: `No ${device} was found. Plug one in or pick another device.` + TYPING };
    case 'NotReadableError':
    case 'AbortError':
      return { problem: 'busy', message: `The ${device} is in use by another app or could not start.` + TYPING };
    default:
      return { problem: 'failed', message: `The ${device} could not start.` + TYPING };
  }
}

/** MediaRecorder types worth trying, best first. The server list narrows these. */
const AUDIO_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/wav'];

/** First candidate the browser can record and the server accepts, or undefined. */
export function negotiateAudioMime(accepted: readonly string[], isSupported: (t: string) => boolean): string | undefined {
  return AUDIO_CANDIDATES.find((t) => isSupported(t) && accepted.includes(t.split(';')[0]!));
}

let limitsOnce: Promise<MediaLimits> | undefined;
export function fetchMediaLimits(): Promise<MediaLimits> {
  limitsOnce ??= fetch('/api/media/limits', { credentials: 'same-origin' }).then((r) => {
    if (!r.ok) throw new Error(`Media limits failed: HTTP ${r.status}`);
    return r.json() as Promise<MediaLimits>;
  });
  limitsOnce.catch(() => (limitsOnce = undefined));
  return limitsOnce;
}

/** Natural size of an image blob. */
export function imageSize(blob: Blob): Promise<{ width: number; height: number }> {
  return createImageBitmap(blob).then((bmp) => {
    const d = { width: bmp.width, height: bmp.height };
    bmp.close();
    return d;
  });
}

export function readableSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
