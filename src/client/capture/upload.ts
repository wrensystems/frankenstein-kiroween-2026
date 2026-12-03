import { MediaUploadResponse, type StoredArtifact } from '../../shared/contracts';
import type { CaptureResult, CaptureSend } from './types';

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/wav': 'wav',
};

/** POST one capture to /api/media. The file name is generic: a device or folder name never leaves the browser. */
export const uploadMedia: CaptureSend = async (result: CaptureResult, signal?: AbortSignal): Promise<StoredArtifact> => {
  const base = result.mime.split(';')[0]!.trim().toLowerCase();
  const form = new FormData();
  // Contract fields (MediaUploadFields). Sent before the file so the server reads them first.
  form.set('mediaKind', result.kind);
  form.set('capture', result.origin);
  form.set('retain', 'false');
  if (result.alt?.trim()) form.set('alt', result.alt.trim());
  if (result.durationMs !== undefined) form.set('durationMs', String(Math.round(result.durationMs)));
  // Fields before the file so the server sees them first.
  form.set('file', new File([result.blob], `${result.kind}.${EXT[base] ?? 'bin'}`, { type: base }));

  const res = await fetch('/api/media', { method: 'POST', body: form, credentials: 'same-origin', signal });
  if (!res.ok) {
    let message = `Upload failed: HTTP ${res.status}.`;
    try {
      const body = (await res.json()) as { message?: string };
      if (body.message) message = body.message;
    } catch {
      // keep the generic message
    }
    throw new Error(message);
  }
  return MediaUploadResponse.parse(await res.json()).stored;
};
