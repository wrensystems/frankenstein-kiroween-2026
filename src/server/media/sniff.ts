/**
 * Media sniffing and metadata stripping for uploads. Pure functions over bytes:
 * the declared type from the browser is never trusted, only the file signature.
 *
 * shortcut: no re-encoding, no HEIC/GIF/AVIF, no EXIF-orientation baking. When a
 * JPEG carried an orientation tag, stripping it can rotate the picture in a viewer.
 * Upgrade when a decoder (sharp or a WASM codec) is approved as a dependency.
 */

export type StillMime = 'image/jpeg' | 'image/png' | 'image/webp';
export type AudioMime = 'audio/webm' | 'audio/ogg' | 'audio/mp4' | 'audio/mpeg' | 'audio/wav';

export const STILL_MIMES: readonly StillMime[] = ['image/jpeg', 'image/png', 'image/webp'];
export const AUDIO_MIMES: readonly AudioMime[] = ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav'];

export type Sniffed =
  | { mediaKind: 'still'; mime: StillMime; width: number; height: number }
  | { mediaKind: 'audio'; mime: AudioMime };

/** `audio/webm;codecs=opus` -> `audio/webm`. */
export function baseMime(declared: string | undefined): string {
  return (declared ?? '').split(';')[0]!.trim().toLowerCase();
}

const MAX_SIDE = 16_384;

export function sniff(b: Uint8Array): Sniffed | undefined {
  if (b.length < 12) return undefined;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    const d = jpegSize(b);
    return d && validSize(d) ? { mediaKind: 'still', mime: 'image/jpeg', ...d } : undefined;
  }
  if (ascii(b, 1, 3) === 'PNG' && b[0] === 0x89) {
    if (ascii(b, 12, 4) !== 'IHDR') return undefined;
    const d = { width: u32be(b, 16), height: u32be(b, 20) };
    return validSize(d) ? { mediaKind: 'still', mime: 'image/png', ...d } : undefined;
  }
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') {
    const d = webpSize(b);
    return d && validSize(d) ? { mediaKind: 'still', mime: 'image/webp', ...d } : undefined;
  }
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { mediaKind: 'audio', mime: 'audio/webm' };
  if (ascii(b, 0, 4) === 'OggS') return { mediaKind: 'audio', mime: 'audio/ogg' };
  if (ascii(b, 4, 4) === 'ftyp') return { mediaKind: 'audio', mime: 'audio/mp4' };
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WAVE') return { mediaKind: 'audio', mime: 'audio/wav' };
  if (ascii(b, 0, 3) === 'ID3' || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0)) return { mediaKind: 'audio', mime: 'audio/mpeg' };
  return undefined;
}

function validSize(d: { width: number; height: number }): boolean {
  return d.width > 0 && d.height > 0 && d.width <= MAX_SIDE && d.height <= MAX_SIDE;
}

/** Copy of the picture without EXIF, XMP, IPTC, comments or text chunks. Audio is returned as is. */
export function stripMetadata(b: Uint8Array, s: Sniffed): Uint8Array {
  if (s.mediaKind !== 'still') return b;
  try {
    if (s.mime === 'image/jpeg') return stripJpeg(b);
    if (s.mime === 'image/png') return stripPng(b);
    return stripWebp(b);
  } catch {
    // A file that cannot be walked is not a file we should keep.
    throw new Error('unreadable image structure');
  }
}

// --- JPEG -------------------------------------------------------------------

/** Keep what the picture needs to look right. Drop EXIF, XMP, IPTC, thumbnails, extra-picture indexes and comments. */
function keepJpegSegment(marker: number, b: Uint8Array, at: number): boolean {
  const id = (s: string) => ascii(b, at + 4, s.length) === s;
  if (marker === 0xe0) return id('JFIF\0'); // JFXX (embedded thumbnail) and other APP0 are dropped
  if (marker === 0xe2) return id('ICC_PROFILE\0'); // colour profile only; MPF and the rest are dropped
  if (marker === 0xee) return id('Adobe'); // colour transform flag
  if (marker >= 0xe0 && marker <= 0xef) return false; // every other APPn
  return marker !== 0xfe; // comments out; tables, frame and scan headers stay
}

const isRestart = (m: number) => m >= 0xd0 && m <= 0xd7;

function stripJpeg(b: Uint8Array): Uint8Array {
  const out: Uint8Array[] = [b.subarray(0, 2)];
  let i = 2;
  while (i + 1 < b.length) {
    if (b[i] !== 0xff) throw new Error('bad marker');
    const m = b[i + 1]!;
    if (m === 0xff) {
      i++; // fill byte
      continue;
    }
    if (m === 0xd9) {
      // The first real end-of-image. Anything after it (motion-photo video, extra pictures, notes) is cut.
      out.push(b.subarray(i, i + 2));
      return concat(out);
    }
    const len = u16be(b, i + 2);
    if (len < 2 || i + 2 + len > b.length) throw new Error('bad segment');
    if (keepJpegSegment(m, b, i)) out.push(b.subarray(i, i + 2 + len));
    i += 2 + len;
    if (m === 0xda) {
      // Entropy-coded data runs to the next real marker. FF00 (stuffing) and RSTn are data, not markers.
      const start = i;
      while (i + 1 < b.length && !(b[i] === 0xff && b[i + 1] !== 0x00 && b[i + 1] !== 0xff && !isRestart(b[i + 1]!))) i++;
      out.push(b.subarray(start, i));
    }
  }
  throw new Error('no end of image');
}
function jpegSize(b: Uint8Array): { width: number; height: number } | undefined {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return undefined;
    const m = b[i + 1]!;
    if (m === 0xff) {
      i++;
      continue;
    }
    if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) {
      i += 2;
      continue;
    }
    if (m === 0xda || m === 0xd9) return undefined;
    const len = u16be(b, i + 2);
    const sof = m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
    if (sof) return { height: u16be(b, i + 5), width: u16be(b, i + 7) };
    i += 2 + len;
  }
  return undefined;
}

// --- PNG --------------------------------------------------------------------

const PNG_DROP = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);

function stripPng(b: Uint8Array): Uint8Array {
  const out: Uint8Array[] = [b.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= b.length) {
    const len = u32be(b, i);
    const type = ascii(b, i + 4, 4);
    const end = i + 12 + len;
    if (end > b.length) throw new Error('bad chunk');
    if (!PNG_DROP.has(type)) out.push(b.subarray(i, end));
    i = end;
    if (type === 'IEND') return concat(out);
  }
  throw new Error('no IEND');
}

// --- WebP -------------------------------------------------------------------

function stripWebp(b: Uint8Array): Uint8Array {
  const out: Uint8Array[] = [];
  let i = 12;
  while (i + 8 <= b.length) {
    const type = ascii(b, i, 4);
    const size = u32le(b, i + 4);
    const end = i + 8 + size + (size & 1);
    if (end > b.length + 1) throw new Error('bad chunk');
    const chunk = b.slice(i, Math.min(end, b.length));
    if (type === 'EXIF' || type === 'XMP ') {
      // dropped
    } else {
      if (type === 'VP8X') chunk[8] = chunk[8]! & ~0x0c; // clear EXIF and XMP flags
      out.push(chunk);
    }
    i = end;
  }
  const body = concat(out);
  const head = new Uint8Array(12);
  head.set(b.subarray(0, 12));
  new DataView(head.buffer).setUint32(4, body.length + 4, true);
  return concat([head, body]);
}

function webpSize(b: Uint8Array): { width: number; height: number } | undefined {
  const type = ascii(b, 12, 4);
  if (type === 'VP8X') return { width: 1 + u24le(b, 24), height: 1 + u24le(b, 27) };
  if (type === 'VP8 ') return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  if (type === 'VP8L') {
    const bits = u32le(b, 21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return undefined;
}

// --- byte helpers -----------------------------------------------------------

function ascii(b: Uint8Array, at: number, n: number): string {
  let s = '';
  for (let k = 0; k < n; k++) s += String.fromCharCode(b[at + k] ?? 0);
  return s;
}
const u16be = (b: Uint8Array, i: number) => ((b[i] ?? 0) << 8) | (b[i + 1] ?? 0);
const u16le = (b: Uint8Array, i: number) => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8);
const u24le = (b: Uint8Array, i: number) => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8) | ((b[i + 2] ?? 0) << 16);
const u32be = (b: Uint8Array, i: number) => ((b[i] ?? 0) * 0x1000000) + (((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0));
const u32le = (b: Uint8Array, i: number) => ((b[i + 3] ?? 0) * 0x1000000) + (((b[i + 2] ?? 0) << 16) | ((b[i + 1] ?? 0) << 8) | (b[i] ?? 0));

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
