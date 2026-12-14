import { activeDashboard, paneOrder, type FieldRole, type Pane, type PaneKind } from "./core/layout.ts";
import type { LogData } from "./core/source.ts";
import { useStudio } from "./store";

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
  if (/SwerveModuleState/.test(s.type)) return { kind: "swerve" };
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
    s.addSignal(target.id, target.kind === "graph" ? signal : { id, ...(best.role ? { role: best.role } : {}) });
    s.focus(target.id);
    return useStudio.getState().workspace.dashboards.find((x) => x.id === d.id)!.panes[target.id];
  }
  return s.addPane(best.kind, { signals: [signal] });
}

export async function openFile(file: File) {
  return useStudio.getState().openBuffer(file.name, await file.arrayBuffer());
}

export async function openUrl(url: string, name?: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not download the log (${response.status}).`);
  const fallback = decodeURIComponent(new URL(url, location.href).pathname.split("/").pop() || "log.wpilog");
  return useStudio.getState().openBuffer(name ?? fallback, await response.arrayBuffer());
}
