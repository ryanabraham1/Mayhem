/** More windows of the app, side by side: each is the whole app, opened on one page (?window=<id>&page=<page>).
 * The first window does the app's background work (collecting and uploading logs, the agent bridge, update
 * checks); the others only show pages, so nothing is done twice. */

import { desktop } from "./native";

export const WINDOW_PARAM = "window";

export interface WindowStart {
  /** The page it opens on. */
  page?: string;
  /** Studio connects to the simulation running in Mayhem as it opens. */
  sim: boolean;
}

const search = () => (typeof location === "undefined" ? "" : location.search);

/** Whether this is one of the extra windows (not the app's first window). */
export function isExtraWindow(query = search()): boolean {
  return new URLSearchParams(query).has(WINDOW_PARAM);
}

/** What an extra window was opened to show; nothing for the first window. */
export function windowStart(query = search()): WindowStart {
  const q = new URLSearchParams(query);
  if (!q.has(WINDOW_PARAM)) return { sim: false };
  return { page: q.get("page") ?? undefined, sim: q.get("sim") === "1" };
}

/** The address of a new window of this page. */
export function windowUrl(id: string, start: WindowStart, base = location.href): string {
  const url = new URL(base);
  url.hash = "";
  url.search = "";
  url.searchParams.set(WINDOW_PARAM, id);
  if (start.page) url.searchParams.set("page", start.page);
  if (start.sim) url.searchParams.set("sim", "1");
  return url.toString();
}

/** Opens the app in another window, on `page`. On the desktop it is a native window (capabilities/default.json lets windows labeled mayhem-window-* in). */
export async function openAppWindow(page: string, options: { sim?: boolean; title?: string } = {}): Promise<void> {
  const id = `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const url = windowUrl(id, { page, sim: !!options.sim });
  const title = options.title ? `Mayhem · ${options.title}` : "Mayhem";
  if (desktop) {
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const w = new WebviewWindow(`mayhem-window-${id}`, { url, title, width: 1280, height: 820, minWidth: 720, minHeight: 480 });
    await new Promise<void>((resolve, reject) => {
      void w.once("tauri://created", () => resolve());
      void w.once<string>("tauri://error", (e) => reject(new Error(`The window could not open: ${String(e.payload)}`)));
    });
    return;
  }
  const w = window.open(url, `mayhem-window-${id}`, "popup,width=1280,height=820");
  if (!w) throw new Error("The browser blocked the new window. Allow pop-ups for this page and try again.");
}
