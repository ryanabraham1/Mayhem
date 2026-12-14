import { activeDashboard, paneOrder, type FieldRole, type Pane, type PaneKind } from "./core/layout.ts";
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
