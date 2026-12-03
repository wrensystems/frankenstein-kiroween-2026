import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { classifyMediaError, fetchMediaLimits, mediaSupport, negotiateAudioMime, readableSize, stopStream } from './devices';
import { AUDIO_CAP_MS, type CaptureControlProps, type CapturePhase, type CaptureResult } from './types';

/**
 * Microphone, requested separately from the camera. Push-to-talk (hold the button,
 * or hold Space or Enter), a visible level, a MediaRecorder type negotiated with the
 * server's accepted list, a 15 s cap and a preview before anything is sent.
 * The stream is released when the recording ends, on dismiss, on error and on unmount.
 * The clip is NOT transcribed: the server stores it as a pending item.
 */
export function MicCapture({ send, onSent, onClose }: CaptureControlProps & { onClose?: () => void }) {
  const [phase, setPhase] = useState<CapturePhase>('idle');
  const [level, setLevel] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [held, setHeld] = useState<CaptureResult>();
  const [url, setUrl] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [mime, setMime] = useState<string>();
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const ticket = useRef(0);
  const meter = useRef<{ ctx: AudioContext; raf: number } | null>(null);
  const startedAt = useRef(0);
  const capTimer = useRef<number>(0);
  const abort = useRef<AbortController | null>(null);

  const stopMeter = useCallback(() => {
    if (meter.current) {
      cancelAnimationFrame(meter.current.raf);
      void meter.current.ctx.close().catch(() => undefined);
      meter.current = null;
    }
    setLevel(0);
  }, []);

  const release = useCallback(() => {
    ticket.current++;
    window.clearTimeout(capTimer.current);
    const r = recorder.current;
    recorder.current = null;
    if (r && r.state !== 'inactive') {
      r.ondataavailable = null;
      r.onstop = null;
      try { r.stop(); } catch { /* already stopped */ }
    }
    stopMeter();
    stopStream(stream.current);
    stream.current = null;
  }, [stopMeter]);

  const fail = useCallback(
    (e: unknown) => {
      release();
      setMessage(classifyMediaError(e, 'microphone').message);
      setPhase('unavailable');
    },
    [release],
  );

  const open = useCallback(async () => {
    const unsupported = mediaSupport();
    if (unsupported) {
      setMessage(unsupported.message);
      setPhase('unavailable');
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      setMessage('This browser cannot record audio. You can still type your message.');
      setPhase('unavailable');
      return;
    }
    release();
    const mine = ticket.current;
    setPhase('requesting');
    setMessage('Waiting for the browser to open the microphone…');
    try {
      const limits = await fetchMediaLimits();
      const chosen = negotiateAudioMime(limits.audio.mimes, (t) => MediaRecorder.isTypeSupported(t));
      if (!chosen) {
        setMessage('This browser records in a format the server does not accept. You can still type your message.');
        setPhase('unavailable');
        return;
      }
      const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (mine !== ticket.current) {
        stopStream(s);
        return;
      }
      stream.current = s;
      s.getAudioTracks().forEach((t) =>
        t.addEventListener('ended', () => {
          if (stream.current === s) {
            release();
            setMessage('The microphone stopped (it may have been unplugged). You can still type your message.');
            setPhase('unavailable');
          }
        }),
      );
      setMime(chosen);
      startMeter(s);
      setMessage('Microphone is on. Hold the button to talk. Up to 15 seconds.');
      setPhase('live');
    } catch (e) {
      if (mine === ticket.current) fail(e);
    }
  }, [fail, release]);

  function startMeter(s: MediaStream) {
    try {
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(s);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      src.connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      const state = { ctx, raf: 0 };
      const tick = () => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const v of data) sum += ((v - 128) / 128) ** 2;
        setLevel(Math.min(1, Math.sqrt(sum / data.length) * 3));
        state.raf = requestAnimationFrame(tick);
      };
      state.raf = requestAnimationFrame(tick);
      meter.current = state;
    } catch {
      // No level meter is not fatal; recording still works.
    }
  }

  useEffect(() => {
    const onHide = () => {
      if (stream.current) {
        release();
        setMessage('The microphone was turned off because you left this tab or page.');
        setPhase('idle');
      }
    };
    const onVisibility = () => { if (document.hidden) onHide(); };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVisibility);
      release();
      abort.current?.abort();
    };
  }, [release]);

  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  function startRecording() {
    const s = stream.current;
    if (!s || !mime || phase !== 'live') return;
    chunks.current = [];
    const r = new MediaRecorder(s, { mimeType: mime });
    recorder.current = r;
    r.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
    r.onerror = () => fail(new DOMException('recorder failed', 'UnknownError'));
    r.onstop = () => {
      const durationMs = Math.min(AUDIO_CAP_MS, Date.now() - startedAt.current);
      const blob = new Blob(chunks.current, { type: r.mimeType || mime });
      release(); // microphone off as soon as the clip exists
      if (blob.size === 0 || durationMs < 300) {
        setMessage('That was too short to keep. Hold the button a little longer.');
        setPhase('idle');
        return;
      }
      setHeld({ kind: 'audio', origin: 'microphone', blob, mime: blob.type || mime, durationMs });
      setUrl(URL.createObjectURL(blob));
      setMessage('Recorded. The microphone is off. Listen, then send, re-record, or discard.');
      setPhase('captured');
    };
    startedAt.current = Date.now();
    r.start(250);
    setElapsed(0);
    setPhase('recording');
    setMessage('Recording…');
    const tick = window.setInterval(() => setElapsed(Date.now() - startedAt.current), 100);
    capTimer.current = window.setTimeout(() => {
      window.clearInterval(tick);
      stopRecording();
    }, AUDIO_CAP_MS);
    r.addEventListener('stop', () => window.clearInterval(tick), { once: true });
  }

  function stopRecording() {
    window.clearTimeout(capTimer.current);
    const r = recorder.current;
    if (r && r.state === 'recording') r.stop();
  }

  function onKeyDown(e: KeyboardEvent) {
    if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
      e.preventDefault();
      startRecording();
    }
  }
  function onKeyUp(e: KeyboardEvent) {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      stopRecording();
    }
  }

  function dismiss() {
    release();
    abort.current?.abort();
    setHeld(undefined);
    setUrl(undefined);
    setMessage(undefined);
    setPhase('idle');
    onClose?.();
  }

  function rerecord() {
    setHeld(undefined);
    setUrl(undefined);
    void open();
  }

  async function submit() {
    if (!held) return;
    const ac = new AbortController();
    abort.current = ac;
    setPhase('sending');
    setMessage('Sending…');
    try {
      const stored = await send(held, ac.signal);
      onSent(stored);
      setHeld(undefined);
      setUrl(undefined);
      setMessage('Sent. The clip is stored as you recorded it. No transcription has been requested.');
      setPhase('sent');
    } catch (e) {
      if (ac.signal.aborted) return;
      setMessage(`${(e as Error).message} Your recording is kept here.`);
      setPhase('captured');
    }
  }

  const micOn = phase === 'live' || phase === 'recording';
  const seconds = (elapsed / 1000).toFixed(1);

  return (
    <section className="capture-section" aria-label="Microphone">
      <h3>Microphone</h3>
      <p className="capture-hint">Asked for separately from the camera. The microphone stays on until you close it or record a clip. No transcription is requested: the clip is only stored.</p>

      {phase === 'idle' || phase === 'sent' || phase === 'unavailable' ? (
        <button type="button" onClick={() => void open()}>{phase === 'unavailable' ? 'Try the microphone again' : 'Start microphone'}</button>
      ) : null}

      {micOn ? (
        <>
          <label className="capture-level">
            Level <meter min={0} max={1} low={0.05} value={level} aria-label="Microphone level" />
            <span aria-hidden="true">{level < 0.05 ? ' quiet' : level < 0.5 ? ' good' : ' loud'}</span>
          </label>
          <button
            type="button"
            className="capture-ptt"
            aria-pressed={phase === 'recording'}
            onPointerDown={(e) => {
              try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* not every pointer can be captured */ }
              startRecording();
            }}
            onPointerUp={stopRecording}
            onPointerCancel={stopRecording}
            onKeyDown={onKeyDown}
            onKeyUp={onKeyUp}
            onBlur={stopRecording}
          >
            {phase === 'recording' ? `Recording ${seconds} / 15 s. Release to stop` : 'Hold to talk (or hold Space)'}
          </button>
        </>
      ) : null}

      {held && url ? (
        <div className="capture-preview">
          <audio controls src={url} aria-label="Preview of your recording" />
          <p>{((held.durationMs ?? 0) / 1000).toFixed(1)} s, {readableSize(held.blob.size)}, {held.mime}. Not transcribed.</p>
          <div className="capture-actions">
            <button type="button" onClick={() => void submit()} disabled={phase === 'sending'}>Send clip</button>
            <button type="button" onClick={rerecord} disabled={phase === 'sending'}>Re-record</button>
            <button type="button" onClick={dismiss} disabled={phase === 'sending'}>Discard</button>
          </div>
        </div>
      ) : null}

      {!held && phase !== 'idle' ? <div className="capture-actions"><button type="button" onClick={dismiss}>Close microphone</button></div> : null}
      <p className="capture-status" role="status" aria-live="polite">{message}</p>
    </section>
  );
}
