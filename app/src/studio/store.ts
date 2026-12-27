import { create } from "zustand";
import { LogData } from "./core/source.ts";
import { matchPeriods } from "./core/match.ts";
import type { LogIndex } from "./core/wpilog.ts";
import { LiveLog, sameLiveEpoch } from "./core/live.ts";
import { convertHootChild, hootToWPILog } from "./hoot";
import { hootChildNote } from "./core/embedded.ts";
import { SessionWriter } from "./core/liveArchive.ts";
import { NT4Recorder, robotAddress, type LiveState } from "./core/nt4.ts";
import { dashboardFor } from "./core/dsDashboard.ts";
import { discardOld, sidebarWanted, wantedTopics } from "./liveControl.ts";
import { PhoenixRecorder } from "./core/phoenix.ts";
import { phoenixTransport } from "./phoenixTransport.ts";
import { usePrefs } from "./prefs.ts";
import { stepCycle } from "./timeSelection.ts";
import {
  activeDashboard,
  addPane,
  addSignal,
  emptyDashboard,
  emptyWorkspace,
  fitWorkspace,
  migrateStarter,
  movePane,
  parseWorkspace,
  removePane,
  replaceSignal,
  resizeSplit,
  editDashboard,
  updateDashboard,
  updatePane,
  type Dashboard,
  type FieldRole,
  type Pane,
  type PaneKind,
  type PaneSignal,
  type Side,
  type Workspace,
  newId,
} from "./core/layout.ts";
import type { ComputedDef } from "./core/computed.ts";

const WORKSPACE_KEY = "mayhem.studio.workspace.v1";
const CLOSED_KEY = "mayhem.studio.closedDashboards.v1";
/** How many closed dashboards can be reopened (DogLog keeps 25). */
const MAX_CLOSED = 25;
/** Edits closer together than this are one undo step (dragging a divider, typing an axis range). */
const UNDO_MERGE_MS = 500;
const MAX_UNDO = 100;
export interface NoticeAction {
  label: string;
  run: () => void;
}
export const LOCKED_NOTICE = "This dashboard is locked. Unlock it from its tab menu to change its panes.";
/** The index each opened log was read with, so another window (a pop-out) can show the same log without reading it again. */
export const logIndexes = new WeakMap<LogData, LogIndex>();
export const MAX_STUDIO_BYTES = 1024 * 1024 * 1024;

function loadWorkspace(): Workspace {
  try {
    const raw = localStorage.getItem(WORKSPACE_KEY);
    const saved = raw ? JSON.parse(raw) : null;
    const parsed = parseWorkspace(saved);
    if (parsed) return saved.blankStart ? parsed : migrateStarter(parsed);
  } catch {
    /* storage blocked or corrupt: start fresh */
  }
  return emptyWorkspace();
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
let unsaved: Workspace | null = null;
function writeWorkspace() {
  clearTimeout(saveTimer);
  if (!unsaved) return;
  try {
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify({ ...unsaved, blankStart: true }));
  } catch {
    /* storage full or blocked: the workspace stays in memory */
  }
  unsaved = null;
}
function saveWorkspace(w: Workspace) {
  unsaved = w;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeWorkspace, 250);
}
// An edit made just before the window closes or reloads is kept.
if (typeof window !== "undefined") window.addEventListener("pagehide", writeWorkspace);

/** A closed dashboard, kept to reopen where it was. */
export interface ClosedDashboard {
  dashboard: Dashboard;
  index: number;
}

function loadClosed(): ClosedDashboard[] {
  try {
    const raw = JSON.parse(localStorage.getItem(CLOSED_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((c) => c && typeof c.index === "number" && c.dashboard && typeof c.dashboard.id === "string" && typeof c.dashboard.panes === "object") : [];
  } catch {
    return [];
  }
}

function saveClosed(list: ClosedDashboard[]) {
  try {
    localStorage.setItem(CLOSED_KEY, JSON.stringify(list));
  } catch {
    /* storage full or blocked: reopening works until the app closes */
  }
}

/** Per dashboard: earlier versions to undo to, versions undone, and when the last edit was recorded. */
interface History {
  undo: Dashboard[];
  redo: Dashboard[];
  at: number;
  /** What the last recorded edit changed (see changeKind), to merge a run of the same edit. */
  kind: string;
}
const histories = new Map<string, History>();
const historyOf = (id: string) => {
  let h = histories.get(id);
  if (!h) histories.set(id, (h = { undo: [], redo: [], at: 0, kind: "" }));
  return h;
};
/** When a dashboard was last closed: Undo right after closing one reopens it. */
let closedAt = 0;

/** What an edit changed: the layout, which panes, which settings. Quick edits of the same layout or panes (a
 * drag) are one step. */
function changeKind(a: Dashboard, b: Dashboard): string {
  const parts: string[] = [];
  if (a.root !== b.root) parts.push("layout");
  if (a.panes !== b.panes) {
    const ids = new Set([...Object.keys(a.panes), ...Object.keys(b.panes)]);
    parts.push(...[...ids].filter((id) => a.panes[id] !== b.panes[id]).sort());
  }
  // Settings changed with one action each are never merged.
  for (const k of ["name", "color", "folder", "computed"] as const) if (a[k] !== b[k]) parts.push(`${k}:${performance.now()}`);
  return parts.join(" ");
}

/** Whether `b` differs from `a` only in being locked or unlocked (not an undo step, as in DogLog). */
const onlyLockChanged = (a: Dashboard, b: Dashboard) =>
  a.locked !== b.locked && a.root === b.root && a.panes === b.panes && a.name === b.name && a.color === b.color && a.folder === b.folder && a.computed === b.computed;

export interface Bookmark {
  id: string;
  t: number;
  label: string;
}

export interface LiveStatus {
  /** What the person typed: a team number, "sim", or an address. */
  address: string;
  host: string;
  state: LiveState;
  detail?: string;
  /** The cursor and graphs follow the newest data. Seeking or zooming stops following. */
  following: boolean;
  /** The recording reached Studio's 1 GB limit: new values are no longer recorded. */
  full?: boolean;
  /** Where the data comes from: NetworkTables (default) or the robot's Phoenix Diagnostics server. */
  source?: LiveSource;
}

/** NetworkTables, Phoenix Diagnostics, SystemCore's own diagnostics, or the FIRST Driver Station on this computer. */
export type LiveSource = "nt" | "phoenix" | "systemcore" | "ds";

/** The NetworkTables servers beside the robot program's. Both only publish: nothing can be sent to them. */
const SOURCE_PORT: Partial<Record<LiveSource, number>> = { systemcore: 6810, ds: 6767 };
const SOURCE_NAME: Record<LiveSource, string> = { nt: "Live", phoenix: "Phoenix", systemcore: "SystemCore", ds: "Driver Station" };

export interface StudioState {
  log: LogData | null;
  /** Set while recording from a robot over NetworkTables. */
  live: LiveStatus | null;
  status: "empty" | "loading" | "ready" | "error";
  error?: string;
  loadMs?: number;
  time: number;
  playing: boolean;
  /** Playback loops: within the selection when there is one, else the visible range (AdvantageScope loops the visible range). */
  loop: boolean;
  speed: number;
  /** Visible time range shared by every graph. */
  range: [number, number];
  selection: [number, number] | null;
  /** The graphs' time range stays put: seeking outside it and playing past it don't move it. */
  rangeLocked: boolean;
  workspace: Workspace;
  /** Closed dashboards, most recent last (they survive restarts). */
  closed: ClosedDashboard[];
  focused: string | null;
  bookmarks: Bookmark[];
  /** The time under the pointer on a line graph, the timeline, a table or a console; views preview it while not
   * playing (see timeSelection.ts). */
  hover: number | null;
  /** No time is selected (AdvantageScope's idle mode, after a right-click): `time` keeps the last one for playback
   * and stepping, cursors are hidden, and views follow the pointer. */
  idle: boolean;
  /** A short message shown for a moment (a change a locked dashboard refused); `at` tells repeats apart. */
  /** A short message at the bottom of the window; `action` is a button on it (Undo, Unlock). */
  notice: { text: string; at: number; locked: boolean; action?: NoticeAction } | null;

  /** `extra`: files opened with this one (the other half of a .dslog/.dsevents pair). */
  openBuffer(name: string, buffer: ArrayBuffer, extra?: { name: string; buffer: ArrayBuffer }[]): Promise<LogData>;
  /** Connects to a robot (team number, "sim" or address) and shows its NetworkTables data as it arrives. */
  connectLive(address: string, opts?: { source?: LiveSource }): void;
  disconnectLive(): void;
  /** Follow the newest data again (or stop following). */
  followLive(on: boolean): void;
  /** The live session so far as .wpilog bytes. */
  liveBytes(): Uint8Array | null;
  closeLog(): void;
  /** "Add log": merges more logs (each a list of files: a .dslog with its .dsevents, or one file) into the open
   * log under /Log1, /Log2…, lined up by enabled time as AdvantageScope does. With no log open, several logs
   * open together under /Log0, /Log1…. */
  addLogs(logs: { name: string; buffer: ArrayBuffer }[][], opts?: { fresh?: boolean }): Promise<LogData>;
  seek(t: number): void;
  /** Clears the selected time (right-click on a graph, the timeline, a table or console), as AdvantageScope does.
   * Does nothing while playing or following live. */
  deselect(): void;
  /** ←/→: to the next or previous AdvantageKit cycle (its /Timestamp records), else 20 ms. */
  stepCycle(forward: boolean): void;
  setPlaying(playing: boolean): void;
  setSpeed(speed: number): void;
  setLoop(loop: boolean): void;
  setRange(t0: number, t1: number): void;
  setRangeLocked(locked: boolean): void;
  zoomAll(): void;
  /** Zooms to when the robot was enabled (AdvantageScope's Ctrl+\\); false when the log has no enabled data. */
  zoomEnabled(): boolean;
  /** Zooms to the selection; false when nothing is selected. */
  zoomSelection(): boolean;
  /** Zooms in (factor < 1) or out around a time, keeping that time under the pointer. */
  zoomAround(t: number, factor: number): void;
  setSelection(sel: [number, number] | null): void;
  setHover(t: number | null): void;
  setWorkspace(w: Workspace): void;
  /** Changes a dashboard. A locked one refuses changes to its panes and layout (not its name, color, folder,
   * lock or view settings) and says so; returns whether the change was made. */
  changeDashboard(f: (d: Dashboard) => Dashboard, id?: string): boolean;
  notify(text: string, opts?: { action?: NoticeAction; locked?: boolean }): void;
  selectDashboard(id: string): void;
  newDashboard(name?: string, auto?: boolean): Dashboard;
  /** Closes (deletes) a dashboard; it can be reopened with `reopenDashboard` or undone. */
  deleteDashboard(id: string): void;
  /** Reopens the most recently closed dashboard where it was; null when none is closed. */
  reopenDashboard(): Dashboard | null;
  /** Undoes the active dashboard's last edit (or reopens a dashboard closed just now). "locked" when the
   * dashboard is locked, false when there is nothing to undo. */
  undo(): boolean | "locked";
  redo(): boolean | "locked";
  /** Whether the active dashboard has edits to undo / redo. */
  canUndo(): boolean;
  canRedo(): boolean;
  /** Moves a dashboard tab to `index` in the tab order (Ctrl+[ / Ctrl+] or dragging a tab). */
  moveDashboard(id: string, index: number): void;
  addPane(kind: PaneKind, opts?: { target?: string; side?: Side; signals?: PaneSignal[]; title?: string }): Pane;
  removePane(id: string): void;
  movePane(id: string, target: string, side: Side): void;
  updatePane(id: string, f: (p: Pane) => Pane): void;
  addSignal(paneId: string, signal: PaneSignal): void;
  removeSignal(paneId: string, signalId: string): void;
  /** Shows signal `id` in place of `signal`, with its color, axis, role and options. */
  replaceSignal(paneId: string, signal: { id: string; role?: FieldRole }, id: string): void;
  resize(path: number[], sizes: number[]): void;
  focus(id: string | null): void;
  addBookmark(t: number, label?: string): void;
  removeBookmark(id: string): void;
}

let worker: Worker | null = null;
let sequence = 0;
/** Counts what the person asked to show (a log opened, added or closed, a robot connected): a log that took longer
 * to read than the next request doesn't replace it. */
let shown = 0;
const pending = new Map<number, { resolve: (v: { index: LogIndex; buffer: ArrayBuffer; ms: number } & Partial<MergeReply>) => void; reject: (e: Error) => void }>();

function indexer(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL("./log.worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (event) => {
    const p = pending.get(event.data.id);
    if (!p) return;
    pending.delete(event.data.id);
    if (event.data.error) p.reject(new Error(event.data.error));
    else p.resolve(event.data);
  };
  worker.onerror = () => {
    for (const p of pending.values()) p.reject(new Error("The log reader stopped unexpectedly."));
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

/** Starts the log worker ahead of the first open (Studio calls this when it appears); harmless to call again. */
export function warmLogReader() {
  indexer();
}

type MergeReply = { index: LogIndex; buffer: ArrayBuffer; ms: number; sources: NonNullable<LogData["merge"]>["sources"]; shift: number };
function mergeInWorker(merge: { base?: { name: string; buffer: ArrayBuffer; sources: MergeReply["sources"]; shift: number }; logs: { name: string; buffer: ArrayBuffer }[][] }) {
  return new Promise<MergeReply>((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    indexer().postMessage({ id, merge }, [...(merge.base ? [merge.base.buffer] : []), ...merge.logs.flatMap((l) => l.map((f) => f.buffer))]);
  });
}

/** Runs an export in the log worker (on a copy of the log's bytes) so the page stays responsive. */
export function exportInWorker(log: LogData, options: import("./core/export.ts").ExportOptions) {
  return new Promise<string | Uint8Array>((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve: (v) => resolve((v as unknown as { result: string | Uint8Array }).result), reject });
    const buffer = log.bytes.slice(0, log.sizeBytes).buffer as ArrayBuffer;
    indexer().postMessage({ id, exportJob: { name: log.name, buffer, options } }, [buffer]);
  });
}

type IndexReply = { index: LogIndex; buffer: ArrayBuffer; ms: number; notes?: string[]; hoot?: string[] };
function indexInWorker(buffer: ArrayBuffer, gzip: boolean, name: string, extra: { name: string; buffer: ArrayBuffer }[] = []) {
  return new Promise<IndexReply>((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    indexer().postMessage({ id, buffer, gzip, name, extra }, [buffer, ...extra.map((f) => f.buffer)]);
  });
}

/** Hoot logs embedded in the log (`log:hoot` entries), converted by the host and attached under their entries;
 * without a converter (the web build) a note says where to open them. */
async function attachHootChildren(r: IndexReply): Promise<IndexReply> {
  const names = r.hoot ?? [];
  if (!names.length) return r;
  const log = new LogData("log", r.buffer, r.index);
  const children: { name: string; buffer: ArrayBuffer }[] = [];
  for (const name of names) {
    const file = log.childLogBytes(name);
    const converted = file ? await convertHootChild(name, file.bytes.buffer as ArrayBuffer) : null;
    if (converted) children.push({ name, buffer: converted });
  }
  const missing = names.filter((n) => !children.some((c) => c.name === n));
  const note = missing.length ? [hootChildNote(missing)] : [];
  if (!children.length) return { ...r, notes: [...(r.notes ?? []), ...note] };
  const out = await new Promise<IndexReply>((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    indexer().postMessage({ id, embed: { buffer: r.buffer, children } }, [r.buffer, ...children.map((c) => c.buffer)]);
  });
  return { ...out, notes: [...(r.notes ?? []), ...(out.notes ?? []), ...note] };
}

let frame = 0;
let last = 0;

/** The live session: the recorder, the log it writes, and the refresh loop that snapshots it for the views. */
let live: { recorder: NT4Recorder | PhoenixRecorder; log: LiveLog; timer: ReturnType<typeof setInterval>; seen: number; archive: SessionWriter; archivedAt: number } | null = null;
/** How often a live recording is written to storage, so it survives the app closing. */
const ARCHIVE_MS = 2000;
const archiveLive = (l: NonNullable<typeof live>) => {
  l.archivedAt = performance.now();
  const start = l.log.snapshotStart;
  return l.archive.write(l.log, Number.isFinite(l.log.latestTime) ? l.log.latestTime - start : 0);
};
const LIVE_WINDOW = 10;
const LIVE_REFRESH_MS = 100;
/** The storage id of the live recording in progress, if any. */
export const liveArchiveId = () => live?.archive.id ?? null;
/** The live session's recorder (tuning publishes through it), if connected. */
export const liveRecorder = () => live?.recorder ?? null;
// Switching between logging and low-bandwidth while connected changes the subscriptions in place.
usePrefs.subscribe((p) => live?.recorder.setMode(p.liveMode));
function stopLive() {
  if (!live) return;
  void archiveLive(live);
  clearInterval(live.timer);
  live.recorder.close();
  live = null;
}

/** The workspace with its videos where they were on the log, now that the log starts `later` seconds later. */
const moveVideos = (w: Workspace, later: number): Workspace => ({
  ...w,
  dashboards: w.dashboards.map((d) => ({
    ...d,
    panes: Object.fromEntries(Object.entries(d.panes).map(([id, p]) => [id, p.kind === "video" && typeof p.options?.offset === "number" ? { ...p, options: { ...p.options, offset: p.options.offset + later } } : p])),
  })),
});

export const useStudio = create<StudioState>((set, get) => {
  const commitWorkspace = (w: Workspace, record = true) => {
    const prev = get().workspace;
    if (record && w !== prev) {
      const now = performance.now();
      for (const d of w.dashboards) {
        const old = prev.dashboards.find((x) => x.id === d.id);
        if (!old || old === d || onlyLockChanged(old, d)) continue;
        const h = historyOf(d.id);
        const kind = changeKind(old, d);
        // A run of quick edits of the same thing (dragging a divider or an axis) is one step: keep the version
        // from before the first.
        if (!h.undo.length || now - h.at > UNDO_MERGE_MS || kind !== h.kind) {
          h.undo.push(old);
          if (h.undo.length > MAX_UNDO) h.undo.shift();
        }
        h.at = now;
        h.kind = kind;
        h.redo = [];
      }
    }
    saveWorkspace(w);
    set({ workspace: w });
  };
  /** Puts `d` in place of the dashboard with its id, keeping its lock, without recording an undo step. */
  const restore = (d: Dashboard) => {
    const w = get().workspace;
    const current = w.dashboards.find((x) => x.id === d.id);
    commitWorkspace({ ...w, dashboards: w.dashboards.map((x) => (x.id === d.id ? { ...d, locked: current?.locked } : x)) }, false);
    const focused = get().focused;
    if (focused && !d.panes[focused]) set({ focused: null });
  };
  const fitToLog = (log: LogData) => {
    const w = get().workspace;
    const next = fitWorkspace(w, (id) => !!log.signal(id));
    // Studio switching dashboards to fit a new log isn't an edit to undo.
    if (next !== w) commitWorkspace(next, false);
  };
  const tick = (now: number) => {
    const s = get();
    if (!s.playing || !s.log) return;
    const dt = last ? (now - last) / 1000 : 0;
    last = now;
    let t = s.time + dt * s.speed;
    // Looping: back to the start of the selection (or the visible range) when the cursor passes its end.
    const span = s.loop ? (s.selection ?? s.range) : null;
    if (span && span[1] - span[0] > 0.01 && t >= Math.min(span[1], s.log.end)) {
      set({ time: Math.max(s.log.start, span[0]) });
      frame = requestAnimationFrame(tick);
      return;
    }
    if (t >= s.log.end) {
      t = s.log.end;
      set({ time: t, playing: false });
      return;
    }
    const [r0, r1] = s.range;
    // Keep the cursor in view: page the graphs along when it runs off the right edge (unless the range is locked).
    const range: [number, number] = t > r1 && !s.rangeLocked ? [t - (r1 - r0) * 0.1, t + (r1 - r0) * 0.9] : s.range;
    set({ time: t, range });
    frame = requestAnimationFrame(tick);
  };
  return {
    log: null,
    live: null,
    status: "empty",
    time: 0,
    playing: false,
    speed: 1,
    loop: false,
    range: [0, 1],
    selection: null,
    rangeLocked: false,
    workspace: loadWorkspace(),
    closed: loadClosed(),
    focused: null,
    bookmarks: [],
    hover: null,
    idle: false,
    notice: null,

    async openBuffer(name, buffer, extra) {
      get().setPlaying(false);
      if (live) get().disconnectLive();
      const request = ++shown;
      set({ status: "loading", error: undefined });
      try {
        if (buffer.byteLength > MAX_STUDIO_BYTES) throw new Error(`This log is ${(buffer.byteLength / 1e9).toFixed(1)} GB; Studio opens logs up to 1 GB.`);
        // CTRE Hoot logs are converted to WPILOG by the host (the desktop app runs CTRE's owlet).
        buffer = await hootToWPILog(name, buffer);
        const head = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
        const gzip = head[0] === 0x1f && head[1] === 0x8b;
        const started = performance.now();
        const result = await attachHootChildren(await indexInWorker(buffer, gzip, name, extra));
        const log = new LogData(name, result.buffer, result.index);
        logIndexes.set(log, result.index);
        const ms = performance.now() - started;
        if (request !== shown) return log;
        fitToLog(log);
        // Embedded logs that couldn't be opened are reported in the banner; the rest of the log is open.
        const notes = result.notes?.length ? { error: result.notes.join(" ") } : {};
        set({ log, status: "ready", loadMs: ms, time: log.start, idle: false, range: [log.start, log.end || log.start + 1], selection: null, bookmarks: [], ...notes });
        return log;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (request === shown) set({ status: get().log ? "ready" : "error", error: message });
        throw e;
      }
    },
    connectLive(address, opts) {
      shown++;
      stopLive();
      get().setPlaying(false);
      const source: LiveSource = opts?.source ?? "nt";
      const at = robotAddress(source === "ds" ? "localhost" : address, SOURCE_PORT[source]);
      // Show the port only when it isn't NetworkTables' usual one (a simulator moved to another port, say).
      const host = at.port === (SOURCE_PORT[source] ?? 5810) ? at.host : `${at.host}:${at.port}`;
      const log = new LiveLog(source === "ds" ? SOURCE_NAME.ds : `${SOURCE_NAME[source]} · ${host}`);
      const status: LiveStatus = { address, host, state: "connecting", following: true, ...(source === "nt" ? {} : { source }) };
      set({ live: status, log: null, status: "loading", error: undefined, selection: null, bookmarks: [], loadMs: undefined, idle: false });
      const onState = (state: LiveState, detail?: string) => {
        const l = get().live;
        // The recorder reports "connecting" from its constructor, before `live` is set.
        if (l && (!live || live.log === log)) set({ live: { ...l, state, detail } });
      };
      const mode = usePrefs.getState().liveMode;
      const recorder = source === "phoenix" ? new PhoenixRecorder({ address, log, mode, onState, transport: phoenixTransport() }) : new NT4Recorder({ address: `${at.host}:${at.port}`, log, mode, onState, ...(source === "ds" ? { prefix: "DS:" } : {}) });
      const refresh = () => {
        const s = get();
        if (!live || !s.live) return;
        const now = recorder.serverNow();
        const latest = log.latestTime;
        if (!Number.isFinite(latest)) return;
        const end = Math.max(latest, now ?? latest);
        // Nothing new and not following: keep the same snapshot (no redraws while someone reads a graph).
        if (performance.now() - live.archivedAt > ARCHIVE_MS) void archiveLive(live);
        const prefs = usePrefs.getState();
        const l = live;
        // The archive takes everything up to now before older data leaves memory.
        discardOld(log, prefs.discardMinutes, () => void archiveLive(l));
        if (prefs.liveMode === "lowBandwidth") recorder.setWanted(wantedTopics(s.workspace, s.log, [...recorder.tuned().keys(), ...sidebarWanted()]));
        if (live.seen === log.version && !s.live.following) return;
        live.seen = log.version;
        const next = log.snapshot(end, { keepEmpty: prefs.liveMode === "lowBandwidth" });
        next.define(definitions(s.workspace));
        if (s.log && sameLiveEpoch(s.log, next)) next.adoptCaches(s.log);
        const first = !s.log;
        if (first) fitToLog(next);
        if (log.full && !s.live.full) set({ live: { ...s.live, full: true } });
        if (s.live.following) {
          const width = first ? LIVE_WINDOW : Math.max(1, Math.min(s.range[1] - s.range[0], 600));
          // Fill the window from the left until there is a window's worth of data, then scroll.
          const range: [number, number] = end - next.start < width ? [next.start, next.start + width] : [end - width, end];
          set({ log: next, status: "ready", time: end, range });
        } else set({ log: next, status: "ready" });
      };
      live = { recorder, log, timer: setInterval(refresh, LIVE_REFRESH_MS), seen: -1, archive: new SessionWriter(log.name), archivedAt: performance.now() };
    },
    disconnectLive() {
      const l = get().live;
      stopLive();
      if (!l) return;
      // Keep what was recorded on screen to look through; it's an ordinary log now.
      set({ live: null, status: get().log ? "ready" : "empty" });
    },
    followLive(on) {
      const l = get().live;
      if (l && l.following !== on) set({ live: { ...l, following: on }, ...(on ? { idle: false } : {}) });
    },
    liveBytes() {
      return live ? live.log.bytes() : null;
    },
    async addLogs(logs, opts) {
      if (opts?.fresh && live) get().disconnectLive();
      const s = get();
      if (live || s.live) throw new Error("Logs can't be added to a live session. Disconnect first, then add logs to what was recorded.");
      if (!logs.length) throw new Error("No log to add.");
      const base = opts?.fresh ? null : s.log;
      if (!base && logs.length === 1) return get().openBuffer(logs[0][0].name, logs[0][0].buffer, logs[0].slice(1));
      const total = (base?.sizeBytes ?? 0) * 2 + logs.flat().reduce((n, f) => n + f.buffer.byteLength, 0);
      if (total > MAX_STUDIO_BYTES * 1.5) throw new Error("Together these logs are too large for Studio (it opens up to 1 GB).");
      s.setPlaying(false);
      const request = ++shown;
      set({ status: "loading", error: undefined });
      try {
        const started = performance.now();
        const result = await mergeInWorker({
          ...(base ? { base: { name: base.name, buffer: base.bytes.slice(0, base.sizeBytes).buffer as ArrayBuffer, sources: base.merge?.sources ?? [], shift: base.merge?.shift ?? 0 } } : {}),
          logs,
        });
        const name = base ? `${base.merge?.sources[0]?.name ?? base.name} + ${result.sources.length - 1} more` : `${logs[0][0].name} + ${logs.length - 1} more`;
        const log = new LogData(name, result.buffer, result.index);
        logIndexes.set(log, result.index);
        log.merge = { sources: result.sources, shift: result.shift };
        if (request !== shown) return log;
        fitToLog(log);
        // Keep the cursor and view on the same moment when the open log moved later to fit the new one.
        const moved = result.shift - (base?.merge?.shift ?? 0);
        const t = base ? s.time + moved : log.start;
        // Videos too: their offsets count from the log's start, which the new log can move.
        const later = base ? log.start - moved - base.start : 0;
        if (later) commitWorkspace(moveVideos(get().workspace, later), false);
        set({
          log,
          status: "ready",
          loadMs: performance.now() - started,
          time: Math.min(log.end, Math.max(log.start, t)),
          range: base ? [s.range[0] + moved, s.range[1] + moved] : [log.start, log.end || log.start + 1],
          selection: base && s.selection ? [s.selection[0] + moved, s.selection[1] + moved] : null,
          bookmarks: base ? s.bookmarks.map((b) => ({ ...b, t: b.t + moved })) : [],
        });
        return log;
      } catch (e) {
        if (request === shown) set({ status: get().log ? "ready" : "error", error: e instanceof Error ? e.message : String(e) });
        throw e;
      }
    },
    closeLog() {
      shown++;
      stopLive();
      set({ live: null });
      get().setPlaying(false);
      set({ log: null, status: "empty", error: undefined, selection: null, bookmarks: [] });
    },
    seek(t) {
      const s = get();
      const log = s.log;
      if (!log) return;
      s.followLive(false);
      const time = Math.min(log.end, Math.max(log.start, t));
      set({ time, idle: false });
      // Seeking outside the graphs' range pans it to center the cursor, keeping its width (DogLog and
      // AdvantageScope); seeking inside it leaves it alone.
      const [r0, r1] = s.range;
      if (!s.rangeLocked && (time < r0 || time > r1)) s.setRange(time - (r1 - r0) / 2, time + (r1 - r0) / 2);
    },
    deselect() {
      const s = get();
      if (s.playing || s.live?.following || s.idle) return;
      set({ idle: true });
    },
    stepCycle(forward) {
      const s = get();
      if (!s.log) return;
      s.seek(stepCycle(s.log, s.time, forward));
    },
    setPlaying(playing) {
      const s = get();
      if (playing === s.playing) return;
      cancelAnimationFrame(frame);
      if (playing && s.log) {
        // Playing back a live session starts from the cursor, so it stops following.
        s.followLive(false);
        if (s.time >= s.log.end) set({ time: s.log.start });
        last = 0;
        set({ playing: true, idle: false });
        frame = requestAnimationFrame(tick);
      } else set({ playing: false });
    },
    setSpeed(speed) {
      set({ speed: Math.min(16, Math.max(0.0625, speed)) });
    },
    setRange(t0, t1) {
      const log = get().log;
      if (!log) return;
      get().followLive(false);
      const span = Math.max(0.001, t1 - t0);
      const full = Math.max(0.001, log.end - log.start);
      const width = Math.min(span, full * 1.02);
      let a = t0;
      a = Math.max(log.start - full * 0.01, Math.min(a, log.end + full * 0.01 - width));
      set({ range: [a, a + width] });
    },
    setRangeLocked(rangeLocked) {
      set({ rangeLocked });
    },
    setLoop(loop) {
      set({ loop });
    },
    zoomEnabled() {
      const log = get().log;
      if (!log) return false;
      const periods = matchPeriods(log);
      if (!periods.length) return false;
      const a = periods[0].start,
        b = periods[periods.length - 1].end;
      get().setRange(a, b > a ? b : log.end);
      return true;
    },
    zoomSelection() {
      const sel = get().selection;
      if (!sel || sel[1] - sel[0] <= 0) return false;
      get().setRange(sel[0], sel[1]);
      return true;
    },
    zoomAround(t, factor) {
      const [r0, r1] = get().range;
      const f = Math.min(10, Math.max(0.05, factor));
      get().setRange(t - (t - r0) * f, t + (r1 - t) * f);
    },
    zoomAll() {
      const log = get().log;
      if (log) set({ range: [log.start, log.end || log.start + 1] });
    },
    setSelection(selection) {
      set({ selection: selection && selection[1] < selection[0] ? [selection[1], selection[0]] : selection });
    },
    setHover(hover) {
      set({ hover });
    },
    setWorkspace(w) {
      commitWorkspace(w);
    },
    changeDashboard(f, id) {
      const w = get().workspace;
      const r = editDashboard(w, id ?? w.active, f);
      if (r.refused) {
        get().notify(LOCKED_NOTICE);
        return false;
      }
      if (r.workspace !== w) commitWorkspace(r.workspace);
      return true;
    },
    notify(text, opts = {}) {
      set({ notice: { text, at: Date.now(), locked: opts.locked ?? text === LOCKED_NOTICE, ...(opts.action ? { action: opts.action } : {}) } });
    },
    selectDashboard(id) {
      const w = get().workspace;
      if (w.dashboards.some((d) => d.id === id)) commitWorkspace({ ...w, active: id });
    },
    newDashboard(name, auto) {
      const w = get().workspace;
      const log = get().log;
      const taken = new Set(w.dashboards.map((d) => d.name));
      let label = name ?? "Dashboard";
      for (let i = 2; !name && taken.has(label); i++) label = `Dashboard ${i}`;
      const d = auto && log ? dashboardFor(log, label) : emptyDashboard(label);
      commitWorkspace({ ...w, dashboards: [...w.dashboards, d], active: d.id });
      return d;
    },
    moveDashboard(id, index) {
      const w = get().workspace;
      const from = w.dashboards.findIndex((d) => d.id === id);
      if (from < 0) return;
      const list = [...w.dashboards];
      const [moved] = list.splice(from, 1);
      list.splice(Math.max(0, Math.min(list.length, index)), 0, moved);
      commitWorkspace({ ...w, dashboards: list });
    },
    deleteDashboard(id) {
      const w = get().workspace;
      const index = w.dashboards.findIndex((d) => d.id === id);
      if (index < 0) return;
      const rest = w.dashboards.filter((d) => d.id !== id);
      if (!rest.length) rest.push(emptyDashboard("Main"));
      // The neighbor takes its place, as closing a tab does.
      const next = rest[Math.min(index, rest.length - 1)];
      const closed = [...get().closed, { dashboard: w.dashboards[index], index }].slice(-MAX_CLOSED);
      saveClosed(closed);
      closedAt = performance.now();
      set({ closed });
      commitWorkspace({ ...w, dashboards: rest, active: w.active === id ? next.id : w.active });
    },
    reopenDashboard() {
      const closed = [...get().closed];
      const last = closed.pop();
      if (!last) return null;
      saveClosed(closed);
      set({ closed });
      closedAt = 0;
      const w = get().workspace;
      // Reopened under a new id if another dashboard took its id meanwhile (an import).
      const d = w.dashboards.some((x) => x.id === last.dashboard.id) ? { ...last.dashboard, id: newId("dash") } : last.dashboard;
      const list = [...w.dashboards];
      list.splice(Math.max(0, Math.min(list.length, last.index)), 0, d);
      commitWorkspace({ ...w, dashboards: list, active: d.id });
      return d;
    },
    undo() {
      const w = get().workspace;
      const d = activeDashboard(w);
      const h = histories.get(d.id);
      // Undo right after closing a dashboard reopens it.
      if (closedAt && get().closed.length && closedAt > (h?.at ?? 0)) return !!get().reopenDashboard();
      if (!h?.undo.length) return false;
      if (d.locked) return "locked";
      const prev = h.undo.pop()!;
      h.redo.push(d);
      // Not merged with the next edit; and newer than any dashboard closed before, so Undo keeps undoing here.
      h.at = performance.now();
      h.kind = "undo";
      restore(prev);
      return true;
    },
    redo() {
      const d = activeDashboard(get().workspace);
      const h = histories.get(d.id);
      if (!h?.redo.length) return false;
      if (d.locked) return "locked";
      const next = h.redo.pop()!;
      h.undo.push(d);
      // Not merged with the next edit; and newer than any dashboard closed before, so Undo keeps undoing here.
      h.at = performance.now();
      h.kind = "undo";
      restore(next);
      return true;
    },
    canUndo() {
      const d = activeDashboard(get().workspace);
      return !!histories.get(d.id)?.undo.length || (!!closedAt && get().closed.length > 0);
    },
    canRedo() {
      return !!histories.get(activeDashboard(get().workspace).id)?.redo.length;
    },
    addPane(kind, opts = {}) {
      const w = get().workspace;
      const d = activeDashboard(w);
      const r = addPane(d, kind, opts);
      if (d.locked) {
        get().notify(LOCKED_NOTICE);
        return r.pane;
      }
      commitWorkspace(updateDashboard(w, d.id, () => r.dashboard));
      set({ focused: r.pane.id });
      return r.pane;
    },
    removePane(id) {
      get().changeDashboard((d) => removePane(d, id));
      if (get().focused === id) set({ focused: null });
    },
    movePane(id, target, side) {
      get().changeDashboard((d) => movePane(d, id, target, side));
    },
    updatePane(id, f) {
      get().changeDashboard((d) => updatePane(d, id, f));
    },
    addSignal(paneId, signal) {
      get().updatePane(paneId, (p) => addSignal(p, signal));
    },
    removeSignal(paneId, signalId) {
      get().updatePane(paneId, (p) => ({ ...p, signals: p.signals.filter((s) => s.id !== signalId) }));
    },
    replaceSignal(paneId, signal, id) {
      get().updatePane(paneId, (p) => replaceSignal(p, signal, id));
    },
    resize(path, sizes) {
      get().changeDashboard((d) => resizeSplit(d, path, sizes));
    },
    focus(id) {
      set({ focused: id });
    },
    addBookmark(t, label) {
      const marks = get().bookmarks;
      set({ bookmarks: [...marks, { id: newId("mark"), t, label: label ?? `Mark ${marks.length + 1}` }].sort((a, b) => a.t - b.t) });
    },
    removeBookmark(id) {
      set({ bookmarks: get().bookmarks.filter((b) => b.id !== id) });
    },
  };
});

export const currentDashboard = () => activeDashboard(useStudio.getState().workspace);

/** The computed entries the active dashboard defines. */
function definitions(w: Workspace): ComputedDef[] {
  return activeDashboard(w).computed ?? [];
}

// The log on screen has the active dashboard's computed entries: a new log (opened, merged, from a pop-out's
// main window) or a dashboard change that defines other ones gives the views a log that has them.
useStudio.subscribe((s, prev) => {
  if (!s.log || (s.log === prev.log && s.workspace === prev.workspace)) return;
  const defs = definitions(s.workspace);
  if (s.log.definedKey === (defs.length ? JSON.stringify(defs) : "")) return;
  const next = s.log.withDefinitions(defs);
  const index = logIndexes.get(s.log);
  if (index) logIndexes.set(next, index);
  useStudio.setState({ log: next });
});
