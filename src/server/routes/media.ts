import multipart from '@fastify/multipart';
import type { FastifyPluginAsync } from 'fastify';
import { randomUUID } from 'node:crypto';
import { ApiPaths, MEDIA_LIMITS, MediaUploadFields, MediaUploadResponse, type Artifact } from '../../shared/contracts';
import { baseMime, sniff, stripMetadata, type Sniffed } from '../media/sniff';

/**
 * Person-supplied media (contract: MediaUploadFields / MediaUploadResponse).
 * Raw bytes live in this process's memory only (spec 6: "hold raw media in memory
 * only for the selected operation by default"), bounded by count and total size,
 * and are gone after a restart. Without `retain`, bytes also expire after 30 minutes.
 * The stored artifact keeps metadata and a same-origin `ref`; the renderer copes
 * with a ref that expired. Nothing here writes media to disk or to logs.
 * Audio is never transcribed here: it is stored as a pending transcription item.
 *
 * shortcut: no on-disk retention. `retain` only lifts the 30 minute expiry; the
 * bytes still vanish at restart. Upgrade when a retention consent flow exists.
 */

const HOLD_MAX_ITEMS = 24;
const HOLD_MAX_BYTES = 48 * 1024 * 1024;
const TRANSIENT_TTL_MS = 30 * 60 * 1000;

interface Held {
  id: string;
  habitatId: string;
  mime: string;
  bytes: Uint8Array;
  /** Epoch ms; undefined when the person asked to retain until restart. */
  expiresAt?: number;
}

export interface PendingTranscription {
  mediaRef: string;
  artifactId: string;
  mime: string;
  durationMs?: number;
  createdAt: string;
  status: 'pending_transcription';
}

const media: FastifyPluginAsync = async (app) => {
  await app.register(multipart, {
    limits: {
      fileSize: Math.max(MEDIA_LIMITS.still.maxBytes, MEDIA_LIMITS.audio.maxBytes),
      files: 1,
      fields: 8,
      fieldSize: 2_000,
      parts: 10,
    },
  });

  const held = new Map<string, Held>(); // insertion order = age
  const pending: (PendingTranscription & { habitatId: string })[] = [];
  let heldBytes = 0;

  function drop(id: string): void {
    const item = held.get(id);
    if (!item) return;
    held.delete(id);
    heldBytes -= item.bytes.length;
  }

  function hold(item: Held): void {
    const t = Date.now();
    for (const [id, h] of held) if (h.expiresAt !== undefined && h.expiresAt <= t) drop(id);
    held.set(item.id, item);
    heldBytes += item.bytes.length;
    while (held.size > HOLD_MAX_ITEMS || heldBytes > HOLD_MAX_BYTES) drop(held.keys().next().value as string);
  }

  /** What the server accepts, so a client can negotiate a MediaRecorder type against it. */
  app.get(`${ApiPaths.media}/limits`, async () => ({ ...MEDIA_LIMITS, transcription: 'not_available' }));

  app.post(ApiPaths.media, async (req, reply) => {
    if (!req.isMultipart()) return reply.code(415).send({ error: 'expected_multipart' });
    const { store, now } = app.frank;

    let part;
    try {
      part = await req.file();
    } catch {
      return reply.code(400).send({ error: 'invalid_upload' });
    }
    if (!part) return reply.code(400).send({ error: 'no_file', message: 'Choose a picture or a recording to send.' });

    let raw: Buffer;
    try {
      raw = await part.toBuffer();
    } catch {
      return reply.code(413).send({ error: 'too_large', message: 'That file is too large.' });
    }

    // Text fields must precede the file in the form (the client does this); the contract validates them.
    const text = (name: string): string | undefined => {
      const f = part.fields[name];
      const one = Array.isArray(f) ? f[0] : f;
      return one && 'value' in one && typeof one.value === 'string' ? one.value : undefined;
    };
    const fields = MediaUploadFields.safeParse({
      mediaKind: text('mediaKind'),
      alt: text('alt')?.trim() || undefined,
      capture: text('capture'),
      retain: text('retain') === 'true',
    });
    if (!fields.success) return reply.code(400).send({ error: 'invalid_fields', issues: fields.error.issues });
    const { alt, capture, retain } = fields.data;

    const sniffed: Sniffed | undefined = sniff(raw);
    if (!sniffed) {
      return reply.code(415).send({ error: 'unsupported_type', message: 'Use a JPEG, PNG or WebP picture, or a WebM, Ogg, MP4, MP3 or WAV recording.' });
    }
    if (sniffed.mediaKind !== fields.data.mediaKind) {
      return reply.code(415).send({ error: 'type_mismatch', message: 'The file is not the kind of media you said it was.' });
    }
    const declared = baseMime(part.mimetype);
    // The declared type must agree with the signature. A generic type is tolerated; a conflicting one is not.
    const tolerated = declared === '' || declared === 'application/octet-stream' || (declared === 'video/webm' && sniffed.mime === 'audio/webm');
    if (!tolerated && declared !== sniffed.mime) {
      return reply.code(415).send({ error: 'type_mismatch', message: 'The file does not match its declared type.' });
    }
    const limit = MEDIA_LIMITS[sniffed.mediaKind].maxBytes;
    if (raw.length > limit) return reply.code(413).send({ error: 'too_large', message: 'That file is too large.' });

    let durationMs: number | undefined;
    if (sniffed.mediaKind === 'audio') {
      const d = text('durationMs');
      if (d !== undefined) {
        durationMs = Number(d);
        // Client-reported, advisory. The recorder enforces the cap; the byte limit is the hard bound.
        if (!Number.isInteger(durationMs) || durationMs < 0 || durationMs > MEDIA_LIMITS.audio.maxDurationMs + 1_000) {
          return reply.code(400).send({ error: 'invalid_duration', message: 'Recordings are at most 15 seconds.' });
        }
      }
    }

    let bytes: Uint8Array;
    try {
      bytes = stripMetadata(raw, sniffed);
    } catch {
      return reply.code(415).send({ error: 'unreadable', message: 'That picture could not be read.' });
    }

    const mediaId = `med_${randomUUID()}`;
    const ref = ApiPaths.mediaContent.replace(':mediaId', mediaId);
    hold({ id: mediaId, habitatId: req.habitatId, mime: sniffed.mime, bytes, expiresAt: retain ? undefined : Date.now() + TRANSIENT_TTL_MS });

    const at = now().toISOString();
    const where = retain ? 'until the server restarts' : 'for 30 minutes at most';
    const base = {
      id: 'placeholder',
      provenance: {
        source: { name: capture === 'camera' ? 'Camera (this browser)' : capture === 'microphone' ? 'Microphone (this browser)' : capture === 'screen' ? 'Selected screen' : 'Selected file' },
        retrievedAt: at,
        rights: { status: 'owner' as const, credit: 'Supplied by you' },
        sensitivity: 'personal' as const,
        dataOrigin: 'owner' as const,
        execution: 'local' as const,
      },
    };
    const artifact: Artifact =
      sniffed.mediaKind === 'still'
        ? {
            ...base,
            kind: 'media',
            title: capture === 'camera' ? 'Camera still' : 'Selected image',
            payload: { mediaKind: 'still', mime: sniffed.mime, ref, width: sniffed.width, height: sniffed.height, alt },
            provenance: { ...base.provenance, note: `Image metadata removed. The picture is held in server memory ${where}.` },
          }
        : {
            ...base,
            kind: 'media',
            title: 'Voice clip (not transcribed)',
            payload: { mediaKind: 'audio', mime: sniffed.mime, ref, durationMs, alt },
            provenance: {
              ...base.provenance,
              note: `Not transcribed. Stored as a pending transcription item; no speech-to-text has run. Metadata inside the audio file is kept as recorded. Held in server memory ${where}.`,
            },
          };

    const stored = store.insertArtifact(artifact, { habitatId: req.habitatId });
    if (sniffed.mediaKind === 'audio') {
      pending.push({
        habitatId: req.habitatId,
        mediaRef: ref,
        artifactId: stored.artifact.id,
        mime: sniffed.mime,
        durationMs,
        createdAt: at,
        status: 'pending_transcription',
      });
      if (pending.length > HOLD_MAX_ITEMS) pending.shift();
    }
    return reply.code(201).send(MediaUploadResponse.parse({ mediaId, stored }));
  });

  /** Audio waiting for a transcription step that does not exist yet (Campaign 006). */
  app.get(`${ApiPaths.media}/pending-transcription`, async (req) => ({
    items: pending.filter((p) => p.habitatId === req.habitatId).map(({ habitatId: _h, ...p }) => p),
  }));

  app.get<{ Params: { mediaId: string } }>(ApiPaths.mediaContent, async (req, reply) => {
    const item = held.get(req.params.mediaId);
    if (item && item.expiresAt !== undefined && item.expiresAt <= Date.now()) drop(item.id);
    // Habitat-scoped: another habitat's media looks the same as media that expired.
    if (!item || !held.has(item.id) || item.habitatId !== req.habitatId) {
      return reply.code(404).send({ error: 'gone', message: 'This media is no longer held by the server.' });
    }
    return reply
      .header('content-type', item.mime)
      .header('cache-control', 'private, no-store')
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .send(Buffer.from(item.bytes));
  });
};

export default media;
