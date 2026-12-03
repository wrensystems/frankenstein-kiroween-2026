import { useState } from 'react';
import type { StoredArtifact } from '../../shared/contracts';
import { CameraCapture } from './CameraCapture';
import { ImageUpload } from './ImageUpload';
import { MicCapture } from './MicCapture';
import type { CaptureSend } from './types';
import { uploadMedia } from './upload';
import './capture.css';

type Mode = 'image' | 'camera' | 'microphone';

export interface CaptureTrayProps {
  /**
   * Called once per successful send with the stored media artifact the server
   * returned (kind `media`). Add it to the transcript like any other artifact:
   * `<ArtifactView stored={stored} />` already renders it. Never called for a
   * discarded, failed or denied capture.
   */
  onArtifact: (stored: StoredArtifact) => void;
  /**
   * How one capture leaves the browser. Default: POST /api/media (`uploadMedia`).
   * Campaign 006 can pass a wrapper that also requests a transcript.
   */
  send?: CaptureSend;
}

/**
 * The one entry point for person-supplied media: a row of three separate
 * buttons (Add picture, Camera, Microphone) and the open control below them.
 * Self-contained: it needs no props from the session, owns its own permission
 * and device state, and brings its own stylesheet (structural only).
 *
 * Mounting: render it once in the encounter shell, in the composer area just
 * above the message form, outside the `<form>` so its buttons never submit the
 * draft. It never disables or reads the message box, so typing stays usable
 * when a device is denied or missing.
 *
 * Camera and microphone are never requested together. Only one control is open
 * at a time, so opening another closes (and releases) the first. Unmounting the
 * tray stops every track.
 */
export function CaptureTray({ onArtifact, send = uploadMedia }: CaptureTrayProps) {
  const [mode, setMode] = useState<Mode>();
  const close = () => setMode(undefined);
  const shared = { send, onSent: onArtifact };
  const toggle = (m: Mode) => setMode((cur) => (cur === m ? undefined : m));

  return (
    <div className="capture-panel">
      <div className="capture-modes" role="group" aria-label="Add something to show">
        <button type="button" aria-pressed={mode === 'image'} onClick={() => toggle('image')}>Add picture</button>
        <button type="button" aria-pressed={mode === 'camera'} onClick={() => toggle('camera')}>Camera</button>
        <button type="button" aria-pressed={mode === 'microphone'} onClick={() => toggle('microphone')}>Microphone</button>
      </div>
      {mode === 'image' ? <ImageUpload {...shared} /> : null}
      {mode === 'camera' ? <CameraCapture {...shared} onClose={close} /> : null}
      {mode === 'microphone' ? <MicCapture {...shared} onClose={close} /> : null}
    </div>
  );
}
