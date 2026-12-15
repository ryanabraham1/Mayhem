/** What Studio's Cameras view needs from its host: the camera recordings downloaded from Orion vision
 * coprocessors (the desktop app keeps them on disk, app/src-tauri/src/cameras.rs, and gets them on the Logs
 * page), a URL each video plays from, and a camera's frame times. The web build has no host. Web-safe: no
 * desktop imports. */

/** One camera of an Orion recording, as Orion's API describes it (`Recording.files[]`). */
export interface CameraFile {
  camera: string;
  /** The Motion JPEG MKV on the Orion; also the name `/orion/<camera>/recording/file` carries in robot logs. */
  video: string;
  /** The H.264 MP4 this computer plays. */
  mp4: string | null;
  /** `<camera>.frames.csv`: each frame's capture times. */
  index: string;
  frames: number;
  width: number;
  height: number;
  /** Robot (log) time of video time 0 in microseconds, from the first time-synced frame; null if Orion
   * never synced its clock with the robot during the recording. */
  videoStartServerUs: number | null;
}

/** An Orion recording (all its cameras), downloaded to this computer. */
export interface CameraRecording {
  id: string;
  label: string;
  /** The match the robot said it was in (`/orion/robot/match`, e.g. 2027casj_qm42), if it said. */
  match: string | null;
  /** Wall-clock start, ISO, when the Orion knew the time. */
  startedAt: string | null;
  durationS: number;
  sizeBytes: number;
  timeSynced: boolean;
  files: CameraFile[];
  /** The Orion it came from (its address and name: its NetworkTables name without `orion-`, or the address
   * typed), and when (ms since 1970). */
  host: string;
  device: string;
  downloadedAt: number;
  /** The folder it is kept in on this computer: `<device>__<id>` (two Orions can record the same match under
   * the same id). */
  key: string;
}

export interface CameraHost {
  /** The recordings downloaded to this computer. */
  list(): Promise<CameraRecording[]>;
  /** Where a camera's MP4 plays from. */
  url(recording: CameraRecording, file: CameraFile): string;
  /** Each frame's video time in microseconds, by frame index (-1 for a frame not in the CSV). */
  frameTimes(recording: CameraRecording, file: CameraFile): Promise<number[]>;
  /** The Orions connected to the robot at `robot` (its NetworkTables client list), for live video. */
  orions?(robot: string): Promise<{ name: string; host: string }[]>;
  /** An Orion's cameras: Orion's id and the nickname its NetworkTables topics use (`/orion/<nickname>/`). */
  orionCameras?(host: string): Promise<{ id: string; nickname: string }[]>;
}

/** Where an Orion camera's live preview plays from (Orion's `stream.mjpg`, docs/API.md): with Orion's own tag
 * outlines, at half size and 15 frames a second, which the robot radio can carry. */
export function orionStreamUrl(host: string, id: string): string {
  const h = host.includes(":") && !host.startsWith("[") ? host : `${host}:5800`;
  return `http://${h}/api/v1/cameras/${encodeURIComponent(id)}/stream.mjpg?overlay=1&scale=2&fps=15&quality=60`;
}

let host: CameraHost | null = null;
const listeners = new Set<() => void>();
/** Set by Studio's host (StudioApp registers `host.cameras`); null removes it. */
export function setCameraHost(next: CameraHost | null) {
  host = next;
  camerasChanged();
}
export const cameraHost = () => host;
/** The host's recordings changed (one downloaded or deleted): Cameras views list them again. */
export function camerasChanged() {
  for (const l of listeners) l();
}
export function onCamerasChanged(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
