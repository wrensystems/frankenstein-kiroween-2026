import { useCallback, useEffect, useRef, useState } from 'react';
import { classifyMediaError, mediaSupport, readableSize, stopStream } from './devices';
import type { CaptureControlProps, CapturePhase, CaptureResult } from './types';

/**
 * Camera on demand. The stream opens only after the person presses "Start camera"
 * and every track is stopped on: taking the still, closing, an error, a track
 * ending (unplugged), the page hiding, and unmount (navigation).
 */
export function CameraCapture({ send, onSent, onClose }: CaptureControlProps & { onClose?: () => void }) {
  const [phase, setPhase] = useState<CapturePhase>('idle');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string>('');
  const [held, setHeld] = useState<CaptureResult>();
  const [url, setUrl] = useState<string>();
  const [alt, setAlt] = useState('');
  const [message, setMessage] = useState<string>();
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  /** Incremented on every open and release. A getUserMedia that resolves for an old value is stopped on arrival. */
  const ticket = useRef(0);
  const abort = useRef<AbortController | null>(null);

  const release = useCallback(() => {
    ticket.current++;
    stopStream(stream.current);
    stream.current = null;
    if (video.current) video.current.srcObject = null;
  }, []);

  const fail = useCallback(
    (e: unknown) => {
      release();
      const r = classifyMediaError(e, 'camera');
      setMessage(r.message);
      setPhase('unavailable');
    },
    [release],
  );

  const open = useCallback(
    async (id?: string) => {
      const unsupported = mediaSupport();
      if (unsupported) {
        setMessage(unsupported.message);
        setPhase('unavailable');
        return;
      }
      release();
      const mine = ticket.current;
      setPhase('requesting');
      setMessage('Waiting for the browser to open the camera…');
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: id ? { deviceId: { exact: id } } : true, audio: false });
        if (mine !== ticket.current) {
          stopStream(s); // closed or replaced while the prompt was open
          return;
        }
        stream.current = s;
        s.getVideoTracks().forEach((t) =>
          t.addEventListener('ended', () => {
            if (stream.current === s) {
              release();
              setMessage('The camera stopped (it may have been unplugged). You can still type your message.');
              setPhase('unavailable');
            }
          }),
        );
        // Labels and the full device list are only available after permission is granted.
        const list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
        if (mine !== ticket.current) return;
        setDevices(list);
        setDeviceId(s.getVideoTracks()[0]?.getSettings().deviceId ?? id ?? '');
        if (video.current) {
          video.current.srcObject = s;
          await video.current.play().catch(() => undefined);
        }
        setMessage('Camera is on. Press Take still when ready.');
        setPhase('live');
      } catch (e) {
        if (mine === ticket.current) fail(e);
      }
    },
    [fail, release],
  );

  // Navigation, tab hidden or leaving the page: release the camera.
  useEffect(() => {
    const onHide = () => {
      if (stream.current) {
        release();
        setMessage('The camera was turned off because you left this tab or page.');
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

  function dismiss() {
    release();
    abort.current?.abort();
    setHeld(undefined);
    setUrl(undefined);
    setAlt('');
    setMessage(undefined);
    setPhase('idle');
    onClose?.();
  }

  function takeStill() {
    const v = video.current;
    if (!v || !v.videoWidth) {
      setMessage('The camera has not sent a picture yet. Wait a moment and try again.');
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext('2d')!.drawImage(v, 0, 0);
    // One still taken: the camera is released right away, before encoding finishes.
    release();
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          setMessage('The still could not be saved. You can still type your message.');
          setPhase('unavailable');
          return;
        }
        setHeld({ kind: 'still', origin: 'camera', blob, mime: 'image/jpeg', width: canvas.width, height: canvas.height });
        setUrl(URL.createObjectURL(blob));
        setMessage('Still taken. The camera is off. Send it, retake, or discard.');
        setPhase('captured');
      },
      'image/jpeg',
      0.92,
    );
  }

  function retake() {
    setHeld(undefined);
    setUrl(undefined);
    void open(deviceId || undefined);
  }

  async function submit() {
    if (!held) return;
    const ac = new AbortController();
    abort.current = ac;
    setPhase('sending');
    setMessage('Sending…');
    try {
      const stored = await send({ ...held, alt }, ac.signal);
      onSent(stored);
      setHeld(undefined);
      setUrl(undefined);
      setAlt('');
      setMessage('Sent. The camera is off.');
      setPhase('sent');
    } catch (e) {
      if (ac.signal.aborted) return;
      setMessage(`${(e as Error).message} Your still is kept here.`);
      setPhase('captured');
    }
  }

  const cameraOn = phase === 'live' || phase === 'requesting';

  return (
    <section className="capture-section" aria-label="Camera">
      <h3>Camera</h3>
      <p className="capture-hint">The camera is off until you start it. A still goes nowhere until you press Send.</p>

      {phase === 'idle' || phase === 'sent' || phase === 'unavailable' ? (
        <button type="button" onClick={() => void open()}>{phase === 'unavailable' ? 'Try the camera again' : 'Start camera'}</button>
      ) : null}

      {devices.length > 1 && (phase === 'live' || phase === 'requesting') ? (
        <label>
          Camera
          <select value={deviceId} onChange={(e) => { setDeviceId(e.target.value); void open(e.target.value); }}>
            {devices.map((d, i) => (
              <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>
            ))}
          </select>
        </label>
      ) : null}

      <video ref={video} className="capture-video" muted playsInline aria-label="Camera preview" hidden={!cameraOn} />

      {phase === 'live' ? (
        <div className="capture-actions">
          <button type="button" onClick={takeStill}>Take still</button>
        </div>
      ) : null}

      {held && url ? (
        <figure className="capture-preview">
          <img src={url} alt={alt || 'Preview of the still you took'} />
          <figcaption>{held.width}×{held.height} px, {readableSize(held.blob.size)}.</figcaption>
          <label>
            Describe it (optional)
            <input type="text" value={alt} maxLength={500} onChange={(e) => setAlt(e.target.value)} />
          </label>
          <div className="capture-actions">
            <button type="button" onClick={() => void submit()} disabled={phase === 'sending'}>Send</button>
            <button type="button" onClick={retake} disabled={phase === 'sending'}>Retake</button>
            <button type="button" onClick={dismiss} disabled={phase === 'sending'}>Discard</button>
          </div>
        </figure>
      ) : null}

      {phase !== 'idle' || onClose ? (
        !held ? <div className="capture-actions"><button type="button" onClick={dismiss}>Close camera</button></div> : null
      ) : null}
      <p className="capture-status" role="status" aria-live="polite">{message}</p>
    </section>
  );
}
