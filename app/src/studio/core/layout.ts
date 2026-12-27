/** Studio's dashboards: named tilings of panes. Plain JSON, so they save, share, sync and can be built by
 * agents. Every change is a pure function from one workspace to the next. */
import type { ComputedDef } from "./computed.ts";
import { isControlWord } from "./driverStation.ts";

export const PANE_KINDS = ["graph", "field2d", "field3d", "table", "console", "stats", "swerve", "mechanism", "joysticks", "metadata", "video", "cameras", "points"] as const;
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
  cameras: "Cameras",
  points: "Points",
};

/** The kinds the Add view menus offer: the 2D and 3D field are one "Field" view, switched inside the pane (as in
 * DogLog), so the 3D one is reached from there. */
export const MENU_KINDS: readonly PaneKind[] = PANE_KINDS.filter((k) => k !== "field3d");
export const isFieldKind = (k: PaneKind) => k === "field2d" || k === "field3d";
/** What a pane's header and the Add view menus call a kind ("Field" for both fields). */
export const viewLabel = (k: PaneKind) => (isFieldKind(k) ? "Field" : PANE_LABEL[k]);

export type Axis = "left" | "right" | "discrete";
/** How a field pane draws a signal. */
export type FieldRole = "robot" | "ghost" | "trajectory" | "vision" | "points" | "heatmap";

export interface PaneSignal {
  id: string;
  color?: string;
  axis?: Axis;
  role?: FieldRole;
  hidden?: boolean;
  /** Line graph: show the derivative or integral instead of the value. */
  filter?: "differentiate" | "integrate";
  /** Line graph: how a numeric field is drawn (default stepped) and how thick (default normal). */
  line?: "stepped" | "smooth" | "points";
  size?: "bold" | "verybold";
  /** Line graph: how a discrete field is drawn (default stripes); "alerts" for a WPILib alerts group. */
  discrete?: "stripes" | "graph" | "samples" | "alerts";
  /** Statistics: a reference (setpoint) field, or the error of this field against reference `ref`. */
  stat?: "reference" | "relativeError" | "absoluteError";
  ref?: string;
  /** Statistics: count each logged value once, instead of weighing values by how long they lasted. */
  samples?: "logged";
  /** The view's own settings for this signal, as AdvantageScope's source options: swerve `arrangement` (which
   * module is drawn at each corner FL, FR, BL, BR, as source indexes "0,1,2,3"); points `shape`
   * (plus|cross|circle), `size` (small|medium|large), `groupSize` (colors every n points alike) and
   * `component` (x|y: a number array of one coordinate, paired with the next such signal). */
  options?: Record<string, string | number>;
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
  /** Computed entries defined on this dashboard: every log shown with it gets them. */
  computed?: ComputedDef[];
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

/**
 * Pane options that change how a pane is looked at, not what the dashboard holds, so a locked dashboard still
 * takes them: a graph's y zoom, a video's file and sync, a field's camera.
 */
export const VIEW_OPTIONS: ReadonlySet<string> = new Set(["leftMin", "leftMax", "rightMin", "rightMax", "video", "youtube", "offset", "locked", "cameras", "camera", "station", "fixedCamera", "fov", "follow", "bare"]);

/** Key order and absent-vs-undefined do not count as changes. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(value).sort()) {
    const v = (value as Record<string, unknown>)[k];
    if (v !== undefined) out[k] = canonical(v);
  }
  return out;
}

/** What a lock protects: the tiling and every pane's kind, title, signals and settings, minus view settings
 * (`VIEW_OPTIONS`, and whether a signal is hidden). Name, color, folder and the lock itself are not content. */
function lockedContent(d: Dashboard): string {
  const panes = Object.fromEntries(
    Object.entries(d.panes).map(([id, p]) => [
      id,
      {
        ...p,
        options: Object.fromEntries(Object.entries(p.options ?? {}).filter(([k]) => !VIEW_OPTIONS.has(k))),
        signals: p.signals.map(({ hidden: _hidden, ...rest }) => rest),
      },
    ]),
  );
  return JSON.stringify(canonical({ root: d.root, panes }));
}

/** Whether a lock refuses changing `before` into `after`: a locked dashboard that stays locked keeps its content. */
export function lockRefuses(before: Dashboard, after: Dashboard): boolean {
  return !!before.locked && !!after.locked && after !== before && lockedContent(before) !== lockedContent(after);
}

/** Applies `f` to one dashboard, unless the dashboard is locked and `f` changes its content (see `lockRefuses`). */
export function editDashboard(w: Workspace, id: string, f: (d: Dashboard) => Dashboard): { workspace: Workspace; refused: boolean } {
  const d = w.dashboards.find((x) => x.id === id);
  if (!d) return { workspace: w, refused: false };
  const next = f(d);
  if (lockRefuses(d, next)) return { workspace: w, refused: true };
  return { workspace: next === d ? w : mapDashboard(w, id, () => next), refused: false };
}

export function updateDashboard(w: Workspace, id: string, f: (d: Dashboard) => Dashboard): Workspace {
  return editDashboard(w, id, f).workspace;
}

/** A copy of a dashboard under a new id, with new pane ids so the copy's panes (pop-outs, focus, agents'
 * references) are its own. Unlocked, so the copy can be changed. */
export function duplicateDashboard(d: Dashboard, name = `${d.name} copy`): Dashboard {
  const ids = new Map(Object.keys(d.panes).map((id) => [id, newId("pane")]));
  const retile = (t: Tile): Tile => (t.type === "pane" ? { type: "pane", pane: ids.get(t.pane) ?? t.pane } : { ...t, sizes: [...t.sizes], children: t.children.map(retile) });
  const panes: Record<string, Pane> = {};
  for (const [id, p] of Object.entries(d.panes)) panes[ids.get(id)!] = { ...structuredClone(p), id: ids.get(id)! };
  return { ...structuredClone(d), id: newId("dash"), name, locked: false, root: d.root ? retile(d.root) : null, panes };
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

/**
 * Where a new pane reads best: next to the largest pane, splitting it along its longer side, so adding views
 * keeps a grid instead of a row of slivers. `aspect` is the dashboard's width / height.
 */
export function bestSpot(root: Tile | null, aspect = 1.6): { target?: string; side: Side } {
  let best: { target?: string; side: Side; area: number } = { side: "right", area: -1 };
  const visit = (t: Tile, w: number, h: number) => {
    if (t.type === "pane") {
      const area = w * h;
      // Prefer the earlier pane on ties so the grid fills in reading order.
      if (area > best.area + 1e-9) best = { target: t.pane, side: w >= h ? "right" : "bottom", area };
      return;
    }
    t.children.forEach((c, i) => visit(c, t.dir === "row" ? w * t.sizes[i] : w, t.dir === "column" ? h * t.sizes[i] : h));
  };
  if (root) visit(root, aspect, 1);
  return { target: best.target, side: best.side };
}

export function addPane(d: Dashboard, kind: PaneKind, opts: { target?: string; side?: Side; signals?: PaneSignal[]; title?: string; id?: string } = {}): { dashboard: Dashboard; pane: Pane } {
  let pane: Pane = { id: opts.id ?? newId("pane"), kind, signals: [], ...(opts.title ? { title: opts.title } : {}) };
  for (const signal of opts.signals ?? []) pane = addSignal(pane, signal);
  const spot = opts.target || opts.side ? { target: opts.target, side: opts.side } : bestSpot(d.root);
  return { dashboard: { ...d, panes: { ...d.panes, [pane.id]: pane }, root: insertTile(d.root, pane.id, spot.target, spot.side) }, pane };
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

/** `signal` swapped for `id` in its place, its settings and field options kept, and errors measured against it follow. */
export function replaceSignal(p: Pane, signal: { id: string; role?: FieldRole }, id: string): Pane {
  const options = { ...p.options };
  for (const [key, value] of Object.entries(options)) {
    const at = key.indexOf(`:${signal.id}|`);
    if (at < 0) continue;
    delete options[key];
    options[key.slice(0, at + 1) + id + key.slice(at + 1 + signal.id.length)] = value;
  }
  return {
    ...p,
    ...(p.options ? { options } : {}),
    signals: p.signals.map((s) => (s.id === signal.id && s.role === signal.role ? { ...s, id } : s.ref === signal.id ? { ...s, ref: id } : s)),
  };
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

/** Older builds saved a four-view Main without asking. Keep it available in its own tab. */
export function migrateStarter(w: Workspace): Workspace {
  const d = activeDashboard(w);
  if (w.dashboards.length !== 1 || d.name !== "Main" || d.locked || d.folder || d.color) return w;
  const panes = Object.values(d.panes);
  if (panes.map((p) => p.kind).join() !== "field2d,graph,swerve,console") return w;
  if (panes.some((p) => Object.keys(p).some((key) => !["id", "kind", "signals"].includes(key)))) return w;
  const blank = emptyDashboard("Blank");
  return { ...w, active: blank.id, dashboards: [blank, d] };
}

/** Match an existing layout when switching robots. Never populate an empty tab. */
export function fitWorkspace(w: Workspace, has: (id: string) => boolean): Workspace {
  const d = activeDashboard(w);
  if (!d.root) return w;
  const signals = (x: Dashboard) => Object.values(x.panes).flatMap((p) => p.signals);
  const shown = (x: Dashboard) => signals(x).filter((s) => has(s.id)).length;
  if (!signals(d).length || shown(d)) return w;
  let best: Dashboard | null = null;
  let most = 0;
  for (const x of w.dashboards) {
    const n = shown(x);
    if (n > most) [best, most] = [x, n];
  }
  return best ? { ...w, active: best.id } : w;
}

/** A useful first dashboard for a log: robot pose on the field, battery and current, swerve, console. */
export function autoDashboard(entries: EntrySummary[], name = "Overview"): Dashboard {
  let d = emptyDashboard(name);
  const pose = pick(entries, [/(^|\/)(EstimatedPose|Robot|RobotPose|Pose)$/i, /Odometry\/Robot$/i, /pose/i], isPose);
  const voltage = pick(entries, [/BatteryVoltage$/i, /InputVoltage$/i, /(PowerDistribution|PDH|PDP)\/Voltage$/i, /voltage/i], isNumber);
  const current = pick(entries, [/TotalCurrent(Amps)?$/i, /(PDH|PDP)\/Current$/i], isNumber);
  // The robot's own enabled flag only (not a subsystem's or LiveWindow's "… Enabled").
  const enabled = pick(entries, [/^DS:enabled$/, /DriverStation\/Enabled$/i, /(^|\/)(Robot|DS)\/?Enabled$/i, /^\/?Enabled$/i], (t) => t === "boolean");
  // WPILib 2027 packs the flag into DS:controlWord; its field graphs like any boolean.
  const word = enabled ? undefined : entries.find((e) => isControlWord(e.type, e.name));
  const enabledId = enabled?.id ?? (word && `${word.id}#enabled`);
  const modules = pick(entries, [/SwerveStates\/Measured$/i, /ModuleStates$/i, /SwerveStates/i, /swerve.*state/i], (t) => t === "struct:SwerveModuleState[]" || t === "struct:SwerveModuleVelocity[]" || t === "double[]");
  const console = pick(entries, [/^messages$/, /Console$/i, /(^|\/)messages$/i], (t) => t === "string");
  let graph: Pane | undefined;
  if (pose) {
    const r = addPane(d, "field2d", { signals: [{ id: pose.id, role: "robot", color: PALETTE[0] }] });
    d = r.dashboard;
  }
  const graphSignals: PaneSignal[] = [];
  if (voltage) graphSignals.push({ id: voltage.id, axis: "left", color: PALETTE[3] });
  // Current goes on its own axis only when voltage shares the graph.
  if (current) graphSignals.push({ id: current.id, axis: voltage ? "right" : "left", color: PALETTE[1] });
  if (enabledId) graphSignals.push({ id: enabledId, axis: "discrete", color: PALETTE[2] });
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
  // WPILib alert groups (string[] errors beside warnings) show in the console as they are raised and cleared.
  const alerts = entries.filter((e) => e.type === "string[]" && /\/errors$/.test(e.name) && entries.some((w) => w.name === e.name.replace(/errors$/, "warnings")));
  if (console && graph) d = addPane(d, "console", { signals: [{ id: console.id }, ...alerts.map((a) => ({ id: a.id }))], target: graph.id, side: "right" }).dashboard;
  return d;
}
