import { createHash } from 'node:crypto';

/**
 * Deterministic original motif from a seed string. The same seed always gives
 * the same motif; a different seed gives a different one. No sampled or
 * third-party audio: only note numbers, written here.
 */

export const TIMBRES = ['sine', 'triangle', 'square', 'sawtooth'] as const;
export type Timbre = (typeof TIMBRES)[number];

const SCALES: { name: string; steps: number[] }[] = [
  { name: 'major pentatonic', steps: [0, 2, 4, 7, 9] },
  { name: 'minor pentatonic', steps: [0, 3, 5, 7, 10] },
  { name: 'dorian', steps: [0, 2, 3, 5, 7, 9, 10] },
  { name: 'mixolydian', steps: [0, 2, 4, 5, 7, 9, 10] },
  { name: 'lydian', steps: [0, 2, 4, 6, 7, 9, 11] },
  { name: 'phrygian', steps: [0, 1, 3, 5, 7, 8, 10] },
  { name: 'natural minor', steps: [0, 2, 3, 5, 7, 8, 10] },
];

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = (midi: number) => `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;

/** Collapse whitespace so "a  b" and "a b" are the same seed. Case still matters. */
export const normalizeSeed = (seed: string) => seed.normalize('NFC').trim().replace(/\s+/g, ' ');

function sfc32(a: number, b: number, c: number, d: number): () => number {
  return () => {
    a >>>= 0;
    b >>>= 0;
    c >>>= 0;
    d >>>= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}

export interface MotifNote {
  midi: number;
  startBeats: number;
  beats: number;
  velocity: number;
}

export interface Motif {
  notes: MotifNote[];
  tempoBpm: number;
  timbre: Timbre;
  scale: string;
  rootMidi: number;
  fingerprint: string;
  lengthBeats: number;
}

export interface MotifOptions {
  tempoBpm?: number;
  timbre?: Timbre;
}

const LENGTH_BEATS = 8;
const DURATIONS = [0.5, 0.5, 1, 1, 1, 1.5, 2];
const STEPS = [-2, -1, -1, 0, 1, 1, 2, 3];

export function deriveMotif(seed: string, options: MotifOptions = {}): Motif {
  const digest = createHash('sha256').update(normalizeSeed(seed)).digest();
  const rng = sfc32(digest.readUInt32BE(0), digest.readUInt32BE(4), digest.readUInt32BE(8), digest.readUInt32BE(12));
  for (let i = 0; i < 12; i++) rng(); // warm up
  const pick = <T>(list: readonly T[]) => list[Math.floor(rng() * list.length)]!;

  const scale = pick(SCALES);
  const rootMidi = 57 + Math.floor(rng() * 12); // A3..G#4
  const derivedTempo = 66 + Math.floor(rng() * 55);
  const derivedTimbre = pick(TIMBRES);

  const len = scale.steps.length;
  const midiOf = (degree: number) => rootMidi + 12 * Math.floor(degree / len) + scale.steps[((degree % len) + len) % len]!;

  const notes: MotifNote[] = [];
  let beat = 0;
  let degree = pick([0, 2, len > 5 ? 4 : 3]);
  while (beat < LENGTH_BEATS - 1) {
    if (notes.length > 0 && rng() < 0.12) {
      beat += 0.5; // a short rest
      continue;
    }
    const beats = Math.min(pick(DURATIONS), LENGTH_BEATS - 1 - beat);
    const onBeat = Number.isInteger(beat);
    notes.push({ midi: midiOf(degree), startBeats: beat, beats, velocity: Math.round((onBeat ? 0.8 : 0.62) * 100 + Math.floor(rng() * 10)) / 100 });
    beat += beats;
    degree = Math.max(-2, Math.min(len + 3, degree + pick(STEPS)));
  }
  // Land on the tonic so the phrase sounds finished.
  notes.push({ midi: midiOf(0), startBeats: LENGTH_BEATS - 1, beats: 1, velocity: 0.85 });

  return {
    notes,
    tempoBpm: options.tempoBpm ?? derivedTempo,
    timbre: options.timbre ?? derivedTimbre,
    scale: scale.name,
    rootMidi,
    fingerprint: digest.subarray(0, 4).toString('hex'),
    lengthBeats: LENGTH_BEATS,
  };
}
