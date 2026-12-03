import { useEffect, useId, useRef, useState } from 'react';
import { Provenance } from '../../components/Provenance';
import type { ArtifactRenderer } from '../types';
import { TIMBRE_CHOICES, describeMotif, loopBeats, midiToHz, noteName, notesDue, secondsPerBeat, type Note } from './schedule';
import './sound.css';

/**
 * Sound renderer: play/stop for an original motif with editable tempo and
 * timbre. Edits change what you hear within a fraction of a second: a small
 * look-ahead scheduler reads the current tempo and timbre for each note it
 * schedules. Audio starts only after the person presses Play.
 */

const LOOKAHEAD_S = 0.15;
const TICK_MS = 40;

type AudioCtor = typeof AudioContext;
const audioCtor = (): AudioCtor | undefined =>
  typeof window === 'undefined' ? undefined : (window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext);

function voice(ctx: AudioContext, out: AudioNode, note: Note, when: number, seconds: number, timbre: OscillatorType) {
  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = timbre;
  osc.frequency.value = midiToHz(note.midi);
  const peak = 0.22 * note.velocity;
  const end = when + Math.max(0.08, seconds);
  env.gain.setValueAtTime(0.0001, when);
  env.gain.linearRampToValueAtTime(peak, when + 0.012);
  env.gain.exponentialRampToValueAtTime(0.0001, end);
  if (timbre === 'square' || timbre === 'sawtooth') {
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2200;
    osc.connect(lp).connect(env);
  } else {
    osc.connect(env);
  }
  env.connect(out);
  osc.start(when);
  osc.stop(end + 0.02);
}

function Roll({ notes, loop, titleId }: { notes: Note[]; loop: number; titleId: string }) {
  const lo = Math.min(...notes.map((n) => n.midi)) - 1;
  const hi = Math.max(...notes.map((n) => n.midi)) + 1;
  const W = 480;
  const H = 150;
  const left = 40;
  const bottom = 26;
  const plotW = W - left - 8;
  const plotH = H - bottom - 8;
  const x = (beat: number) => left + (plotW * beat) / loop;
  const rowH = plotH / (hi - lo + 1);
  const y = (midi: number) => 8 + (hi - midi) * rowH;
  return (
    <svg className="sound-roll" viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby={titleId}>
      <title id={titleId}>Piano roll: beats across, pitch up. The same notes are described in the text below.</title>
      {Array.from({ length: loop + 1 }, (_, b) => (
        <g key={b}>
          <line className="sound-grid" x1={x(b)} x2={x(b)} y1={8} y2={8 + plotH} />
          {b < loop ? (
            <text className="sound-axis" x={x(b) + 2} y={H - 12}>
              {b + 1}
            </text>
          ) : null}
        </g>
      ))}
      <text className="sound-axis" x={left + plotW / 2} y={H - 1} textAnchor="middle">
        Beats
      </text>
      <text className="sound-axis" x={left - 4} y={y(hi - 1) + rowH / 2 + 3} textAnchor="end">
        {noteName(hi - 1)}
      </text>
      <text className="sound-axis" x={left - 4} y={y(lo + 1) + rowH / 2 + 3} textAnchor="end">
        {noteName(lo + 1)}
      </text>
      {notes.map((n, i) => (
        <rect key={i} className="sound-note" x={x(n.startBeats)} y={y(n.midi)} width={Math.max(2, x(n.startBeats + n.beats) - x(n.startBeats) - 1)} height={Math.max(3, rowH - 1)} rx={2} />
      ))}
    </svg>
  );
}

const SoundArtifact: ArtifactRenderer<'sound'> = ({ artifact }) => {
  const { motif, editable } = artifact.payload;
  const id = useId();
  const notes = motif.notes as Note[];
  const loop = loopBeats(notes);
  const known = TIMBRE_CHOICES.some((t) => t.value === motif.timbre);
  const [tempo, setTempo] = useState(motif.tempoBpm);
  const [timbre, setTimbre] = useState<string>(motif.timbre);
  const [playing, setPlaying] = useState(false);
  const [problem, setProblem] = useState<string>();

  // The scheduler reads these on every tick, so edits are heard on the next notes.
  const live = useRef({ tempo, timbre });
  live.current = { tempo, timbre };
  const engine = useRef<{ ctx: AudioContext; master: GainNode; timer: number } | null>(null);

  function stop() {
    const e = engine.current;
    if (!e) return;
    engine.current = null;
    window.clearInterval(e.timer);
    e.master.gain.cancelScheduledValues(e.ctx.currentTime);
    e.master.gain.setTargetAtTime(0, e.ctx.currentTime, 0.02);
    window.setTimeout(() => void e.ctx.close(), 200);
    setPlaying(false);
  }

  function play() {
    const Ctor = audioCtor();
    if (!Ctor) {
      setProblem('This browser cannot play Web Audio. The notes are still described below.');
      return;
    }
    setProblem(undefined);
    const ctx = new Ctor();
    void ctx.resume();
    const master = ctx.createGain();
    master.gain.value = 0.9;
    master.connect(ctx.destination);

    let beatAtLast = 0;
    let timeAtLast = ctx.currentTime + 0.06;
    let scheduledTo = 0;
    const tick = () => {
      const now = ctx.currentTime;
      const { tempo: bpm, timbre: tb } = live.current;
      const beatNow = beatAtLast + (now - timeAtLast) / secondsPerBeat(bpm);
      beatAtLast = beatNow;
      timeAtLast = now;
      const to = beatNow + LOOKAHEAD_S / secondsPerBeat(bpm);
      for (const due of notesDue(notes, loop, scheduledTo, to)) {
        const when = Math.max(now, now + (due.atBeat - beatNow) * secondsPerBeat(bpm));
        voice(ctx, master, due.note, when, due.note.beats * secondsPerBeat(bpm) * 0.95, tb as OscillatorType);
      }
      scheduledTo = Math.max(scheduledTo, to);
    };
    tick();
    engine.current = { ctx, master, timer: window.setInterval(tick, TICK_MS) };
    setPlaying(true);
  }

  useEffect(() => stop, []); // stop sound when the artifact leaves the page

  const canTempo = editable.includes('tempoBpm');
  const canTimbre = editable.includes('timbre');
  return (
    <figure className="artifact artifact-sound">
      <figcaption>
        <h3>{artifact.title}</h3>
      </figcaption>

      <div className="sound-controls">
        <button type="button" className="sound-play" onClick={playing ? stop : play} aria-pressed={playing}>
          {playing ? 'Stop' : 'Play'}
        </button>
        {canTempo ? (
          <label className="sound-field">
            Tempo: <output htmlFor={`${id}-tempo`}>{tempo}</output> beats per minute
            <input id={`${id}-tempo`} type="range" min={20} max={300} step={1} value={tempo} onChange={(e) => setTempo(Number(e.target.value))} />
          </label>
        ) : null}
        {canTimbre ? (
          <label className="sound-field">
            Timbre
            <select value={timbre} onChange={(e) => setTimbre(e.target.value)}>
              {known ? null : <option value={motif.timbre}>{motif.timbre}</option>}
              {TIMBRE_CHOICES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <button type="button" onClick={() => (setTempo(motif.tempoBpm), setTimbre(motif.timbre))} disabled={tempo === motif.tempoBpm && timbre === motif.timbre}>
          Reset to original
        </button>
      </div>
      <p className="sound-status" role="status">
        {problem ?? (playing ? 'Playing on a loop. Change tempo or timbre and you will hear it at once.' : 'Stopped. Press Play to hear the motif. Nothing plays by itself.')}
      </p>

      {notes.length ? <Roll notes={notes} loop={loop} titleId={`${id}-roll`} /> : null}
      <p className="sound-text">
        {describeMotif(notes, tempo)} Edits here change playback only; they are not saved.
      </p>
      <Provenance provenance={artifact.provenance} />
    </figure>
  );
};

export default SoundArtifact;
