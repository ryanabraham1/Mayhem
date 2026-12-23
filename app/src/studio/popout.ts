/** Pop-out windows: a pane or a whole dashboard in a window of its own (a second monitor), kept in step with
 * the main window. The main window (the hub) owns the log and playback; pop-outs show the same log, follow its
 * cursor, range, selection and playback, and send back what is done in them (seeking, zooming, editing the
 * dashboard). They talk over a BroadcastChannel, which every window of the app's origin shares: browser
 * windows, and the desktop app's webview windows. Web-safe: the desktop window is opened by the host. */
import { useEffect } from "react";
import { LogData } from "./core/source.ts";
import { parseWorkspace, type Workspace } from "./core/layout.ts";
import type { LogIndex } from "./core/wpilog.ts";
import { logIndexes, useStudio, type StudioState } from "./store";

const CHANNEL = "mayhem-studio-windows";
export const POPOUT_PARAM = "studio-popout";

export interface PopoutTarget {
  /** This window's id. */
  id: string;
  dashboard: string;
  /** A single pane of the dashboard; the whole dashboard when absent. */
  pane?: string;
}

/** The pop-out this page is, from its address (?studio-popout=<id>&dash=<id>&pane=<id>), or null. */
export function popoutTarget(search = typeof location === "undefined" ? "" : location.search): PopoutTarget | null {
  const q = new URLSearchParams(search);
  const id = q.get(POPOUT_PARAM);
  const dashboard = q.get("dash");
  if (!id || !dashboard) return null;
  return { id, dashboard, ...(q.get("pane") ? { pane: q.get("pane")! } : {}) };
}

/** The address of a pop-out of this page. */
export function popoutUrl(target: PopoutTarget, base = location.href): string {
  const url = new URL(base);
  url.hash = "";
  url.search = "";
  url.searchParams.set(POPOUT_PARAM, target.id);
  url.searchParams.set("dash", target.dashboard);
  if (target.pane) url.searchParams.set("pane", target.pane);
  return url.toString();
}

/** Opens a window for a pop-out; the desktop app supplies one that makes a native window. */
export type WindowOpener = (url: string, label: string, title: string) => Promise<void>;
let opener: WindowOpener | null = null;
export function setWindowOpener(next: WindowOpener | null) {
  opener = next;
}

/** Opens a pane (or, without one, the dashboard) in its own window. Returns the window's id. */
export async function popOut(dashboard: string, pane?: string, title = "Studio"): Promise<string> {
  const id = `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const url = popoutUrl({ id, dashboard, pane });
  const label = `studio-popout-${id}`;
  if (opener) await opener(url, label, title);
  else {
    const w = window.open(url, label, "popup,width=960,height=680");
    if (!w) throw new Error("The browser blocked the new window. Allow pop-ups for this page and try again.");
  }
  return id;
}

/** What the windows keep the same. */
const SHARED = ["time", "idle", "playing", "speed", "range", "selection", "hover", "loop"] as const;
type Shared = Pick<StudioState, (typeof SHARED)[number]>;

type Message =
  | { type: "hello"; from: string }
  | { type: "bye"; from: string }
  | { type: "log"; to?: string; log: { name: string; buffer: ArrayBuffer; index: LogIndex; merge?: LogData["merge"]; zero?: number } | null; live: string | null }
  | { type: "state"; from: string; state: Partial<Shared> }
  | { type: "workspace"; from: string; workspace: Workspace }
  | { type: "theme"; theme?: string; accent?: string; custom?: string }
  | { type: "video"; from: string; pane: string; video: SharedVideo | null };

/** A video loaded in one window, so a pop-out of its pane shows it too: the file itself or where it is on disk. */
export interface SharedVideo {
  name: string;
  blob?: Blob;
  path?: string;
}

const channel = () => (typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL));

function changed(s: StudioState, prev: StudioState): Partial<Shared> | null {
  let out: Partial<Shared> | null = null;
  for (const k of SHARED) if (s[k] !== prev[k]) (out ??= {})[k] = s[k] as never;
  return out;
}

const pick = (s: StudioState): Shared => Object.fromEntries(SHARED.map((k) => [k, s[k]])) as unknown as Shared;

function themeNow() {
  const d = document.documentElement.dataset;
  return { theme: d.theme, accent: d.accent, custom: d.custom };
}

/** Videos loaded in this window, by pane id; pop-outs of a video pane ask for them. */
export const sharedVideos = new Map<string, SharedVideo>();
const videoListeners = new Set<(pane: string, video: SharedVideo | null) => void>();
let postVideo: ((pane: string, video: SharedVideo | null) => void) | null = null;
/** A video pane loaded (or closed) a video: other windows showing that pane load it too. */
export function shareVideo(pane: string, video: SharedVideo | null) {
  if (video) sharedVideos.set(pane, video);
  else sharedVideos.delete(pane);
  postVideo?.(pane, video);
}
/** Called when another window shares a video for a pane. */
export function onSharedVideo(listener: (pane: string, video: SharedVideo | null) => void) {
  videoListeners.add(listener);
  return () => void videoListeners.delete(listener);
}

const hubPopouts = new Set<string>();
/** The pop-out windows linked to this (main) window, by id. */
export const openPopouts = () => [...hubPopouts];

/** The main window's side: answers pop-outs with the log and keeps them in step. */
export function useHubSync() {
  useEffect(() => {
    const ch = channel();
    if (!ch) return;
    const popouts = hubPopouts;
    popouts.clear();
    let applying = false;
    const sendLog = (to?: string) => {
      const s = useStudio.getState();
      const log = s.log && !s.live ? { name: s.log.name, buffer: s.log.bytes.slice(0, s.log.sizeBytes).buffer as ArrayBuffer, index: s.log.index, merge: s.log.merge, zero: s.log.zero } : null;
      ch.postMessage({ type: "log", to, log, live: s.live?.address ?? null } satisfies Message);
    };
    postVideo = (pane, video) => ch.postMessage({ type: "video", from: "hub", pane, video } satisfies Message);
    const unsubscribe = useStudio.subscribe((s, prev) => {
      if (applying) return;
      if (popouts.size && (s.log !== prev.log || s.live?.address !== prev.live?.address) && !(s.live && prev.live && s.live.address === prev.live.address)) sendLog();
      // A pop-out follows a live robot on its own; once disconnected it goes by this window's cursor again.
      const state = prev.live && !s.live ? pick(s) : changed(s, prev);
      if (state && popouts.size) ch.postMessage({ type: "state", from: "hub", state } satisfies Message);
      if (s.workspace !== prev.workspace && popouts.size) ch.postMessage({ type: "workspace", from: "hub", workspace: s.workspace } satisfies Message);
    });
    const themeWatch = new MutationObserver(() => popouts.size && ch.postMessage({ type: "theme", ...themeNow() } satisfies Message));
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-accent", "data-custom"] });
    ch.onmessage = (e: MessageEvent<Message>) => {
      const m = e.data;
      const s = useStudio.getState();
      if (m.type === "hello") {
        popouts.add(m.from);
        ch.postMessage({ type: "theme", ...themeNow() } satisfies Message);
        ch.postMessage({ type: "workspace", from: "hub", workspace: s.workspace } satisfies Message);
        sendLog(m.from);
        ch.postMessage({ type: "state", from: "hub", state: pick(s) } satisfies Message);
        for (const [pane, video] of sharedVideos) ch.postMessage({ type: "video", from: "hub", pane, video } satisfies Message);
      } else if (m.type === "bye") popouts.delete(m.from);
      else if (m.type === "state") {
        // Applied here, then sent on to every pop-out (including the one it came from: the values match).
        const { playing, ...rest } = m.state;
        if (Object.keys(rest).length) {
          if (rest.range || rest.time !== undefined) s.followLive(false);
          useStudio.setState(rest);
        }
        if (playing !== undefined) useStudio.getState().setPlaying(playing);
      } else if (m.type === "workspace") {
        const w = parseWorkspace(m.workspace);
        if (!w) return;
        applying = true;
        s.setWorkspace(w);
        applying = false;
        ch.postMessage({ type: "workspace", from: "hub", workspace: w } satisfies Message);
      } else if (m.type === "video") {
        if (m.video) sharedVideos.set(m.pane, m.video);
        else sharedVideos.delete(m.pane);
        videoListeners.forEach((l) => l(m.pane, m.video));
      }
    };
    return () => {
      postVideo = null;
      unsubscribe();
      themeWatch.disconnect();
      ch.close();
    };
  }, []);
}

/** A pop-out's side: gets the log from the main window and follows it. Returns nothing; the store fills in. */
export function usePopoutSync(target: PopoutTarget) {
  useEffect(() => {
    const ch = channel();
    if (!ch) {
      useStudio.setState({ status: "error", error: "This browser can't link windows (no BroadcastChannel)." });
      return;
    }
    let applying = false;
    let liveAddress: string | null = null;
    const apply = (f: () => void) => {
      applying = true;
      try {
        f();
      } finally {
        applying = false;
      }
    };
    postVideo = (pane, video) => ch.postMessage({ type: "video", from: target.id, pane, video } satisfies Message);
    const unsubscribe = useStudio.subscribe((s, prev) => {
      if (applying) return;
      const state = changed(s, prev);
      // A new log snapshot (this window's own live connection refreshing) moves the cursor by itself: only
      // what the person does here is sent to the main window.
      if (state && s.log === prev.log) {
        ch.postMessage({ type: "state", from: target.id, state } satisfies Message);
        // Playback runs in the main window only; this window shows what it sends back.
        if (state.playing !== undefined && s.playing) apply(() => useStudio.getState().setPlaying(false));
      }
      if (s.workspace !== prev.workspace) ch.postMessage({ type: "workspace", from: target.id, workspace: s.workspace } satisfies Message);
    });
    ch.onmessage = (e: MessageEvent<Message>) => {
      const m = e.data;
      if (m.type === "log") {
        if (m.to && m.to !== target.id) return;
        apply(() => {
          if (m.live) {
            if (liveAddress !== m.live) useStudio.getState().connectLive(m.live);
            liveAddress = m.live;
            return;
          }
          // The main window left the robot (or was never on one): so does this one.
          useStudio.getState().disconnectLive();
          liveAddress = null;
          if (m.log) {
            const log = new LogData(m.log.name, m.log.buffer, m.log.index);
            if (m.log.merge) log.merge = m.log.merge;
            if (m.log.zero !== undefined) log.zero = m.log.zero;
            logIndexes.set(log, m.log.index);
            useStudio.setState({ log, live: null, status: "ready", error: undefined });
          } else useStudio.setState({ log: null, live: null, status: "empty" });
        });
      } else if (m.type === "state" && m.from === "hub") apply(() => useStudio.setState(m.state));
      else if (m.type === "workspace" && m.from !== target.id) {
        const w = parseWorkspace(m.workspace);
        if (w) apply(() => useStudio.getState().setWorkspace(w));
      } else if (m.type === "theme") {
        if (m.theme) document.documentElement.dataset.theme = m.theme;
        if (m.accent) document.documentElement.dataset.accent = m.accent;
        if (m.custom) document.documentElement.dataset.custom = m.custom;
      } else if (m.type === "video" && m.from !== target.id) {
        if (m.video) sharedVideos.set(m.pane, m.video);
        else sharedVideos.delete(m.pane);
        videoListeners.forEach((l) => l(m.pane, m.video));
      }
    };
    useStudio.setState({ status: "loading" });
    ch.postMessage({ type: "hello", from: target.id } satisfies Message);
    const bye = () => ch.postMessage({ type: "bye", from: target.id } satisfies Message);
    window.addEventListener("pagehide", bye);
    return () => {
      bye();
      window.removeEventListener("pagehide", bye);
      postVideo = null;
      unsubscribe();
      ch.close();
    };
  }, [target.id]);
}
