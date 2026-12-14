/** Video panes on screen, by pane id, so agents (commands.ts, studio.video) can drive them like a person does:
 * load a video, sync, lock, play and step. Kept out of VideoView so the commands exist before a video pane
 * has loaded. */
export interface VideoStatus {
  pane: string;
  /** What is loaded, if anything. */
  video: string | null;
  /** Video time, seconds. */
  time: number;
  duration: number;
  fps: number;
  playing: boolean;
  /** Locked: the video follows the log's cursor. */
  locked: boolean;
  /** Video time at the log's start (meaningful when locked). */
  offset: number;
  /** What the pane is doing: downloading, syncing, or the last error. */
  status: string | null;
}

export interface VideoController {
  status(): VideoStatus;
  openYouTube(url: string): Promise<void>;
  openTba(): Promise<string[]>;
  /** Chooses one of several TBA videos offered by openTba. */
  chooseTba(index: number): Promise<void>;
  autoSync(): Promise<string>;
  setLocked(locked: boolean): void;
  play(on: boolean): void;
  step(frames: number): void;
  skip(seconds: number): void;
  seek(videoTime: number): void;
  setOffset(offset: number): void;
}

export const videoControllers = new Map<string, VideoController>();
