// What each source in a 2D field pane is drawn as, the way AdvantageScope's 2D field lists them: robots,
// ghosts, trajectories, vision targets, heatmaps, arrows, and swerve states and rotation overrides that
// attach to the robot above them. A source's type is kept in its role when Studio's layout has that role
// (robot, ghost, trajectory, vision, heatmap, points), and with its other options in the pane's options
// (`field2d:<id>|<role>`), so the 3D field and older dashboards still read the same pane.
import type { FieldRole, Pane, PaneSignal } from "../core/layout.ts";
import type { LogData } from "../core/source.ts";
import { yawOf } from "../core/geometry.ts";
import { mechanismOf } from "./MechanismView";
import { useStudio } from "../store";

export type FieldType =
  | "robot"
  | "ghost"
  | "trajectory"
  | "vision"
  | "heatmap"
  | "arrow"
  | "swerve"
  | "rotation"
  | "points"
  | "camera"
  // The 3D field's own (AdvantageScope's 3D Field types): drawn only there.
  | "component"
  | "mechanism"
  | "gamePiece"
  | "aprilTag"
  | "aprilTagIds"
  | "axes";
/** Which field a source list is for: the 3D field has more types, and calls the arrow a cone. */
export type FieldDim = "2d" | "3d";
export type HeatRange = "enabled" | "auto" | "teleop" | "teleop-no-endgame" | "full" | "visible";

export interface FieldObjectOptions {
  type?: FieldType;
  /** Robot: bumpers in the alliance color instead of the source's color. */
  alliance?: boolean;
  /** Ghost: fade out when the value stops updating. */
  fade?: boolean;
  /** Trajectory and vision: thick lines. */
  bold?: boolean;
  /** Trajectory from a single pose: its path over the visible time range or the whole log. */
  window?: "visible" | "full";
  /** Heatmap: which part of the log. */
  range?: HeatRange;
  /** Arrow: where the pose sits on the arrow. */
  position?: "center" | "back" | "front";
  /** Swerve states: which corner each module is, in log order. */
  order?: string;
  /** Rotation from a plain number. */
  degrees?: boolean;
  /** Mechanism: the robot's plane it is drawn in (x forward, y left, z up). */
  plane?: "xz" | "yz";
  /** AprilTag: family and printed size, AdvantageScope's variant ("36h11-6.5in", "16h5-6in"). */
  variant?: string;
  /** Camera: its horizontal field of view in degrees, and its picture's width over height ("fill": the pane's). Without either, the robot model's camera's lens. */
  fov?: number;
  aspect?: number | "fill";
}

export const FIELD_TYPES: { id: FieldType; label: string; hint: string }[] = [
  { id: "robot", label: "Robot", hint: "A robot with bumpers, a trail and its vision lines" },
  { id: "ghost", label: "Ghost", hint: "A see-through robot, for a setpoint or another estimate" },
  { id: "trajectory", label: "Trajectory", hint: "A path: a list of poses, or one pose over time" },
  { id: "vision", label: "Vision target", hint: "A line from the robot above it to each target" },
  { id: "heatmap", label: "Heatmap", hint: "Where it spent time" },
  { id: "arrow", label: "Arrow", hint: "An arrow at each pose" },
  { id: "swerve", label: "Swerve states", hint: "Module speeds drawn on the robot above it" },
  { id: "rotation", label: "Rotation override", hint: "Turns the robot above it to this heading" },
  { id: "points", label: "Points", hint: "A dot at each position" },
  { id: "component", label: "Component", hint: "Moves the robot model's articulated parts (Pose3d[] in robot coordinates)" },
  { id: "mechanism", label: "Mechanism", hint: "A Mechanism2d drawn on the robot above it" },
  { id: "gamePiece", label: "Game piece", hint: "The season's game piece at each pose" },
  { id: "aprilTag", label: "AprilTag", hint: "An AprilTag at each pose" },
  { id: "aprilTagIds", label: "AprilTag IDs", hint: "Numbers the AprilTags above it" },
  { id: "axes", label: "Axes", hint: "X, Y and Z axes at each pose" },
  { id: "camera", label: "Camera", hint: "A camera at each pose; the 3D field can look through it" },
];
/** Types only the 3D field draws. */
export const THREE_D_TYPES: FieldType[] = ["component", "mechanism", "gamePiece", "aprilTag", "aprilTagIds", "axes"];
export const typeLabel = (type: FieldType, dim: FieldDim = "2d") => (dim === "3d" && type === "arrow" ? "Cone" : (FIELD_TYPES.find((t) => t.id === type)?.label ?? type));
/** What a 3D-only type is on the 2D field: a dot. */
export const as2d = (type: FieldType): FieldType => (type === "gamePiece" || type === "aprilTag" || type === "axes" ? "points" : type);
/** A camera's choices: horizontal fields of view, and picture shapes. */
export const CAMERA_FOVS = [50, 60, 70, 80, 90, 100, 110, 120];
export const CAMERA_ASPECTS: { id: number | "fill"; label: string }[] = [
  { id: 4 / 3, label: "4:3" },
  { id: 16 / 10, label: "16:10" },
  { id: 16 / 9, label: "16:9" },
  { id: "fill", label: "Fills the view" },
];
export const APRILTAG_VARIANTS = [
  { id: "36h11-6.5in", label: "36h11, 6.5 in" },
  { id: "16h5-6in", label: "16h5, 6 in" },
];

/** Types that attach to the robot or ghost listed above them (AprilTag IDs: to the AprilTag above them). */
export const CHILD_TYPES: FieldType[] = ["vision", "swerve", "rotation", "component", "mechanism", "aprilTagIds"];
const ROLES: FieldRole[] = ["robot", "ghost", "trajectory", "vision", "heatmap", "points"];

export const SWERVE_ORDERS = [
  { id: "FL,FR,BL,BR", label: "FL, FR, BL, BR" },
  { id: "FL,FR,BR,BL", label: "FL, FR, BR, BL" },
  { id: "FR,FL,BR,BL", label: "FR, FL, BR, BL" },
  { id: "FL,BL,BR,FR", label: "FL, BL, BR, FR (counterclockwise)" },
];
export const HEAT_RANGES: { id: HeatRange; label: string }[] = [
  { id: "enabled", label: "While enabled" },
  { id: "auto", label: "Autonomous" },
  { id: "teleop", label: "Teleop" },
  { id: "teleop-no-endgame", label: "Teleop without endgame" },
  { id: "full", label: "Whole log" },
  { id: "visible", label: "Visible time range" },
];

export const sourceKey = (sig: PaneSignal) => `field2d:${sig.id}|${sig.role ?? "robot"}`;

export function objectOptions(pane: Pane, sig: PaneSignal): FieldObjectOptions {
  const raw = pane.options?.[sourceKey(sig)];
  if (typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as FieldObjectOptions) : {};
  } catch {
    return {};
  }
}

export const typeOf = (pane: Pane, sig: PaneSignal): FieldType => objectOptions(pane, sig).type ?? sig.role ?? "robot";

/** A rotation's heading, radians: a Rotation2d or Rotation3d (its yaw), or a plain number (radians, or degrees). */
export const rotationOf = (value: unknown, degrees: boolean): number | undefined => {
  if (typeof value === "number") return degrees ? (value * Math.PI) / 180 : value;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const v = value as Record<string, unknown>;
    if (typeof v.value === "number") return v.value;
    const q = (v.q ?? v) as Record<string, unknown>;
    if ([q.w, q.x, q.y, q.z].every((n) => typeof n === "number")) return yawOf([q.w, q.x, q.y, q.z] as [number, number, number, number]);
  }
  return undefined;
};

const mechanisms = new WeakMap<LogData, Map<string, { is: boolean; entries: number }>>();
/** Whether `id` is a Mechanism2d folder (its dims and ligaments), remembered per log until a live one gets new entries. */
export function isMechanism(log: LogData, id: string) {
  let known = mechanisms.get(log);
  if (!known) mechanisms.set(log, (known = new Map()));
  let k = known.get(id);
  if (!k || (!k.is && k.entries !== log.entries.length)) known.set(id, (k = { is: !log.signal(id) && !!mechanismOf(log, id), entries: log.entries.length }));
  return k.is;
}

/**
 * What a source is on the 3D field: the type picked for it, else what its value and name say
 * (AdvantageScope's choices: articulated parts from …/Components, the season's game pieces, swerve
 * states, rotations, Mechanism2d folders, AprilTag IDs), else its role.
 */
export function type3d(pane: Pane, sig: PaneSignal, log: LogData | undefined, gamePiece?: RegExp): FieldType {
  const picked = objectOptions(pane, sig).type;
  if (picked) return picked;
  const role = sig.role ?? "robot";
  if (!log) return role;
  const s = log.signal(sig.id);
  if (!s) return isMechanism(log, sig.id) ? "mechanism" : role;
  const t = s.type.replace(/^struct:/, "");
  const name = sig.id.split("/").pop() ?? "";
  if (/SwerveModuleState|SwerveModuleVelocity/.test(t)) return "swerve";
  if (/^Rotation[23]d$/.test(t)) return "rotation";
  if (/^(Pose3d|Transform3d)\[\]$/.test(t) && /^Components?(Poses)?$|^ComponentPoses$/i.test(name)) return "component";
  if ((role === "points" || role === "trajectory") && gamePiece?.test(name)) return "gamePiece";
  if (/^(double|int64|float)\[\]$/.test(t) && /tag.*ids?$|^ids$/i.test(name)) return "aprilTagIds";
  return role;
}

/** What a log value can be drawn as, by its type, so the picker offers only what makes sense. */
export function typesFor(type: string | undefined, kind?: string, dim: FieldDim = "2d", mechanism = false): FieldType[] {
  if (dim === "3d") return types3d(type, kind, mechanism);
  const t = (type ?? "").replace(/^struct:/, "");
  if (/SwerveModuleState|SwerveModuleVelocity/.test(t)) return ["swerve"];
  if (/^Rotation[23]d$/.test(t) || kind === "number") return ["rotation"];
  if (/^Translation[23]d$/.test(t)) return ["vision", "heatmap", "points"];
  if (/^Translation[23]d\[\]$/.test(t)) return ["trajectory", "vision", "heatmap", "points"];
  if (/(Swerve|Differential)Sample\[\]|^Trajectory$/.test(t)) return ["trajectory", "arrow", "robot", "ghost", "heatmap", "points"];
  return ["robot", "ghost", "trajectory", "vision", "heatmap", "arrow", "points", "camera"];
}

/** AdvantageScope's 3D Field types, by the value's type. */
function types3d(type: string | undefined, kind: string | undefined, mechanism: boolean): FieldType[] {
  if (mechanism) return ["mechanism"];
  const t = (type ?? "").replace(/^struct:/, "");
  if (/SwerveModuleState|SwerveModuleVelocity/.test(t)) return ["swerve"];
  if (/^Rotation[23]d$/.test(t) || kind === "number") return ["rotation"];
  if (/^(double|int64|float)\[\]$/.test(t)) return ["aprilTagIds", "robot", "ghost", "trajectory", "points"];
  if (/^Translation[23]d$/.test(t)) return ["vision", "heatmap", "points", "gamePiece"];
  if (/^Translation[23]d\[\]$/.test(t)) return ["trajectory", "vision", "heatmap", "points", "gamePiece"];
  if (/(Swerve|Differential)Sample\[\]|^Trajectory$/.test(t)) return ["trajectory", "arrow", "aprilTag", "axes", "heatmap"];
  const three = /3d/.test(t);
  return ["robot", "ghost", ...(three ? (["component"] as FieldType[]) : []), "trajectory", "vision", "heatmap", "arrow", "points", "gamePiece", "aprilTag", "axes", "camera"];
}

/** The type a signal starts as when it is dropped on a 2D field: AdvantageScope's choices, by its type, name and what the pane has. */
export function defaultType(log: LogData, id: string, pane: Pane): FieldType {
  const s = log.signal(id);
  const t = (s?.type ?? "").replace(/^struct:/, "");
  const name = id.toLowerCase();
  const hasRobot = pane.signals.some((x) => typeOf(pane, x) === "robot");
  const allowed = typesFor(s?.type, s?.kind);
  if (allowed.length === 1) return allowed[0];
  if (/vision|target|tag|camera|limelight|photon/.test(name) && allowed.includes("vision")) return "vision";
  if (/heat/.test(name) && allowed.includes("heatmap")) return "heatmap";
  if (t.endsWith("[]") || /(Swerve|Differential)Sample|^Trajectory$/.test(t) || /trajector|path/.test(name)) return allowed.includes("trajectory") ? "trajectory" : allowed[0];
  if (/^Translation/.test(t)) return hasRobot ? "vision" : "heatmap";
  if (/setpoint|target|desired|goal|reference|ghost/.test(name)) return "ghost";
  return hasRobot ? "ghost" : "robot";
}

const roleFor = (type: FieldType): FieldRole => (ROLES.includes(type as FieldRole) ? (type as FieldRole) : "points");

/** A pane with `sig` turned into `type`, its options carried over. `keep`: remember the type even when the role says it (the 3D field picks some types itself). */
export function withType(pane: Pane, sig: PaneSignal, type: FieldType, keep = false): Pane {
  const opts = objectOptions(pane, sig);
  const next: PaneSignal = { ...sig, role: roleFor(type) };
  const options = { ...pane.options };
  delete options[sourceKey(sig)];
  const kept: FieldObjectOptions = { ...opts, type: !keep && ROLES.includes(type as FieldRole) ? undefined : type };
  if (Object.values(kept).some((v) => v !== undefined)) options[sourceKey(next)] = JSON.stringify(kept);
  return { ...pane, options, signals: pane.signals.map((x) => (x === sig ? next : x)) };
}

/** A pane with `sig`'s options changed. */
export function withOptions(pane: Pane, sig: PaneSignal, patch: FieldObjectOptions): Pane {
  return { ...pane, options: { ...pane.options, [sourceKey(sig)]: JSON.stringify({ ...objectOptions(pane, sig), ...patch }) } };
}

/** Adds a signal to a 2D field pane as the type that fits it best. */
export function addFieldSource(paneId: string, id: string) {
  const s = useStudio.getState();
  const pane = s.workspace.dashboards.flatMap((d) => Object.values(d.panes)).find((p) => p.id === paneId);
  if (!s.log || !pane) return;
  const type = defaultType(s.log, id, pane);
  const role = roleFor(type);
  if (pane.signals.some((x) => x.id === id && (x.role ?? "robot") === role && typeOf(pane, x) === type)) return;
  s.addSignal(paneId, { id, role });
  if (role !== type)
    s.updatePane(paneId, (p) => {
      const sig = p.signals.find((x) => x.id === id && x.role === role);
      return sig ? withOptions(p, sig, { type }) : p;
    });
}

/**
 * For each source that attaches to a robot (vision, swerve, rotation, component, mechanism), the robot
 * or ghost listed above it, else the first robot; vision targets also attach to a camera, when that is
 * nearest above; for AprilTag IDs, the AprilTag source above them.
 */
export function parents(pane: Pane, typeFn: (sig: PaneSignal) => FieldType = (sig) => typeOf(pane, sig)): Map<PaneSignal, PaneSignal | undefined> {
  const out = new Map<PaneSignal, PaneSignal | undefined>();
  let last: PaneSignal | undefined;
  let lastTag: PaneSignal | undefined;
  let viewer: PaneSignal | undefined; // what vision targets are seen from
  const firstRobot = pane.signals.find((x) => typeFn(x) === "robot");
  for (const sig of pane.signals) {
    const type = typeFn(sig);
    if (type === "robot" || type === "ghost") last = viewer = sig;
    if (type === "camera") viewer = sig;
    if (type === "aprilTag") lastTag = sig;
    if (type === "aprilTagIds") out.set(sig, lastTag);
    else if (CHILD_TYPES.includes(type)) out.set(sig, (type === "vision" ? viewer : last) ?? firstRobot);
  }
  return out;
}
