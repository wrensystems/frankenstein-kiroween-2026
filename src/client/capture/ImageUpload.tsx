import { useEffect, useRef, useState } from 'react';
import { fetchMediaLimits, imageSize, readableSize } from './devices';
import type { CaptureControlProps, CapturePhase, CaptureResult } from './types';

/** Selected-image upload: choose, preview, discard or send. Works without any device or permission. */
export function ImageUpload({ send, onSent }: CaptureControlProps) {
  const [phase, setPhase] = useState<CapturePhase>('idle');
  const [held, setHeld] = useState<CaptureResult>();
  const [url, setUrl] = useState<string>();
  const [alt, setAlt] = useState('');
  const [message, setMessage] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  function discard() {
    abort.current?.abort();
    setHeld(undefined);
    setUrl(undefined);
    setAlt('');
    setMessage(undefined);
    setPhase('idle');
    if (input.current) input.current.value = '';
  }

  async function choose(file: File | undefined) {
    if (!file) return;
    setMessage(undefined);
    try {
      const limits = await fetchMediaLimits();
      const base = file.type.toLowerCase();
      if (!limits.still.mimes.includes(base)) throw new Error('Use a JPEG, PNG or WebP picture.');
      if (file.size > limits.still.maxBytes) throw new Error(`That picture is ${readableSize(file.size)}. The limit is ${readableSize(limits.still.maxBytes)}.`);
      const size = await imageSize(file).catch(() => {
        throw new Error('That file could not be read as a picture.');
      });
      setHeld({ kind: 'still', origin: 'upload', blob: file, mime: base, ...size });
      setUrl(URL.createObjectURL(file));
      setPhase('captured');
    } catch (e) {
      setMessage((e as Error).message);
      setPhase('idle');
    }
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
      discard();
      setMessage('Sent.');
      setPhase('sent');
    } catch (e) {
      if (ac.signal.aborted) return;
      setMessage(`${(e as Error).message} Your picture is kept here.`);
      setPhase('captured');
    }
  }

  return (
    <section className="capture-section" aria-label="Add a picture">
      <h3>Add a picture</h3>
      <p className="capture-hint">Choose a JPEG, PNG or WebP file. Nothing is sent until you press Send.</p>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        aria-label="Choose a picture"
        disabled={phase === 'sending'}
        onChange={(e) => void choose(e.target.files?.[0])}
      />
      {held && url ? (
        <figure className="capture-preview">
          <img src={url} alt={alt || 'Preview of the picture you chose'} />
          <figcaption>
            {held.width}×{held.height} px, {readableSize(held.blob.size)}. Hidden details such as location are removed by the server.
          </figcaption>
          <label>
            Describe it (optional)
            <input type="text" value={alt} maxLength={500} onChange={(e) => setAlt(e.target.value)} />
          </label>
          <div className="capture-actions">
            <button type="button" onClick={() => void submit()} disabled={phase === 'sending'}>Send</button>
            <button type="button" onClick={discard} disabled={phase === 'sending'}>Discard</button>
          </div>
        </figure>
      ) : null}
      <p className="capture-status" role="status" aria-live="polite">{message}</p>
    </section>
  );
}
