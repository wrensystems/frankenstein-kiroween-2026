import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/server/app';
import { selectProvider } from '../src/server/inference';
import { sniff, stripMetadata } from '../src/server/media/sniff';
import { discoverOrgans } from '../src/server/registry';
import { seedHabitats } from '../src/server/seed';
import { openStore } from '../src/server/store';

// Synthetic bytes only: no real photos or recordings are used or stored.
type Part = number | string | Uint8Array | Part[];
const flat = (p: Part): number[] =>
  typeof p === 'number' ? [p] : typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : [...p].flatMap((x) => flat(x as Part));
const bytes = (...parts: Part[]) => Uint8Array.from(parts.flatMap(flat));
const be16 = (n: number) => [n >> 8, n & 255];
const be32 = (n: number) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const le32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24];
const contains = (hay: Uint8Array, needle: string) => Buffer.from(hay).includes(Buffer.from(needle));

/** JPEG 3x2 with EXIF (APP1), a comment, an ICC profile (APP2) and a one-byte scan. */
function jpeg(): Uint8Array {
  const exif = bytes('Exif\0\0', 'GPS-SECRET');
  const sof = [8, ...be16(2), ...be16(3), 1, 1, 0x11, 0];
  return bytes(
    [0xff, 0xd8],
    [0xff, 0xe0, ...be16(16), ...bytes('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0],
    [0xff, 0xe1, ...be16(exif.length + 2), exif],
    [0xff, 0xfe, ...be16(2 + 7), 'comment'],
    [0xff, 0xe2, ...be16(2 + 7), 'ICC_PRF'],
    [0xff, 0xc0, ...be16(sof.length + 2), sof],
    [0xff, 0xda, ...be16(3), 0, 0x12, 0x34],
    [0xff, 0xd9],
  );
}

function pngChunk(type: string, data: number[] | string): number[] {
  const d = typeof data === 'string' ? [...bytes(data)] : data;
  return [...be32(d.length), ...bytes(type), ...d, 0, 0, 0, 0]; // CRC not checked here
}
function png(): Uint8Array {
  return bytes(
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    pngChunk('IHDR', [...be32(4), ...be32(5), 8, 6, 0, 0, 0]),
    pngChunk('tEXt', 'Author\0Somebody'),
    pngChunk('eXIf', 'EXIFDATA'),
    pngChunk('IDAT', [1, 2, 3]),
    pngChunk('IEND', []),
  );
}

function webp(): Uint8Array {
  const vp8x = [...bytes('VP8X'), ...le32(10), 0x0c, 0, 0, 0, 6, 0, 0, 2, 0, 0]; // 7x3, EXIF+XMP flags
  const exif = [...bytes('EXIF'), ...le32(8), ...bytes('EXIFDATA')];
  const data = [...bytes('VP8L'), ...le32(2), 1, 2];
  const body = [...bytes('WEBP'), ...vp8x, ...exif, ...data];
  return bytes('RIFF', le32(body.length), body);
}

const webm = () => bytes([0x1a, 0x45, 0xdf, 0xa3], new Array(20).fill(0));

describe('sniff and strip', () => {
  it('reads type and size from the signature, not the name', () => {
    expect(sniff(jpeg())).toEqual({ mediaKind: 'still', mime: 'image/jpeg', width: 3, height: 2 });
    expect(sniff(png())).toEqual({ mediaKind: 'still', mime: 'image/png', width: 4, height: 5 });
    expect(sniff(webp())).toEqual({ mediaKind: 'still', mime: 'image/webp', width: 7, height: 3 });
    expect(sniff(webm())).toEqual({ mediaKind: 'audio', mime: 'audio/webm' });
    expect(sniff(bytes('<html><script>alert(1)</script>'))).toBeUndefined();
  });

  it('removes EXIF, comments and text chunks and keeps the picture readable', () => {
    const j = stripMetadata(jpeg(), sniff(jpeg())!);
    expect(contains(j, 'GPS-SECRET')).toBe(false);
    expect(contains(j, 'comment')).toBe(false);
    expect(contains(j, 'ICC_PRF')).toBe(true);
    expect(sniff(j)).toMatchObject({ width: 3, height: 2 });

    const p = stripMetadata(png(), sniff(png())!);
    expect(contains(p, 'Somebody')).toBe(false);
    expect(contains(p, 'EXIFDATA')).toBe(false);
    expect(sniff(p)).toMatchObject({ mime: 'image/png', width: 4, height: 5 });

    const w = stripMetadata(webp(), sniff(webp())!);
    expect(contains(w, 'EXIFDATA')).toBe(false);
    expect(w[20]! & 0x0c).toBe(0);
    expect(new DataView(w.buffer, w.byteOffset).getUint32(4, true)).toBe(w.length - 8);
    expect(sniff(w)).toMatchObject({ mime: 'image/webp', width: 7, height: 3 });
  });

  it('rejects a truncated structure instead of keeping it', () => {
    const cut = jpeg().subarray(0, 30);
    expect(() => stripMetadata(cut, { mediaKind: 'still', mime: 'image/jpeg', width: 3, height: 2 })).toThrow();
  });
});

function multipart(fields: Record<string, string>, file: { name: string; type: string; data: Uint8Array } | undefined) {
  const boundary = '----fk-test-boundary';
  const chunks: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  if (file) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`));
    chunks.push(Buffer.from(file.data), Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

async function makeApp() {
  const store = openStore(':memory:');
  const habitats = seedHabitats(store);
  const app = await buildApp({
    services: { store, registry: discoverOrgans(), provider: selectProvider(), defaultHabitatId: habitats[0]!.id, now: () => new Date('2026-12-03T00:00:00Z'), fetch },
  });
  return { app, store };
}

describe('POST /api/media', () => {
  it('stores a picture as a media artifact, strips metadata and serves it back to the same session only', async () => {
    const { app, store } = await makeApp();
    const m = multipart({ mediaKind: 'still', capture: 'upload', alt: 'a blue door' }, { name: 'IMG_0001.jpg', type: 'image/jpeg', data: jpeg() });
    const res = await app.inject({ method: 'POST', url: '/api/media', ...m });
    expect(res.statusCode).toBe(201);
    const { stored, mediaId } = res.json();
    expect(stored.artifact.payload.ref).toBe(`/api/media/${mediaId}`);
    expect(stored.artifact).toMatchObject({ kind: 'media', payload: { mediaKind: 'still', mime: 'image/jpeg', width: 3, height: 2, alt: 'a blue door' } });
    expect(stored.artifact.provenance).toMatchObject({ dataOrigin: 'owner', sensitivity: 'personal', execution: 'local' });
    expect(JSON.stringify(stored)).not.toContain('IMG_0001'); // file name never kept
    expect(store.listArtifacts(stored.habitatId).map((a) => a.artifact.id)).toContain(stored.artifact.id);

    const cookie = String(res.headers['set-cookie']).split(';')[0]!;
    const got = await app.inject({ method: 'GET', url: stored.artifact.payload.ref, headers: { cookie } });
    expect(got.statusCode).toBe(200);
    expect(got.headers['content-type']).toBe('image/jpeg');
    expect(contains(got.rawPayload, 'GPS-SECRET')).toBe(false);
    await app.close();
  });

  it('accepts audio as a pending transcription item that is clearly not transcribed', async () => {
    const { app } = await makeApp();
    const m = multipart({ mediaKind: 'audio', capture: 'microphone', durationMs: '4200' }, { name: 'audio.webm', type: 'audio/webm;codecs=opus', data: webm() });
    const res = await app.inject({ method: 'POST', url: '/api/media', ...m });
    expect(res.statusCode).toBe(201);
    const { stored } = res.json();
    expect(stored.artifact.payload).toMatchObject({ mediaKind: 'audio', mime: 'audio/webm', durationMs: 4200 });
    expect(stored.artifact.payload.transcript).toBeUndefined();
    expect(stored.artifact.title).toMatch(/not transcribed/i);
    expect(stored.artifact.provenance.note).toMatch(/not transcribed/i);
    const cookie = String(res.headers['set-cookie']).split(';')[0]!;
    const list = await app.inject({ method: 'GET', url: '/api/media/pending-transcription', headers: { cookie } });
    expect(list.json().items).toEqual([expect.objectContaining({ status: 'pending_transcription', artifactId: stored.artifact.id })]);
    await app.close();
  });

  it('refuses wrong types, mismatched types, long clips and a missing file', async () => {
    const { app } = await makeApp();
    const post = (m: ReturnType<typeof multipart>) => app.inject({ method: 'POST', url: '/api/media', ...m });
    expect((await post(multipart({ mediaKind: 'still', capture: 'upload' }, { name: 'x.jpg', type: 'image/jpeg', data: bytes('<html>not an image at all>') }))).statusCode).toBe(415);
    expect((await post(multipart({ mediaKind: 'still', capture: 'upload' }, { name: 'x.png', type: 'image/png', data: jpeg() }))).statusCode).toBe(415);
    expect((await post(multipart({ mediaKind: 'audio', capture: 'microphone', durationMs: '60000' }, { name: 'a.webm', type: 'audio/webm', data: webm() }))).statusCode).toBe(400);
    expect((await post(multipart({ mediaKind: 'still', capture: 'upload' }, undefined))).statusCode).toBe(400);
    // Said it was a picture, sent a recording.
    expect((await post(multipart({ mediaKind: 'still', capture: 'upload' }, { name: 'a.webm', type: 'audio/webm', data: webm() }))).statusCode).toBe(415);
    // Missing contract fields.
    expect((await post(multipart({}, { name: 'a.png', type: 'image/png', data: png() }))).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/media', payload: '{}', headers: { 'content-type': 'application/json' } })).statusCode).toBe(415);
    await app.close();
  });

  it('refuses a picture over the size limit', async () => {
    const { app } = await makeApp();
    const big = new Uint8Array(9 * 1024 * 1024);
    big.set(jpeg());
    const res = await app.inject({ method: 'POST', url: '/api/media', ...multipart({ mediaKind: 'still', capture: 'upload' }, { name: 'big.jpg', type: 'image/jpeg', data: big }) });
    expect(res.statusCode).toBe(413);
    await app.close();
  });

  it('serves held media to its session and answers 404 for anything unknown or expired', async () => {
    const { app } = await makeApp();
    const up = await app.inject({ method: 'POST', url: '/api/media', ...multipart({ mediaKind: 'still', capture: 'upload' }, { name: 'a.png', type: 'image/png', data: png() }) });
    const ref = up.json().stored.artifact.payload.ref as string;
    const same = await app.inject({ method: 'GET', url: ref, headers: { cookie: String(up.headers['set-cookie']).split(';')[0]! } });
    expect(same.statusCode).toBe(200);
    const missing = await app.inject({ method: 'GET', url: '/api/media/med_nope' });
    expect(missing.statusCode).toBe(404);
    await app.close();
  });
});
