import { create } from "zustand";
import { LogData } from "./core/source.ts";
import type { LogIndex } from "./core/wpilog.ts";
import {
  activeDashboard,
  addPane,
  addSignal,
  autoDashboard,
  emptyDashboard,
  emptyWorkspace,
  movePane,
  parseWorkspace,
  removePane,
  resizeSplit,
  updateDashboard,
  updatePane,
  type Dashboard,
  type Pane,
  type PaneKind,
  type PaneSignal,
  type Side,
  type Workspace,
} from "./core/layout.ts";

const WORKSPACE_KEY = "mayhem.studio.workspace.v1";
export const MAX_STUDIO_BYTES = 1024 * 1024 * 1024;

function loadWorkspace(): Workspace {
  try {
    const raw = localStorage.getItem(WORKSPACE_KEY);
    const parsed = raw ? parseWorkspace(JSON.parse(raw)) : null;
    if (parsed) return parsed;
  } catch {
    /* storage blocked or corrupt: start fresh */
  }
  return emptyWorkspace();
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
function saveWorkspace(w: Workspace) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(WORKSPACE_KEY, JSON.stringify(w));
    } catch {
      /* storage full or blocked: the workspace stays in memory */
    }
  }, 250);
}

export interface Bookmark {
  id: string;
  t: number;
  label: string;
}

export interface StudioState {
  log: LogData | null;
  status: "empty" | "loading" | "ready" | "error";
  error?: string;
  loadMs?: number;
  time: number;
  playing: boolean;
  speed: number;
  /** Visible time range shared by every graph. */
  range: [number, number];
  selection: [number, number] | null;
  workspace: Workspace;
  focused: string | null;
  bookmarks: Bookmark[];
  hover: number | null;

  openBuffer(name: string, buffer: ArrayBuffer): Promise<LogData>;
  closeLog(): void;
  seek(t: number): void;
  setPlaying(playing: boolean): void;
  setSpeed(speed: number): void;
  setRange(t0: number, t1: number): void;
  zoomAll(): void;
  setSelection(sel: [number, number] | null): void;
  setHover(t: number | null): void;
  setWorkspace(w: Workspace): void;
  changeDashboard(f: (d: Dashboard) => Dashboard, id?: string): void;
  selectDashboard(id: string): void;
  newDashboard(name?: string, auto?: boolean): Dashboard;
  deleteDashboard(id: string): void;
  addPane(kind: PaneKind, opts?: { target?: string; side?: Side; signals?: PaneSignal[]; title?: string }): Pane;
  removePane(id: string): void;
  movePane(id: string, target: string, side: Side): void;
  updatePane(id: string, f: (p: Pane) => Pane): void;
  addSignal(paneId: string, signal: PaneSignal): void;
  removeSignal(paneId: string, signalId: string): void;
  resize(path: number[], sizes: number[]): void;
  focus(id: string | null): void;
  addBookmark(t: number, label?: string): void;
  removeBookmark(id: string): void;
}

let worker: Worker | null = null;
let sequence = 0;
const pending = new Map<number, { resolve: (v: { index: LogIndex; buffer: ArrayBuffer; ms: number }) => void; reject: (e: Error) => void }>();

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

function indexInWorker(buffer: ArrayBuffer, gzip: boolean) {
  return new Promise<{ index: LogIndex; buffer: ArrayBuffer; ms: number }>((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    indexer().postMessage({ id, buffer, gzip }, [buffer]);
  });
}

let frame = 0;
let last = 0;

export const useStudio = create<StudioState>((set, get) => {
  const commitWorkspace = (w: Workspace) => {
    saveWorkspace(w);
    set({ workspace: w });
  };
  const tick = (now: number) => {
    const s = get();
    if (!s.playing || !s.log) return;
    const dt = last ? (now - last) / 1000 : 0;
    last = now;
    let t = s.time + dt * s.speed;
    if (t >= s.log.end) {
      t = s.log.end;
      set({ time: t, playing: false });
      return;
    }
    const [r0, r1] = s.range;
    // Keep the cursor in view: page the graphs along when it runs off the right edge.
    const range: [number, number] = t > r1 ? [t - (r1 - r0) * 0.1, t + (r1 - r0) * 0.9] : s.range;
    set({ time: t, range });
    frame = requestAnimationFrame(tick);
  };
  return {
    log: null,
    status: "empty",
    time: 0,
    playing: false,
    speed: 1,
    range: [0, 1],
    selection: null,
    workspace: loadWorkspace(),
    focused: null,
    bookmarks: [],
    hover: null,

    async openBuffer(name, buffer) {
      get().setPlaying(false);
      set({ status: "loading", error: undefined });
      try {
        if (buffer.byteLength > MAX_STUDIO_BYTES) throw new Error(`This log is ${(buffer.byteLength / 1e9).toFixed(1)} GB; Studio opens logs up to 1 GB.`);
        const head = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
        const gzip = head[0] === 0x1f && head[1] === 0x8b;
        const started = performance.now();
        const result = await indexInWorker(buffer, gzip);
        const log = new LogData(name, result.buffer, result.index);
        const ms = performance.now() - started;
        let w = get().workspace;
        const d = activeDashboard(w);
        // A first log in an empty dashboard gets a dashboard built from what it contains.
        if (!d.root) {
          const auto = autoDashboard(log.entries.map((e) => ({ id: e.key, name: e.name, type: e.type })), d.name);
          w = { ...w, dashboards: w.dashboards.map((x) => (x.id === d.id ? { ...auto, id: d.id, color: d.color, folder: d.folder } : x)) };
          commitWorkspace(w);
        }
        set({ log, status: "ready", loadMs: ms, time: log.start, range: [log.start, log.end || log.start + 1], selection: null, bookmarks: [] });
        return log;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        set({ status: get().log ? "ready" : "error", error: message });
        throw e;
      }
    },
    closeLog() {
      get().setPlaying(false);
      set({ log: null, status: "empty", error: undefined, selection: null, bookmarks: [] });
    },
    seek(t) {
      const log = get().log;
      if (!log) return;
      set({ time: Math.min(log.end, Math.max(log.start, t)) });
    },
    setPlaying(playing) {
      const s = get();
      if (playing === s.playing) return;
      cancelAnimationFrame(frame);
      if (playing && s.log) {
        if (s.time >= s.log.end) set({ time: s.log.start });
        last = 0;
        set({ playing: true });
        frame = requestAnimationFrame(tick);
      } else set({ playing: false });
    },
    setSpeed(speed) {
      set({ speed: Math.min(16, Math.max(0.0625, speed)) });
    },
    setRange(t0, t1) {
      const log = get().log;
      if (!log) return;
      const span = Math.max(0.001, t1 - t0);
      const full = Math.max(0.001, log.end - log.start);
      const width = Math.min(span, full * 1.02);
      let a = t0;
      a = Math.max(log.start - full * 0.01, Math.min(a, log.end + full * 0.01 - width));
      set({ range: [a, a + width] });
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
      commitWorkspace(updateDashboard(w, id ?? w.active, f));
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
      const d = auto && log ? autoDashboard(log.entries.map((e) => ({ id: e.key, name: e.name, type: e.type })), label) : emptyDashboard(label);
      commitWorkspace({ ...w, dashboards: [...w.dashboards, d], active: d.id });
      return d;
    },
    deleteDashboard(id) {
      const w = get().workspace;
      const rest = w.dashboards.filter((d) => d.id !== id);
      if (!rest.length) rest.push(emptyDashboard("Main"));
      commitWorkspace({ ...w, dashboards: rest, active: w.active === id ? rest[0].id : w.active });
    },
    addPane(kind, opts = {}) {
      const w = get().workspace;
      const d = activeDashboard(w);
      const r = addPane(d, kind, { ...opts, target: opts.target ?? get().focused ?? undefined });
      if (!d.locked) commitWorkspace(updateDashboard(w, d.id, () => r.dashboard));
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
    resize(path, sizes) {
      get().changeDashboard((d) => resizeSplit(d, path, sizes));
    },
    focus(id) {
      set({ focused: id });
    },
    addBookmark(t, label) {
      const marks = get().bookmarks;
      set({ bookmarks: [...marks, { id: `mark-${marks.length + 1}-${Math.round(t * 1000)}`, t, label: label ?? `Mark ${marks.length + 1}` }].sort((a, b) => a.t - b.t) });
    },
    removeBookmark(id) {
      set({ bookmarks: get().bookmarks.filter((b) => b.id !== id) });
    },
  };
});

export const currentDashboard = () => activeDashboard(useStudio.getState().workspace);
