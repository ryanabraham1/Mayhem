/** Studio's dashboards: named tilings of panes. Plain JSON, so they save, share, sync and can be built by
 * agents. Every change is a pure function from one workspace to the next. */

export const PANE_KINDS = ["graph", "field2d", "field3d", "table", "console", "stats", "swerve", "mechanism", "joysticks", "metadata", "video", "points"] as const;
export type PaneKind = (typeof PANE_KINDS)[number];

export const PANE_LABEL: Record<PaneKind, string> = {
  graph: "Line graph",
  field2d: "2D field",
  field3d: "3D field",
  table: "Table",
  console: "Console",
  stats: "Statistics",
  swerve: "Swerve",
  mechanism: "Mechanism",
  joysticks: "Joysticks",
  metadata: "Metadata",
  video: "Video",
  points: "Points",
};

export type Axis = "left" | "right" | "discrete";
/** How a field pane draws a signal. */
export type FieldRole = "robot" | "ghost" | "trajectory" | "vision" | "points" | "heatmap";

export interface PaneSignal {
  id: string;
  color?: string;
  axis?: Axis;
  role?: FieldRole;
  hidden?: boolean;
}

export interface Pane {
  id: string;
  kind: PaneKind;
  title?: string;
  signals: PaneSignal[];
  options?: Record<string, string | number | boolean>;
}

export type Tile = { type: "pane"; pane: string } | { type: "split"; dir: "row" | "column"; sizes: number[]; children: Tile[] };

export interface Dashboard {
  id: string;
  name: string;
  color?: string;
  folder?: string;
  locked?: boolean;
  root: Tile | null;
  panes: Record<string, Pane>;
}

export interface Workspace {
  version: 1;
  dashboards: Dashboard[];
  active: string;
}

export const PALETTE = ["#6b3fe6", "#e5534b", "#2f9e6a", "#e0a100", "#2d7ff9", "#d4469b", "#16a3b8", "#f07c1b", "#7a6f5c", "#8f63ff"];

let counter = 0;
export const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

export function emptyDashboard(name = "Dashboard"): Dashboard {
  return { id: newId("dash"), name, root: null, panes: {} };
}

export function emptyWorkspace(): Workspace {
  const d = emptyDashboard("Main");
  return { version: 1, dashboards: [d], active: d.id };
}

export function parseWorkspace(value: unknown): Workspace | null {
  if (!value || typeof value !== "object") return null;
  const w = value as Workspace;
  if (w.version !== 1 || !Array.isArray(w.dashboards) || !w.dashboards.length) return null;
  for (const d of w.dashboards) if (typeof d.id !== "string" || typeof d.name !== "string" || typeof d.panes !== "object") return null;
  return { ...w, active: w.dashboards.some((d) => d.id === w.active) ? w.active : w.dashboards[0].id };
}

export function activeDashboard(w: Workspace): Dashboard {
  return w.dashboards.find((d) => d.id === w.active) ?? w.dashboards[0];
}

function mapDashboard(w: Workspace, id: string, f: (d: Dashboard) => Dashboard): Workspace {
  return { ...w, dashboards: w.dashboards.map((d) => (d.id === id ? f(d) : d)) };
}

export function updateDashboard(w: Workspace, id: string, f: (d: Dashboard) => Dashboard): Workspace {
  return mapDashboard(w, id, (d) => (d.locked ? d : f(d)));
}

/** Pane ids in reading order. */
export function paneOrder(tile: Tile | null): string[] {
  if (!tile) return [];
  return tile.type === "pane" ? [tile.pane] : tile.children.flatMap(paneOrder);
}

export type Side = "left" | "right" | "top" | "bottom";

/** Puts `pane` next to `target` (or at the edge of the whole dashboard when target is absent). */
function insertTile(root: Tile | null, pane: string, target?: string, side: Side = "right"): Tile {
  const leaf: Tile = { type: "pane", pane };
  if (!root) return leaf;
  const dir = side === "left" || side === "right" ? "row" : "column";
  const before = side === "left" || side === "top";
  const wrap = (t: Tile): Tile => {
    if (t.type === "split" && t.dir === dir) {
      const n = t.children.length + 1;
      const children = before ? [leaf, ...t.children] : [...t.children, leaf];
      return { ...t, children, sizes: children.map(() => 1 / n) };
    }
    return { type: "split", dir, sizes: [0.5, 0.5], children: before ? [leaf, t] : [t, leaf] };
  };
  if (!target) return wrap(root);
  const visit = (t: Tile): Tile => {
    if (t.type === "pane") return t.pane === target ? { type: "split", dir, sizes: [0.5, 0.5], children: before ? [leaf, t] : [t, leaf] } : t;
    const i = t.children.findIndex((c) => c.type === "pane" && c.pane === target);
    if (i >= 0 && t.dir === dir) {
      const children = [...t.children];
      const sizes = [...t.sizes];
      const half = sizes[i] / 2;
      sizes[i] = half;
      children.splice(before ? i : i + 1, 0, leaf);
      sizes.splice(before ? i : i + 1, 0, half);
      return { ...t, children, sizes };
    }
    return { ...t, children: t.children.map(visit) };
  };
  return visit(root);
}

function removeTile(root: Tile | null, pane: string): Tile | null {
  if (!root) return null;
  if (root.type === "pane") return root.pane === pane ? null : root;
  const kept: Tile[] = [];
  const sizes: number[] = [];
  root.children.forEach((c, i) => {
    const next = removeTile(c, pane);
    if (next) {
      kept.push(next);
      sizes.push(root.sizes[i]);
    }
  });
  if (!kept.length) return null;
  if (kept.length === 1) return kept[0];
  const total = sizes.reduce((a, b) => a + b, 0) || 1;
  return { ...root, children: kept, sizes: sizes.map((s) => s / total) };
}

export function addPane(d: Dashboard, kind: PaneKind, opts: { target?: string; side?: Side; signals?: PaneSignal[]; title?: string; id?: string } = {}): { dashboard: Dashboard; pane: Pane } {
  const pane: Pane = { id: opts.id ?? newId("pane"), kind, signals: opts.signals ?? [], ...(opts.title ? { title: opts.title } : {}) };
  return { dashboard: { ...d, panes: { ...d.panes, [pane.id]: pane }, root: insertTile(d.root, pane.id, opts.target, opts.side) }, pane };
}

export function removePane(d: Dashboard, paneId: string): Dashboard {
  const panes = { ...d.panes };
  delete panes[paneId];
  return { ...d, panes, root: removeTile(d.root, paneId) };
}

export function movePane(d: Dashboard, paneId: string, target: string, side: Side): Dashboard {
  if (paneId === target || !d.panes[paneId] || !d.panes[target]) return d;
  return { ...d, root: insertTile(removeTile(d.root, paneId), paneId, target, side) };
}

export function updatePane(d: Dashboard, paneId: string, f: (p: Pane) => Pane): Dashboard {
  const p = d.panes[paneId];
  return p ? { ...d, panes: { ...d.panes, [paneId]: f(p) } } : d;
}

/** Sets the sizes of the split found at `path` (child indexes from the root). */
export function resizeSplit(d: Dashboard, path: number[], sizes: number[]): Dashboard {
  const visit = (t: Tile, depth: number): Tile => {
    if (t.type !== "split") return t;
    if (depth === path.length) return { ...t, sizes };
    return { ...t, children: t.children.map((c, i) => (i === path[depth] ? visit(c, depth + 1) : c)) };
  };
  return d.root ? { ...d, root: visit(d.root, 0) } : d;
}

export function nextColor(p: Pane): string {
  const used = new Set(p.signals.map((s) => s.color));
  return PALETTE.find((c) => !used.has(c)) ?? PALETTE[p.signals.length % PALETTE.length];
}

export function addSignal(p: Pane, signal: PaneSignal): Pane {
  if (p.signals.some((s) => s.id === signal.id && s.role === signal.role)) return p;
  return { ...p, signals: [...p.signals, { color: nextColor(p), ...signal }] };
}

/** Signal names that suggest what to show, for a first dashboard built from what a log contains. */
export interface EntrySummary {
  id: string;
  name: string;
  type: string;
}

const pick = (entries: EntrySummary[], tests: RegExp[], typeTest?: (t: string) => boolean) => {
  for (const test of tests) {
    const found = entries.find((e) => test.test(e.name) && (!typeTest || typeTest(e.type)));
    if (found) return found;
  }
  return undefined;
};

const isNumber = (t: string) => t === "double" || t === "float" || t === "int64";
const isPose = (t: string) => t === "struct:Pose2d" || t === "struct:Pose3d" || t === "double[]";

/** A useful first dashboard for a log: robot pose on the field, battery and current, swerve, console. */
export function autoDashboard(entries: EntrySummary[], name = "Overview"): Dashboard {
  let d = emptyDashboard(name);
  const pose = pick(entries, [/(^|\/)(EstimatedPose|Robot|RobotPose|Pose)$/i, /Odometry\/Robot$/i, /pose/i], isPose);
  const voltage = pick(entries, [/BatteryVoltage$/i, /InputVoltage$/i, /(PowerDistribution|PDH|PDP)\/Voltage$/i, /voltage/i], isNumber);
  const current = pick(entries, [/TotalCurrent(Amps)?$/i, /(PDH|PDP)\/Current$/i], isNumber);
  const enabled = pick(entries, [/^DS:enabled$/, /DriverStation\/Enabled$/i, /enabled$/i], (t) => t === "boolean");
  const modules = pick(entries, [/SwerveStates\/Measured$/i, /ModuleStates$/i, /SwerveStates/i, /swerve.*state/i], (t) => t === "struct:SwerveModuleState[]" || t === "double[]");
  const console = pick(entries, [/^messages$/, /Console$/i, /(^|\/)messages$/i], (t) => t === "string");
  let graph: Pane | undefined;
  if (pose) {
    const r = addPane(d, "field2d", { signals: [{ id: pose.id, role: "robot", color: PALETTE[0] }] });
    d = r.dashboard;
  }
  const graphSignals: PaneSignal[] = [];
  if (voltage) graphSignals.push({ id: voltage.id, axis: "left", color: PALETTE[3] });
  if (current) graphSignals.push({ id: current.id, axis: "right", color: PALETTE[1] });
  if (enabled) graphSignals.push({ id: enabled.id, axis: "discrete", color: PALETTE[2] });
  if (graphSignals.length || !pose) {
    const first = paneOrder(d.root)[0];
    const r = addPane(d, "graph", { signals: graphSignals, target: first, side: "bottom" });
    d = r.dashboard;
    graph = r.pane;
  }
  if (modules) {
    const first = paneOrder(d.root)[0];
    d = addPane(d, "swerve", { signals: [{ id: modules.id, color: PALETTE[4] }], target: first, side: "right" }).dashboard;
  }
  if (console && graph) d = addPane(d, "console", { signals: [{ id: console.id }], target: graph.id, side: "right" }).dashboard;
  return d;
}
