import { activeDashboard, PANE_LABEL, paneOrder, type FieldRole, type Pane, type PaneKind } from "./core/layout.ts";
import type { LogData } from "./core/source.ts";
import { chooseLogFiles } from "./core/convert.ts";
import { groupLogFiles } from "./core/merge.ts";
import { useStudio } from "./store";
import { addFieldSource } from "./views/fieldObjects";

const POSE_TYPES = /^struct:(Pose2d|Pose3d|Translation2d|Transform2d|Transform3d|Translation3d)(\[\])?$/;

/** Which pane kind shows a signal best, and how (field role, graph axis). */
export function bestKind(log: LogData, id: string): { kind: PaneKind; role?: FieldRole; axis?: "left" | "discrete" } {
  if (id.endsWith("/") || (!log.signal(id) && log.entries.some((e) => e.name.startsWith(id + "/")))) {
    const isMechanism = log.entries.some((e) => e.name === `${id}/dims` || e.name === `${id}/.type`);
    return { kind: isMechanism ? "mechanism" : "table" };
  }
  const s = log.signal(id);
  if (!s) return { kind: "graph" };
  if (POSE_TYPES.test(s.type)) return { kind: "field2d", role: s.type.endsWith("[]") ? "trajectory" : "robot" };
  if (/SwerveModule(State|Velocity)\b/.test(s.type)) return { kind: "swerve" };
  if (s.kind === "number") return { kind: "graph", axis: "left" };
  if (s.kind === "boolean" || s.kind === "string") return { kind: "graph", axis: "discrete" };
  if (s.kind === "numberArray" && /pose|odometry|robot|trajectory/i.test(s.name)) return { kind: "field2d", role: "robot" };
  return { kind: "table" };
}

const compatible = (pane: Pane, kind: PaneKind) =>
  pane.kind === kind || (kind === "graph" && (pane.kind === "table" || pane.kind === "stats")) || (kind === "field2d" && pane.kind === "field3d") || (kind === "table" && pane.kind === "graph");

/** Adds a signal where it fits: the focused pane if it can show it, else the first pane that can, else a new pane. */
export function addSignalSmart(id: string, opts: { paneId?: string; newPane?: PaneKind } = {}): Pane {
  const s = useStudio.getState();
  const log = s.log;
  if (!log) throw new Error("Open a log first.");
  const best = bestKind(log, id);
  const d = activeDashboard(s.workspace);
  const signal = { id, ...(best.role ? { role: best.role } : {}), ...(best.axis ? { axis: best.axis } : {}) };
  if (opts.newPane) return s.addPane(opts.newPane, { signals: [signal] });
  const target = (opts.paneId && d.panes[opts.paneId]) || (s.focused && d.panes[s.focused] && compatible(d.panes[s.focused], best.kind) ? d.panes[s.focused] : undefined) || paneOrder(d.root).map((p) => d.panes[p]).find((p) => p && compatible(p, best.kind));
  if (target) {
    // A 2D field picks the source's type the way a drop does (first pose a robot, the next a ghost, …).
    if (target.kind === "field2d") addFieldSource(target.id, id);
    else s.addSignal(target.id, target.kind === "graph" ? signal : { id, ...(best.role ? { role: best.role } : {}) });
    s.focus(target.id);
    return useStudio.getState().workspace.dashboards.find((x) => x.id === d.id)!.panes[target.id];
  }
  return s.addPane(best.kind, { signals: [signal] });
}

/** Puts a signal on one pane the way dropping it there does: a graph picks its axis, a 2D field the source's
 * type, a 3D field its role. */
export function addToPane(paneId: string, id: string) {
  const s = useStudio.getState();
  const pane = activeDashboard(s.workspace).panes[paneId];
  if (!pane || !s.log) return;
  const best = bestKind(s.log, id);
  if (pane.kind === "graph") s.addSignal(pane.id, { id, ...(best.axis ? { axis: best.axis } : {}) });
  else if (pane.kind === "field2d") addFieldSource(pane.id, id);
  else if (pane.kind === "field3d") s.addSignal(pane.id, { id, role: best.role ?? "robot" });
  else s.addSignal(pane.id, { id });
}

/** Panes that take signals from the list (metadata and video don't). */
export const takesSignals = (pane: Pane) => pane.kind !== "metadata" && pane.kind !== "video";

/** Whether a pane can show a signal at all, so the signal list greys out the ones it can't (text on a field, a
 * pose on a graph). Null when it can; else why not. */
export function unusableOn(pane: Pane, log: LogData, id: string): string | null {
  const sig = log.signal(id);
  if (!sig) return null;
  const k = sig.kind;
  const ok = (() => {
    switch (pane.kind) {
      case "graph":
        return k === "number" || k === "boolean" || k === "string";
      case "stats":
        return k === "number";
      case "console":
        return k === "string" || k === "stringArray";
      case "field2d":
      case "field3d":
        // A number is a heading (AdvantageScope's rotation source), drawn on a robot the pane already shows.
        return k === "struct" || k === "structArray" || k === "numberArray" || (k === "number" && pane.signals.some((x) => (x.role ?? "robot") === "robot"));
      case "points":
        return k === "numberArray" || k === "structArray" || k === "struct";
      case "swerve":
        return k === "numberArray" || k === "structArray" || k === "struct" || k === "number";
      default:
        return true;
    }
  })();
  if (ok) return null;
  const what = k === "number" ? "a number" : k === "boolean" ? "true/false" : k === "string" ? "text" : k === "struct" ? sig.type.replace(/^struct:/, "") : "this type";
  if (isField(pane) && k === "number") return "A number on a field is a robot's heading: add a robot pose first";
  return `${pane.title ?? PANE_LABEL[pane.kind]} can't show ${what}`;
}
const isField = (p: Pane) => p.kind === "field2d" || p.kind === "field3d";

/** The signal list's checkbox: shows the signal on the pane, or takes it off (every way the pane draws it). */
export function toggleOnPane(paneId: string, id: string) {
  const s = useStudio.getState();
  const pane = activeDashboard(s.workspace).panes[paneId];
  if (!pane) return;
  if (pane.signals.some((x) => x.id === id)) s.removeSignal(pane.id, id);
  else addToPane(pane.id, id);
}

export async function openFile(file: File) {
  return useStudio.getState().openBuffer(file.name, await file.arrayBuffer());
}

const readGroups = (files: File[]) =>
  Promise.all(groupLogFiles(files.map((f) => f.name)).map((g) => Promise.all(g.map(async (i) => ({ name: files[i].name, buffer: await files[i].arrayBuffer() })))));

/** Adds picked or dropped files to the open log ("Add log"): each goes under /Log1, /Log2…, lined up in time. */
export async function addFiles(files: File[]) {
  return useStudio.getState().addLogs(await readGroups(files));
}

/** Opens picked or dropped files: a .dslog and .dsevents picked together open as one log; several other logs
 * open together on one timeline under /Log0, /Log1…, as AdvantageScope does. */
export async function openFiles(files: File[]) {
  const groups = groupLogFiles(files.map((f) => f.name));
  if (groups.length > 1) return useStudio.getState().addLogs(await readGroups(files), { fresh: true });
  const { primary, extra } = chooseLogFiles(files.map((f) => f.name));
  const first = files[primary];
  const others = await Promise.all(extra.map(async (i) => ({ name: files[i].name, buffer: await files[i].arrayBuffer() })));
  return useStudio.getState().openBuffer(first.name, await first.arrayBuffer(), others);
}

export async function openUrl(url: string, name?: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not download the log (${response.status}).`);
  const fallback = decodeURIComponent(new URL(url, location.href).pathname.split("/").pop() || "log.wpilog");
  return useStudio.getState().openBuffer(name ?? fallback, await response.arrayBuffer());
}

/** Adds a log from a URL to the open log (see addFiles). */
export async function addUrl(url: string, name?: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not download the log (${response.status}).`);
  const fallback = decodeURIComponent(new URL(url, location.href).pathname.split("/").pop() || "log.wpilog");
  return useStudio.getState().addLogs([[{ name: name ?? fallback, buffer: await response.arrayBuffer() }]]);
}
