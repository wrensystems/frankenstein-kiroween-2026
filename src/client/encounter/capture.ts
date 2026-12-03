import type { ComponentType } from 'react';
import type { StoredArtifact } from '../../shared/contracts';

/**
 * Where the camera, microphone, screen and upload entry points plug in.
 * The media specialist's src/client/capture/CaptureTray.tsx (named export
 * `CaptureTray` or default) is mounted here beside the composer; until that file
 * exists the composer simply has no capture buttons. The props below are this
 * encounter's side of the mount point: reconcile with the file's own props once
 * it lands on genesis/media. `onAttach` receives the stored media artifact after
 * the person explicitly sent it for upload; the composer shows it as attached
 * evidence and sends its ID with the next turn.
 */
export interface CaptureEntryProps {
  disabled: boolean;
  onAttach(stored: StoredArtifact): void;
}

type CaptureModule = { CaptureTray?: ComponentType<CaptureEntryProps>; default?: ComponentType<CaptureEntryProps> };

// The glob matches nothing until genesis/media lands, so no placeholder file is needed.
const modules = import.meta.glob<CaptureModule>('../capture/CaptureTray.tsx', { eager: true });
const mod = Object.values(modules)[0];

export const CaptureEntry: ComponentType<CaptureEntryProps> | undefined = mod?.CaptureTray ?? mod?.default;
