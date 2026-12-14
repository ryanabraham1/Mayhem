/** What Studio's video pane needs from its host to load videos from the internet. The desktop app downloads
 * YouTube videos with yt-dlp and asks The Blue Alliance for match videos (app/src-tauri/src/video.rs); the
 * web build has no host, so it opens local video files only. Web-safe: no desktop imports. */

export interface VideoJob {
  state: "starting" | "downloading" | "done" | "error" | "cancelled";
  /** 0–1 while downloading. */
  progress: number;
  detail?: string | null;
  bytes?: number | null;
}

export interface VideoHost {
  /** Starts downloading a YouTube video (a link or id); returns a job id to poll. */
  download(url: string): Promise<string>;
  job(id: string): Promise<VideoJob>;
  cancel(id: string): Promise<void>;
  /** The downloaded video's bytes. */
  read(id: string): Promise<ArrayBuffer>;
  /** A GET on The Blue Alliance's API v3 (events/<year>, event/<key>, match/<key>), as JSON text. */
  tba(path: string, key: string): Promise<string>;
  /** YouTube videos' titles, null where unknown. */
  titles(ids: string[]): Promise<(string | null)[]>;
}

let host: VideoHost | null = null;
/** Set by Studio's host (StudioApp registers `host.video`); null removes it. */
export function setVideoHost(next: VideoHost | null) {
  host = next;
}
export const videoHost = () => host;
