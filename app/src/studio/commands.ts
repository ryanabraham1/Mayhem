import { useEffect } from "react";
import { registerCommands, type Command } from "../control/registry";
import { activeDashboard, PANE_KINDS, paneOrder, parseWorkspace, type Dashboard, type PaneKind } from "./core/layout.ts";
import { decimate, formatValue, rangeStats, type LogData } from "./core/source.ts";
import { LOCKED_NOTICE, useStudio, type LiveSource } from "./store";
import { addSignalSmart, openUrl } from "./actions";
import { moreStudioCommands } from "./moreCommands";
import { analysisCommands } from "./analysisCommands";
import { viewCommands } from "./viewCommands";
import { doglogCommands } from "./doglogCommands";
import type { HootConverter } from "./hoot";
import type { WindowOpener } from "./popout";
import type { VideoHost } from "./video/videoHost";
import type { CameraHost } from "./video/cameraHost";

/** Where Studio is hosted can add ways to open logs (the app's library, files on disk). */
export type TeamLogState = { id: string; site: string } | { name: string; upload: () => Promise<{ id: string; site: string }> } | { reason: string };

export interface StudioHost {
  dashboards?: { request: import("./CloudDashboards").DashboardRequest; site: string };
  openLibraryLog?: (id: string) => Promise<void>;
  openPath?: (path: string) => Promise<void>;
  /** "Add log": the bytes of a library log or a file on disk, to merge into the open log. */
  readLibraryLog?: (id: string) => Promise<{ name: string; buffer: ArrayBuffer }>;
  readPath?: (path: string) => Promise<{ name: string; buffer: ArrayBuffer }[]>;
  /** The app's log library; `folder` is a log's team-cloud folder, when it has one. */
  library?: () => { id: string; name: string; duration?: number; importedAt?: string; folder?: string }[];
  /** Shows the app's Logs page, where logs are imported into the library; without it the library note has no link. */
  openLogs?: () => void;
  /** The robot address the app is set up for, as the live connection's default. */
  robot?: string;
  /** Makes an address the app's robot address (the host keeps one for every page); without it Studio remembers its own. */
  setRobot?: (address: string) => void;
  /** Converts a CTRE Hoot log to WPILOG (the desktop app runs CTRE's owlet); without it Studio can't open Hoot logs. */
  convertHoot?: HootConverter;
  /** Opens a pop-out window (the desktop app makes a native window); without it Studio uses window.open. */
  openWindow?: WindowOpener;
  /** Downloads YouTube and The Blue Alliance match videos (the desktop app runs yt-dlp); without it only local files load. */
  video?: VideoHost;
  /** Camera recordings downloaded from Orion (the desktop app keeps them on disk); without it the Cameras view is empty. */
  cameras?: CameraHost;
  /** The open log as a team log, for "Copy link": its id on the team site (`site`), or how to make it one (`upload`, after
   *  the person agrees), or why it can't be (a file that isn't a team log, not signed in). Without it Studio offers no link. */
  teamLog?: () => TeamLogState;
  /** Whether the app's own simulation is running (its NetworkTables at 127.0.0.1:5810): Studio offers to connect to it. */
  simRunning?: boolean;
}

const need = (): LogData => {
  const log = useStudio.getState().log;
  if (!log) throw new Error("No log is open in Studio. Open one with studio.open_log.");
  return log;
};
/** Agents give times in seconds from the start of the log. */
const abs = (t: unknown, log: LogData) => (typeof t === "number" ? log.start + t : undefined);
const rel = (t: number, log: LogData) => Math.round((t - log.start) * 1000) / 1000;

function resolveSignal(log: LogData, name: string): string {
  if (log.signal(name)) return name;
  if (log.entries.some((e) => e.name.startsWith(name + "/"))) return name;
  const lower = name.toLowerCase();
  const matches = log.entries.filter((e) => e.name.toLowerCase().endsWith(lower) || e.name.toLowerCase().includes(lower));
  if (matches.length === 1) return matches[0].key;
  const exactEnd = matches.filter((e) => e.name.toLowerCase().endsWith("/" + lower.replace(/^\//, "")));
  if (exactEnd.length === 1) return exactEnd[0].key;
  if (!matches.length) throw new Error(`No signal "${name}" in this log. List them with studio.list_signals.`);
  throw new Error(`"${name}" matches ${matches.length} signals: ${matches.slice(0, 10).map((e) => e.name).join(", ")}${matches.length > 10 ? ", …" : ""}. Use the full name.`);
}

/** The id of a pane on the active dashboard; an unknown one is an error, not a change that does nothing. */
function paneNamed(id: unknown): string {
  if (!activeDashboard(useStudio.getState().workspace).panes[String(id)]) throw new Error(`No pane ${id} on the active dashboard (see studio.status).`);
  return String(id);
}

function paneSummary(d: Dashboard) {
  return paneOrder(d.root).map((id) => {
    const p = d.panes[id];
    return { id, kind: p.kind, title: p.title, signals: p.signals.map((s) => ({ id: s.id.replace("\u0000", " "), ...(s.role ? { role: s.role } : {}), ...(s.axis ? { axis: s.axis } : {}), ...(s.hidden ? { hidden: true } : {}) })), ...(p.options ? { options: p.options } : {}) };
  });
}

export function studioStatus() {
  const s = useStudio.getState();
  const log = s.log;
  const d = activeDashboard(s.workspace);
  return {
    log: log ? { name: log.name, duration: rel(log.end, log), signals: log.entries.length, sizeMB: Math.round(log.sizeBytes / 1e5) / 10, openedInMs: Math.round(s.loadMs ?? 0), ...(log.truncated ? { warning: log.truncated } : {}) } : null,
    status: s.status,
    ...(s.live ? { live: { address: s.live.address, host: s.live.host, state: s.live.state, following: s.live.following, ...(s.live.detail ? { detail: s.live.detail } : {}) } } : {}),
    ...(s.error ? { error: s.error } : {}),
    time: log ? rel(s.time, log) : 0,
    ...(s.idle && !s.playing ? { timeSelected: false } : {}),
    playing: s.playing,
    speed: s.speed,
    visibleRange: log ? [rel(s.range[0], log), rel(s.range[1], log)] : null,
    selection: log && s.selection ? [rel(s.selection[0], log), rel(s.selection[1], log)] : null,
    dashboards: s.workspace.dashboards.map((x) => ({ id: x.id, name: x.name, ...(x.folder ? { folder: x.folder } : {}), ...(x.locked ? { locked: true } : {}), active: x.id === d.id })),
    panes: paneSummary(d),
    focusedPane: s.focused,
    bookmarks: log ? s.bookmarks.map((b) => ({ time: rel(b.t, log), label: b.label })) : [],
  };
}

function capture(paneId: string): string | { text: string } {
  const el = document.querySelector(`[data-pane="${CSS.escape(paneId)}"]`);
  if (!el) throw new Error(`Pane ${paneId} is not on screen (it may be on another dashboard).`);
  const canvases = [...el.querySelectorAll("canvas")].filter((c) => c.width > 0 && c.height > 0);
  if (!canvases.length) return { text: (el.querySelector(".st-pane-body") as HTMLElement | null)?.innerText.slice(0, 20000) ?? "" };
  const main = canvases.sort((a, b) => b.width * b.height - a.width * a.height)[0];
  const out = document.createElement("canvas");
  out.width = main.width;
  out.height = main.height;
  const ctx = out.getContext("2d")!;
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--panel").trim() || "#fff";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(main, 0, 0);
  return out.toDataURL("image/png");
}

export function studioCommands(host: StudioHost): Command[] {
  const st = () => useStudio.getState();
  return [
    {
      name: "studio.status",
      description: "The open log, cursor time, playback, visible range, selection, dashboards and the active dashboard's panes. Times are seconds from the start of the log.",
      run: studioStatus,
    },
    {
      name: "studio.open_log",
      description: "Opens a log in Studio: a URL (http/https), a file path (desktop app), or a log from the app's library by id (see studio.library).",
      params: { url: { type: "string", description: "Log URL" }, path: { type: "string", description: "File on this computer (desktop app)" }, libraryId: { type: "string", description: "Library log id" } },
      run: async (a) => {
        if (typeof a.libraryId === "string") {
          if (!host.openLibraryLog) throw new Error("This Studio has no log library.");
          await host.openLibraryLog(a.libraryId);
        } else if (typeof a.path === "string") {
          if (!host.openPath) throw new Error("Opening files by path needs the desktop app. Use url, or ui.act to pick a file.");
          await host.openPath(a.path);
        } else if (typeof a.url === "string") await openUrl(a.url);
        else throw new Error("Give url, path or libraryId.");
        return studioStatus();
      },
    },
    {
      name: "studio.library",
      description: "Logs in the app's library (id, name, duration), to open with studio.open_log {libraryId}.",
      run: () => host.library?.() ?? [],
    },
    { name: "studio.close_log", description: "Closes the open log.", palette: "Close log", run: () => st().closeLog() },
    {
      name: "studio.connect",
      description: "Streams a robot's NetworkTables live into Studio (every view works on it). address: team number (10.TE.AM.2), \"sim\" for a simulator on this computer, or host[:port]. source \"phoenix\" reads the robot's Phoenix Diagnostics server (port 1250) instead: Phoenix 6 devices' signals as Phoenix6/<device>/<signal>. What's received (logging / low bandwidth) and how much is kept: studio.preferences.",
      params: {
        address: { type: "string", description: "Team number, sim, or host[:port] (default: the app's robot address)" },
        source: { type: "string", enum: ["nt", "phoenix", "systemcore", "ds"], description: "nt (NetworkTables, default), phoenix (Phoenix Diagnostics), systemcore (SystemCore's diagnostics, port 6810) or ds (the FIRST Driver Station on this computer, port 6767; address is not used)" },
      },
      run: (a) => {
        const address = a.address === undefined || a.address === "" ? (host.robot ?? "sim") : String(a.address);
        st().connectLive(address, { source: (a.source as LiveSource | undefined) ?? "nt" });
        return studioStatus().live;
      },
    },
    { name: "studio.disconnect", description: "Stops streaming from the robot. What was recorded stays open.", palette: "Disconnect from robot", run: () => st().disconnectLive() },
    {
      name: "studio.follow_live",
      description: "Makes the cursor and graphs follow the newest live data again (on: false stops following).",
      params: { on: { type: "boolean", description: "Follow (default true)" } },
      run: (a) => st().followLive(a.on !== false),
    },
    {
      name: "studio.list_signals",
      description: "Signals in the open log with type and sample count. filter: words that must all appear in the name.",
      params: { filter: { type: "string", description: "Words to match" }, limit: { type: "number", description: "Default 200" }, offset: { type: "number", description: "Skip this many" }, fields: { type: "boolean", description: "Also list struct fields and array elements of matches" } },
      run: (a) => {
        const log = need();
        const words = String(a.filter ?? "").toLowerCase().split(/\s+/).filter(Boolean);
        const found = log.entries.filter((e) => words.every((w) => e.name.toLowerCase().includes(w)));
        const offset = Number(a.offset ?? 0),
          limit = Math.min(1000, Number(a.limit ?? 200));
        return {
          total: found.length,
          signals: found.slice(offset, offset + limit).map((e) => ({
            name: e.key.replace("\u0000", " "),
            type: e.type,
            samples: e.count,
            ...(a.fields ? { fields: log.children(e.key).map((c) => c.id) } : {}),
          })),
        };
      },
    },
    {
      name: "studio.add_pane",
      description: `Adds a view to the active dashboard. kind: ${PANE_KINDS.join(", ")}. signals: names to show in it. side/target place it next to another pane.`,
      params: {
        kind: { type: "string", description: "View type", required: true, enum: PANE_KINDS },
        signals: { type: "array", description: "Signal names" },
        title: { type: "string", description: "Pane title" },
        target: { type: "string", description: "Pane id to place it next to" },
        side: { type: "string", description: "Which side of target", enum: ["left", "right", "top", "bottom"] },
      },
      run: (a) => {
        if (a.target !== undefined) paneNamed(a.target);
        const kind = a.kind as PaneKind;
        const log = st().log;
        const signals = ((a.signals as string[]) ?? []).map((name) => {
          const id = log ? resolveSignal(log, name) : name;
          if (kind === "field2d" || kind === "field3d") return { id, role: (log?.signal(id)?.type.endsWith("[]") && log?.signal(id)?.type !== "double[]" ? "trajectory" : "robot") as "robot" | "trajectory" };
          if (kind === "graph" && log) {
            const k = log.signal(id)?.kind;
            return { id, axis: (k === "number" ? "left" : "discrete") as "left" | "discrete" };
          }
          return { id };
        });
        const pane = st().addPane(kind, { signals, title: a.title as string | undefined, target: a.target as string | undefined, side: a.side as "left" | undefined });
        return { pane: pane.id, kind: pane.kind, signals: pane.signals.map((x) => x.id) };
      },
    },
    { name: "studio.remove_pane", description: "Closes a pane.", params: { pane: { type: "string", description: "Pane id", required: true } }, run: (a) => st().removePane(paneNamed(a.pane)) },
    {
      name: "studio.add_signal",
      description: "Shows a signal: in the given pane, or wherever it fits (a graph for numbers, the field for poses, swerve for module states), making a pane if needed.",
      params: {
        signal: { type: "string", description: "Signal name (a unique part is enough)", required: true },
        pane: { type: "string", description: "Pane id" },
        newPane: { type: "string", description: "Put it in a new pane of this kind", enum: PANE_KINDS },
        axis: { type: "string", description: "Graph axis", enum: ["left", "right", "discrete"] },
        role: { type: "string", description: "Field role", enum: ["robot", "ghost", "trajectory", "vision", "points", "heatmap"] },
        color: { type: "string", description: "CSS color" },
      },
      run: (a) => {
        const log = need();
        const id = resolveSignal(log, String(a.signal));
        const pane = addSignalSmart(id, { paneId: a.pane as string | undefined, newPane: a.newPane as PaneKind | undefined });
        if (a.axis || a.role || a.color)
          st().updatePane(pane.id, (p) => ({ ...p, signals: p.signals.map((s) => (s.id === id ? { ...s, ...(a.axis ? { axis: a.axis as "left" } : {}), ...(a.role ? { role: a.role as "robot" } : {}), ...(a.color ? { color: String(a.color) } : {}) } : s)) }));
        return { pane: pane.id, signal: id };
      },
    },
    {
      name: "studio.remove_signal",
      description: "Removes a signal from a pane.",
      params: { pane: { type: "string", description: "Pane id", required: true }, signal: { type: "string", description: "Signal name", required: true } },
      run: (a) => {
        const log = need();
        st().removeSignal(paneNamed(a.pane), resolveSignal(log, String(a.signal)));
      },
    },
    {
      name: "studio.configure_pane",
      description: "Changes a pane: title, kind, or options (field: season 2025|2026, robotSize (30|27|24 inches, project, or meters), trail s, camera orbit|follow|ds|fixed, station auto|0-5 (blue 1-3, red 1-3), fixedCamera index, fov degrees, view x,y,z,tx,ty,tz (saved field camera position and target, m), robot model name; swerve: maxSpeed m/s, sizeX/sizeY m (frame), orientation 0|90|180|270 (where the robot front points, degrees counterclockwise from right; 90 = up); points: width/height (camera resolution px, 0 = fit to the points), orientation xr,yd|xr,yu|xu,yl, origin ul|ur|ll|lr|c (per-signal settings: studio.signal_options); joysticks: joystick 0-5; video: offset s, locked; cameras: cameras, Orion camera recordings added by hand as <recording key>/<camera> keys separated by commas).",
      params: { pane: { type: "string", description: "Pane id", required: true }, title: { type: "string", description: "New title" }, kind: { type: "string", description: "New view type", enum: PANE_KINDS }, options: { type: "object", description: "Options to merge" } },
      run: (a) =>
        st().updatePane(paneNamed(a.pane), (p) => ({
          ...p,
          ...(a.title !== undefined ? { title: String(a.title) } : {}),
          ...(a.kind ? { kind: a.kind as PaneKind } : {}),
          ...(a.options ? { options: { ...p.options, ...(a.options as Record<string, string | number | boolean>) } } : {}),
        })),
    },
    {
      name: "studio.seek",
      description: "Moves the cursor (every view follows) to a time in seconds from the start of the log.",
      params: { time: { type: "number", description: "Seconds from log start", required: true } },
      run: (a) => {
        const log = need();
        st().seek(abs(a.time, log)!);
        return { time: rel(st().time, log) };
      },
    },
    { name: "studio.play", description: "Plays the log from the cursor.", params: { speed: { type: "number", description: "Playback speed, 0.25–8" } }, palette: "Play / pause", run: (a) => (typeof a.speed === "number" && st().setSpeed(a.speed), st().setPlaying(a.speed === undefined && st().playing ? false : true)) },
    { name: "studio.pause", description: "Pauses playback.", run: () => st().setPlaying(false) },
    {
      name: "studio.zoom",
      description: "Sets the time range every graph shows (seconds from log start). Without from/to, shows the whole log.",
      params: { from: { type: "number", description: "Start" }, to: { type: "number", description: "End" } },
      palette: "Zoom to the whole log",
      run: (a) => {
        const log = need();
        if (typeof a.from === "number" && typeof a.to === "number") st().setRange(abs(a.from, log)!, abs(a.to, log)!);
        else st().zoomAll();
        return { visibleRange: [rel(st().range[0], log), rel(st().range[1], log)] };
      },
    },
    {
      name: "studio.select",
      description: "Selects a span (seconds from log start): graphs show Δt and Δvalue across it and Statistics panes summarize it. No arguments clears it.",
      params: { from: { type: "number", description: "Start" }, to: { type: "number", description: "End" } },
      run: (a) => {
        const log = need();
        st().setSelection(typeof a.from === "number" && typeof a.to === "number" ? [abs(a.from, log)!, abs(a.to, log)!] : null);
      },
    },
    {
      name: "studio.values",
      description: "Values of signals at a time (default the cursor).",
      params: { signals: { type: "array", description: "Signal names", required: true }, time: { type: "number", description: "Seconds from log start" } },
      run: (a) => {
        const log = need();
        const t = abs(a.time, log) ?? st().time;
        return { time: rel(t, log), values: Object.fromEntries((a.signals as string[]).map((n) => [n, log.valueAt(resolveSignal(log, n), t) ?? null])) };
      },
    },
    {
      name: "studio.stats",
      description: "Min, max, mean (time-weighted), standard deviation, first and last value of numeric signals over a span (default: the selection, else the whole log).",
      params: { signals: { type: "array", description: "Signal names", required: true }, from: { type: "number", description: "Start" }, to: { type: "number", description: "End" } },
      run: (a) => {
        const log = need();
        const sel = st().selection;
        const t0 = abs(a.from, log) ?? sel?.[0] ?? log.start,
          t1 = abs(a.to, log) ?? sel?.[1] ?? log.end;
        return Object.fromEntries(
          (a.signals as string[]).map((n) => {
            const series = log.numbers(resolveSignal(log, n));
            return [n, series ? rangeStats(series, t0, t1) : "not numeric"];
          }),
        );
      },
    },
    {
      name: "studio.series",
      description: "A numeric signal over a span, reduced to at most `points` min/max buckets (default 200): for reading a signal's shape without a picture.",
      params: { signal: { type: "string", description: "Signal name", required: true }, from: { type: "number", description: "Start" }, to: { type: "number", description: "End" }, points: { type: "number", description: "Buckets" } },
      run: (a) => {
        const log = need();
        const series = log.numbers(resolveSignal(log, String(a.signal)));
        if (!series) throw new Error(`${a.signal} is not numeric.`);
        const t0 = abs(a.from, log) ?? log.start,
          t1 = abs(a.to, log) ?? log.end;
        const { points } = decimate(series, t0, t1, Math.min(2000, Number(a.points ?? 200)));
        return points.map((p) => ({ t: rel(p.x, log), min: p.min, max: p.max, last: p.last }));
      },
    },
    {
      name: "studio.find",
      description: "Times when a signal meets a condition (it becomes true): op one of >, <, >=, <=, ==, !=, changes. Returns up to `limit` times (seconds from log start); jump there with studio.seek.",
      params: { signal: { type: "string", description: "Signal name", required: true }, op: { type: "string", description: "Comparison", required: true, enum: [">", "<", ">=", "<=", "==", "!=", "changes"] }, value: { type: "string", description: "Value to compare with (number, true/false, or text)" }, limit: { type: "number", description: "Default 50" } },
      run: (a) => {
        const log = need();
        const id = resolveSignal(log, String(a.signal));
        const texts = log.texts(id)!;
        const nums = log.numbers(id);
        const op = String(a.op);
        const raw = String(a.value ?? "");
        const target = Number(raw);
        const test = (i: number) => {
          if (op === "changes") return i > 0 && texts.v[i] !== texts.v[i - 1];
          if (nums && Number.isFinite(target) && raw !== "") {
            const v = nums.v[i];
            return op === ">" ? v > target : op === "<" ? v < target : op === ">=" ? v >= target : op === "<=" ? v <= target : op === "==" ? v === target : v !== target;
          }
          return op === "==" ? texts.v[i] === raw : op === "!=" ? texts.v[i] !== raw : false;
        };
        const out: { time: number; value: string }[] = [];
        let was = false;
        for (let i = 0; i < texts.t.length && out.length < Number(a.limit ?? 50); i++) {
          const now = test(i);
          if (now && (!was || op === "changes")) out.push({ time: rel(texts.t[i], log), value: texts.v[i] });
          was = now;
        }
        return out;
      },
    },
    {
      name: "studio.dashboard",
      description: "Manages dashboards: new (empty, or auto: built from the log), select, rename, delete, lock, unlock, folder, color.",
      params: { action: { type: "string", description: "What to do", required: true, enum: ["new", "auto", "select", "rename", "delete", "lock", "unlock", "folder", "color"] }, id: { type: "string", description: "Dashboard id or name (default: the active one)" }, name: { type: "string", description: "Name, folder name or color" } },
      run: (a) => {
        const w = st().workspace;
        const find = () => {
          const key = String(a.id ?? w.active);
          const d = w.dashboards.find((x) => x.id === key || x.name === key);
          if (!d) throw new Error(`No dashboard "${key}". Dashboards: ${w.dashboards.map((x) => x.name).join(", ")}.`);
          return d;
        };
        switch (a.action) {
          case "new":
          case "auto":
            if (a.action === "auto") need();
            return { id: st().newDashboard(a.name as string | undefined, a.action === "auto").id };
          case "select":
            return st().selectDashboard(find().id);
          case "delete":
            return st().deleteDashboard(find().id);
          case "rename":
            return st().changeDashboard((d) => ({ ...d, name: String(a.name) }), find().id);
          case "folder":
            return st().changeDashboard((d) => ({ ...d, folder: a.name ? String(a.name) : undefined }), find().id);
          case "color":
            return st().changeDashboard((d) => ({ ...d, color: a.name ? String(a.name) : undefined }), find().id);
          case "lock":
          case "unlock": {
            const id = find().id;
            st().setWorkspace({ ...w, dashboards: w.dashboards.map((d) => (d.id === id ? { ...d, locked: a.action === "lock" } : d)) });
          }
        }
      },
    },
    { name: "studio.export_dashboards", description: "All dashboards as JSON (to save, share, or edit and load with studio.import_dashboards).", run: () => st().workspace },
    {
      name: "studio.import_dashboards",
      description: "Replaces the dashboards with the given workspace JSON (as studio.export_dashboards returns).",
      params: { workspace: { type: "object", description: "Workspace JSON", required: true } },
      run: (a) => {
        const w = parseWorkspace(a.workspace);
        if (!w) throw new Error("That is not a Studio workspace (version 1 with dashboards).");
        st().setWorkspace(w);
      },
    },
    {
      name: "studio.bookmark",
      description: "Adds a bookmark at a time (default the cursor) with an optional label.",
      params: { time: { type: "number", description: "Seconds from log start" }, label: { type: "string", description: "Label" } },
      palette: "Bookmark this moment",
      run: (a) => {
        const log = need();
        st().addBookmark(abs(a.time, log) ?? st().time, a.label as string | undefined);
      },
    },
    {
      name: "studio.capture",
      description: "A picture of a pane (default every pane on the active dashboard) as PNG; text panes come back as text.",
      params: { pane: { type: "string", description: "Pane id" } },
      run: (a) => {
        const d = activeDashboard(st().workspace);
        const ids = a.pane ? [String(a.pane)] : paneOrder(d.root);
        return Object.fromEntries(ids.map((id) => [id, capture(id)]));
      },
    },
    {
      name: "studio.export_csv",
      description: "Signals as CSV text over a span: one row per sample time of any of them, values held between samples.",
      params: { signals: { type: "array", description: "Signal names", required: true }, from: { type: "number", description: "Start" }, to: { type: "number", description: "End" }, maxRows: { type: "number", description: "Default 5000" } },
      run: (a) => {
        const log = need();
        const ids = (a.signals as string[]).map((n) => resolveSignal(log, n));
        const t0 = abs(a.from, log) ?? log.start,
          t1 = abs(a.to, log) ?? log.end;
        const times = [...new Set(ids.flatMap((id) => [...log.times(id.split("#")[0])].filter((t) => t >= t0 && t <= t1)))].sort((x, y) => x - y).slice(0, Number(a.maxRows ?? 5000));
        const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
        return [["time", ...ids].map(esc).join(","), ...times.map((t) => [rel(t, log), ...ids.map((id) => esc(formatValue(log.valueAt(id, t), 6)))].join(","))].join("\n");
      },
    },
  ];
}

/** A command whose change a locked dashboard refused fails with the reason, instead of seeming to work. */
export function refusalsThrow(c: Command): Command {
  return {
    ...c,
    run: (args) => {
      const before = useStudio.getState().notice;
      const check = <T,>(result: T): T => {
        const after = useStudio.getState().notice;
        if (after && after !== before && after.text === LOCKED_NOTICE) throw new Error(LOCKED_NOTICE.replace("from its tab menu", "first (studio.dashboard action unlock)"));
        return result;
      };
      const result = c.run(args);
      return result instanceof Promise ? result.then(check) : check(result);
    },
  };
}

export function useStudioCommands(host: StudioHost) {
  useEffect(() => {
    return registerCommands([...studioCommands(host), ...moreStudioCommands(host), ...analysisCommands({ need, resolveSignal }), ...viewCommands(), ...doglogCommands({ need })].map(refusalsThrow));
  }, [host]);
}
