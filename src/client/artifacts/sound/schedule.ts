/** Pure motif maths for the sound renderer. No DOM and no audio, so tests run in node. */

export interface Note {
  midi: number;
  startBeats: number;
  beats: number;
  velocity: number;
}

export const TIMBRE_CHOICES: { value: OscillatorType; label: string }[] = [
  { value: 'sine', label: 'Soft (sine)' },
  { value: 'triangle', label: 'Warm (triangle)' },
  { value: 'square', label: 'Reedy (square)' },
  { value: 'sawtooth', label: 'Bright (sawtooth)' },
];

export const midiToHz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = (midi: number) => `${NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;

/** Loop length in beats: the end of the last note rounded up to a whole beat. */
export function loopBeats(notes: Note[]): number {
  return Math.max(1, Math.ceil(Math.max(0, ...notes.map((n) => n.startBeats + n.beats)) - 1e-9));
}

/**
 * Notes that start in the beat window [fromBeat, toBeat), looping the motif.
 * `atBeat` is the absolute beat since playback began.
 */
export function notesDue(notes: Note[], loop: number, fromBeat: number, toBeat: number): { note: Note; atBeat: number }[] {
  if (toBeat <= fromBeat || loop <= 0) return [];
  const out: { note: Note; atBeat: number }[] = [];
  for (let k = Math.floor(fromBeat / loop); k <= Math.floor(toBeat / loop); k++) {
    for (const note of notes) {
      const atBeat = k * loop + note.startBeats;
      if (atBeat >= fromBeat && atBeat < toBeat) out.push({ note, atBeat });
    }
  }
  return out.sort((a, b) => a.atBeat - b.atBeat);
}

/** Seconds from now until a beat, at the tempo in force. */
export const secondsPerBeat = (tempoBpm: number) => 60 / tempoBpm;

/** One-sentence text description of a motif, for people who cannot see the roll. */
export function describeMotif(notes: Note[], tempoBpm: number): string {
  if (notes.length === 0) return 'The motif has no notes.';
  const midis = notes.map((n) => n.midi);
  const loop = loopBeats(notes);
  return `${notes.length} notes, from ${noteName(Math.min(...midis))} to ${noteName(Math.max(...midis))}, lasting ${loop} beats (${((loop * 60) / tempoBpm).toFixed(1)} seconds at ${tempoBpm} beats per minute). First notes: ${notes
    .slice(0, 6)
    .map((n) => noteName(n.midi))
    .join(', ')}.`;
}
