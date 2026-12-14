import type { VideoHost, VideoJob } from "../../studio/video/videoHost";
import type { WindowOpener } from "../../studio/popout";
import { invoke } from "../native";

/** Studio's video downloads on the desktop: yt-dlp and The Blue Alliance from the Rust side (src-tauri/src/video.rs). */
export const desktopVideoHost: VideoHost = {
  download: (url) => invoke<string>("video_download", { url }),
  job: (job) => invoke<VideoJob>("video_status", { job }),
  cancel: (job) => invoke<void>("video_cancel", { job }),
  read: async (job) => {
    const bytes = await invoke<ArrayBuffer | number[]>("video_read", { job });
    return bytes instanceof ArrayBuffer ? bytes : Uint8Array.from(bytes).buffer;
  },
  tba: (path, key) => invoke<string>("tba_get", { path, key }),
  titles: (ids) => invoke<(string | null)[]>("video_titles", { ids }),
};

/** A pop-out as its own native window (capabilities/default.json lets windows labeled studio-popout-* in). */
export const openDesktopWindow: WindowOpener = async (url, label, title) => {
  const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const window = new WebviewWindow(label, { url, title, width: 960, height: 680, minWidth: 360, minHeight: 240 });
  await new Promise<void>((resolve, reject) => {
    void window.once("tauri://created", () => resolve());
    void window.once<string>("tauri://error", (e) => reject(new Error(`The window could not open: ${String(e.payload)}`)));
  });
};
