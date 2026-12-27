// Studio's 3D field, as AdvantageScope's 3D Field tab draws it: the season's real field model and
// the team's robot CAD (AdvantageScope's Field3d_/Robot_ assets, three/advantageScope.ts), and every
// AdvantageScope 3D object type: robots and ghosts with what attaches to them (components, 2D
// mechanisms, vision targets, swerve states, rotation overrides), trajectories, heatmaps, game pieces,
// AprilTags with their IDs, axes, cones and cameras. Each source's type is picked in the
// same source list as the 2D field (fieldObjects.ts). World coordinates are WPILib's field
// coordinates: metres, origin at the blue alliance's right corner, x down the field, z up.
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Settings2, SlidersHorizontal } from "lucide-react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import type { Pane, PaneSignal } from "../core/layout.ts";
import { CAMERAS, cameraOf, fovOf, FOV_CHOICES, FOV_MAX, FOV_MIN, type CameraMode } from "./cameraModes.ts";
import { fieldSystemOf, frameOf, systemFor, toBlue, toBlue3, type CoordinateSystem } from "./coordinates.ts";
import { DrawnState } from "./drawnState.ts";
import { useRenderMode } from "./renderMode.ts";
import { usePrefs } from "../prefs";
import { BUILTIN_FIELDS, DEFAULT_STATIONS, STANDARD_LENGTH, STANDARD_WIDTH, axesField, evergreenField, isBuiltinField, type BuiltinField } from "../../three/builtinFields.ts";
import type { LogData } from "../core/source.ts";
import { matchPeriods, type Period } from "../core/match.ts";
import { moduleStates, poses3, type Pose3 } from "../core/geometry.ts";
import { useStudio } from "../store";
import { readTheme, type Theme } from "./canvas";
import { FieldSources, heatmapCanvas, inRange, seasonFor, shortName, timesBetween } from "./Field2D";
import { AssignFooter, POSE_GROUPS } from "./AssignFooter";
import { bestKind } from "../actions";
import { RobotSetup } from "./RobotSetup";
import { mechanismOf, rootPosition } from "./MechanismView";
import type { MenuItem } from "../Menu";
import { setSignalOptions } from "../signalOptions";
import { SWERVE_ORDERS, objectOptions, parents, rotationOf, type3d, type FieldObjectOptions, type FieldType } from "./fieldObjects";
import type { Season } from "../../suite/core/seasons.ts";
import { desktop } from "../../suite/native";
import { useRobotRepo } from "../../suite/robotRepo";
import { tagMesh } from "../../three/aprilTags.ts";
import { exposeScene, pickAt, sceneReport } from "../../three/inspect.ts";
import { robotSizeFor } from "./robotSize.ts";
import {
  IN,
  assets,
  disposeOwned,
  downloadables,
  downloadAsset,
  fieldModel,
  gamePieceNames,
  isDownloading,
  onDownload,
  onModelLoad,
  ownedByCache,
  paint,
  parseConfig,
  pieceModel,
  projectRobot,
  robotModel,
  rotations,
  seasonField,
  stagedPieces,
  type Asset,
  type AssetConfig,
  type Downloadable,
  type PieceShape,
} from "../../three/advantageScope.ts";
import { viewTime } from "../timeSelection";
import { cameraInfo, cameraMount, cameraNow, orionCameras, verticalFov } from "../core/orion.ts";

/** Driver stations: AdvantageScope's order (blue 1-3, red 1-3), or "auto" from the log. Older panes said "blue"/"red". */
const STATIONS = ["Blue 1", "Blue 2", "Blue 3", "Red 1", "Red 2", "Red 3"];
const stationOf = (pane: Pane): number | "auto" => {
  const s = pane.options?.station;
  if (s !== undefined && s !== "auto" && Number.isInteger(Number(s)) && Number(s) >= 0 && Number(s) < 6) return Number(s);
  if (s === undefined && pane.options?.camera === "blue") return 1;
  if (s === undefined && pane.options?.camera === "red") return 4;
  return "auto";
};
/**
 * Which camera the robot camera view looks through: an index into the robot model's own cameras followed
 * by the pane's Camera sources. Until one is picked, the first Camera source, else the model's first camera.
 */
export const fixedOf = (pane: Pane, ofModel: number, sources: number) => {
  const picked = pane.options?.fixedCamera;
  const index = picked === undefined || picked === "" ? (sources ? ofModel : 0) : Number(picked) || 0;
  return Math.max(0, Math.min(index, ofModel + sources - 1));
};

/**
 * Which robot model: the team's CAD (default when there is one), another asset by name, or the simple
 * box. The pane's choice (`pane.options.robot`) is every robot's and ghost's; a source's own
 * (`PaneSignal.options.model`, AdvantageScope's per-source model) overrides it.
 */
const BOX = "box";
const modelOf = (sig: PaneSignal) => (typeof sig.options?.model === "string" && sig.options.model ? sig.options.model : undefined);
/** A game piece source's own piece: one of the field model's `gamePieces` by name (else the season's). */
/** The 3D field a pane shows (AdvantageScope's field picker): "" the season's, a built-in one, or a Field3d_ asset's folder name. */
export const fieldChoiceOf = (pane: Pane) => (typeof pane.options?.field3d === "string" ? pane.options.field3d : "");
const pieceOf = (sig: PaneSignal) => (typeof sig.options?.gamePiece === "string" && sig.options.gamePiece ? sig.options.gamePiece : undefined);

/** Changes whenever light/dark or the accent changes. */
function useThemeKey() {
  const [key, setKey] = useState(0);
  useEffect(() => {
    const mo = new MutationObserver(() => setKey((k) => k + 1));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-accent", "class", "style"] });
    return () => mo.disconnect();
  }, []);
  return key;
}

const MB = (bytes: number) => `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;

/** "Field3d_2025FRCFieldAndyMarkV3" as "2025 FRC Field Andy Mark V3". */
export const fieldLabel = (folder: string) =>
  folder
    .replace(/^Field3d_/, "")
    .replace(/^(\d{4})(\d{4})/, "$1-$2")
    .replace(/(\d)([A-Z])/g, "$1 $2")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");

/** AdvantageScope's "Set FOV…": any whole number of degrees from 10 to 160, with the usual ones to pick from. */
function FovInput({ value, set }: { value: number; set: (fov: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const valid = (text: string) => {
    const v = Number(text);
    return text.trim() !== "" && Number.isInteger(v) && v >= FOV_MIN && v <= FOV_MAX ? v : undefined;
  };
  const commit = (text: string) => {
    const v = valid(text);
    if (v === undefined) setDraft(String(value));
    else set(v);
  };
  return (
    <label className="st-three-robot st-three-fov" title={`The camera's vertical field of view, ${FOV_MIN}° to ${FOV_MAX}°`}>
      <input
        type="number"
        aria-label="Field of view"
        min={FOV_MIN}
        max={FOV_MAX}
        step={1}
        list="st-three-fovs"
        value={draft}
        aria-invalid={valid(draft) === undefined || undefined}
        onChange={(e) => {
          setDraft(e.target.value);
          const v = valid(e.target.value);
          if (v !== undefined) set(v);
        }}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && commit(e.currentTarget.value)}
      />
      <span aria-hidden>° view</span>
      <datalist id="st-three-fovs">
        {FOV_CHOICES.map((f) => (
          <option key={f} value={f} />
        ))}
      </datalist>
    </label>
  );
}

const isDark = (theme: Theme) => {
  const hsl = { h: 0, s: 0, l: 0 };
  new THREE.Color(theme.panel).getHSL(hsl);
  return hsl.l < 0.5;
};

/** The field from the season's 2D drawing, for when the real model is not on this computer. */
function simpleField(season: Season, theme: Theme) {
  const f = season.field;
  const group = new THREE.Group();
  group.name = "simple-field";
  const dark = isDark(theme);
  const carpet = new THREE.Mesh(new THREE.PlaneGeometry(f.length, f.width), new THREE.MeshStandardMaterial({ color: dark ? "#2c2f36" : "#d5d9e0", roughness: 0.95 }));
  carpet.position.set(f.length / 2, f.width / 2, 0);
  group.add(carpet);
  const structure = new THREE.MeshStandardMaterial({ color: dark ? "#5d6470" : "#9aa3b1", roughness: 0.7 });
  const blue = new THREE.MeshStandardMaterial({ color: theme.blue, transparent: true, opacity: 0.45 });
  const red = new THREE.MeshStandardMaterial({ color: theme.redAlliance, transparent: true, opacity: 0.45 });
  for (const d of f.decorations ?? []) {
    if ((d.kind === "polygon" || d.kind === "circle") && (d.style === "structure" || d.style === "blue" || d.style === "red")) {
      const shape = new THREE.Shape();
      if (d.kind === "circle") shape.absarc(d.center[0], d.center[1], d.radius, 0, Math.PI * 2, false);
      else d.points.forEach((p, i) => (i ? shape.lineTo(p[0], p[1]) : shape.moveTo(p[0], p[1])));
      const height = d.style === "structure" ? 0.55 : 0.02;
      group.add(new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false }), d.style === "blue" ? blue : d.style === "red" ? red : structure));
    } else if (d.kind === "line" && /tape/i.test(d.style)) {
      const color = d.style === "blueTape" ? theme.blue : d.style === "redTape" ? theme.redAlliance : dark ? "#e8ebf0" : "#ffffff";
      group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(d.points.map((p) => new THREE.Vector3(p[0], p[1], 0.005))), new THREE.LineBasicMaterial({ color })));
    }
  }
  const wall = new THREE.MeshStandardMaterial({ color: dark ? "#8b95a5" : "#b7c0cc", transparent: true, opacity: 0.45 });
  const wallH = 0.5;
  for (const [x, y, lx, ly] of [
    [f.length / 2, 0, f.length, 0.05],
    [f.length / 2, f.width, f.length, 0.05],
    [0, f.width / 2, 0.05, f.width],
    [f.length, f.width / 2, 0.05, f.width],
  ]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(lx, ly, wallH), x === 0 ? blue : x === f.length ? red : wall);
    m.position.set(x, y, wallH / 2);
    group.add(m);
  }
  return group;
}

/** A clean bumper box: alliance-coloured bumpers, a dark frame and a white arrow at the front. */
function boxRobot([length, width]: [number, number]) {
  const g = new THREE.Group();
  const bumper = new THREE.MeshStandardMaterial({ color: "#2d56d6", roughness: 0.6 });
  const frame = new THREE.MeshStandardMaterial({ color: "#2b2e36", roughness: 0.55, metalness: 0.1 });
  const mark = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.5 });
  const bh = 0.13,
    bt = 0.085,
    z0 = 0.02;
  for (const [x, y, lx, ly] of [
    [0, width / 2 - bt / 2, length, bt],
    [0, -width / 2 + bt / 2, length, bt],
    [length / 2 - bt / 2, 0, bt, width - 2 * bt],
    [-length / 2 + bt / 2, 0, bt, width - 2 * bt],
  ]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(lx, ly, bh), bumper);
    m.position.set(x, y, z0 + bh / 2);
    g.add(m);
  }
  const inner = Math.min(length, width) - 2 * bt;
  const body = new THREE.Mesh(new THREE.BoxGeometry(length - 2 * bt, width - 2 * bt, 0.16), frame);
  body.position.z = z0 + 0.08 + 0.02;
  g.add(body);
  const arrow = new THREE.Shape();
  const a = inner * 0.32;
  arrow.moveTo(a, 0);
  arrow.lineTo(-a * 0.55, a * 0.62);
  arrow.lineTo(-a * 0.25, 0);
  arrow.lineTo(-a * 0.55, -a * 0.62);
  arrow.closePath();
  const tip = new THREE.Mesh(new THREE.ExtrudeGeometry(arrow, { depth: 0.012, bevelEnabled: false }), mark);
  tip.position.z = z0 + 0.18 + 0.02;
  g.add(tip);
  return { obj: g, bumper };
}

const place = new THREE.Matrix4();
const spot = new THREE.Vector3();
const turn = new THREE.Quaternion();
const ONE = new THREE.Vector3(1, 1, 1);
const Z = new THREE.Vector3(0, 0, 1);

const quat = (p: Pose3) => new THREE.Quaternion(p.q[1], p.q[2], p.q[3], p.q[0]).normalize();
const poseMatrix = (p: Pose3, out = new THREE.Matrix4()) => out.compose(spot.set(p.x, p.y, p.z), turn.set(p.q[1], p.q[2], p.q[3], p.q[0]).normalize(), ONE);
function applyPose(obj: THREE.Object3D, p: Pose3) {
  obj.position.set(p.x, p.y, p.z);
  obj.quaternion.copy(quat(p));
}

/** Instanced copies of a shape, growing as needed: at poses, or at any matrices (with colours). */
class Instances {
  meshes: THREE.InstancedMesh[] = [];
  constructor(
    private scene: THREE.Object3D,
    private parts: { geometry: THREE.BufferGeometry; material: THREE.Material }[],
    private base = new THREE.Matrix4(),
  ) {}
  private ensure(n: number) {
    if (this.meshes.length && this.meshes[0].instanceMatrix.count >= n) return;
    this.drop();
    const capacity = Math.max(16, n * 2);
    this.meshes = this.parts.map((p) => {
      const m = new THREE.InstancedMesh(p.geometry, p.material, capacity);
      m.frustumCulled = false;
      this.scene.add(m);
      return m;
    });
  }
  set(poses: Pose3[], rotate: boolean) {
    this.ensure(poses.length);
    poses.forEach((p, i) => {
      if (rotate) poseMatrix(p, place);
      else place.makeTranslation(p.x, p.y, p.z);
      place.multiply(this.base);
      for (const m of this.meshes) m.setMatrixAt(i, place);
    });
    this.finish(poses.length);
  }
  setMatrices(matrices: THREE.Matrix4[], colors?: THREE.Color[]) {
    this.ensure(matrices.length);
    matrices.forEach((mat, i) => {
      for (const m of this.meshes) {
        m.setMatrixAt(i, mat);
        if (colors) m.setColorAt(i, colors[i]);
      }
    });
    for (const m of this.meshes) if (colors && m.instanceColor) m.instanceColor.needsUpdate = true;
    this.finish(matrices.length);
  }
  private finish(n: number) {
    for (const m of this.meshes) {
      m.count = n;
      m.instanceMatrix.needsUpdate = true;
    }
  }
  drop() {
    for (const m of this.meshes) {
      this.scene.remove(m);
      m.dispose();
    }
    this.meshes = [];
  }
}

/** Thick line segments whose buffer is rewritten in place (a new one each frame would leak GPU memory). */
class Segments {
  line: LineSegments2;
  private capacity = 0;
  constructor(
    private scene: THREE.Object3D,
    material: LineMaterial,
  ) {
    this.line = new LineSegments2(new LineSegmentsGeometry(), material);
    this.line.frustumCulled = false;
    scene.add(this.line);
  }
  /** Six numbers per segment: from x, y, z to x, y, z. */
  set(points: number[]) {
    const n = points.length / 6;
    if (!n && !this.capacity) {
      this.line.visible = false;
      return;
    }
    if (n > this.capacity) {
      this.line.geometry.dispose();
      this.capacity = Math.max(16, n * 2);
      const g = new LineSegmentsGeometry();
      g.setPositions(new Float32Array(this.capacity * 6));
      this.line.geometry = g;
    }
    const attr = this.line.geometry.getAttribute("instanceStart") as THREE.InterleavedBufferAttribute;
    (attr.data.array as Float32Array).set(points);
    attr.data.needsUpdate = true;
    this.line.geometry.instanceCount = n;
    this.line.visible = n > 0;
  }
  drop() {
    this.scene.remove(this.line);
    this.line.geometry.dispose();
  }
}

/** What the pane shows under the picture: which field and robot, and how to get the real ones. */
interface Info {
  loading: boolean;
  /** The real field model is shown (its name), or the simple one (undefined). */
  field?: string;
  /** The pane's field (the season's, or the one picked) can be downloaded. */
  offer?: Downloadable;
  /** 3D field models on this computer: what the field picker offers besides downloads. */
  fields: Asset[];
  /** Why the download is not offered (offline, web build). */
  why?: string;
  /** The app's own field model coming over the network (the web Studio): bytes so far and in all. */
  fetching?: { received: number; total?: number };
  /** Robot models on this computer (team's first). */
  robots: Asset[];
  /** Robot drawn as CAD (its name), or the simple box. */
  robot?: string;
  /** The robot model's fixed cameras (AdvantageScope's `cameras`). */
  cameras: string[];
  /** The field model's game pieces (its config's `gamePieces`), by name: what a game piece source can be. */
  pieces: string[];
}

interface Handle {
  retheme: () => void;
  camera: (mode: CameraMode) => void;
  schedule: () => void;
}

const RED_ALLIANCE = [/^(NT:)?\/FMSInfo\/IsRedAlliance$/, /DriverStation\/IsRedAlliance$/];
const AK_STATION = /(^|\/)DriverStation\/AllianceStation$/;
const STATION_NUMBER = /(FMSInfo|DriverStation)\/StationNumber$/;
const logKeys = new WeakMap<LogData, { red?: string; ak?: string; number?: string; periods: Period[] }>();
/** The log's alliance and station signals (AdvantageScope's keys), found once per log. */
function keysOf(log: LogData) {
  let k = logKeys.get(log);
  if (!k) {
    const find = (re: RegExp) => log.entries.find((e) => re.test(e.name))?.key;
    k = { red: RED_ALLIANCE.map(find).find(Boolean), ak: find(AK_STATION), number: find(STATION_NUMBER), periods: matchPeriods(log) };
    logKeys.set(log, k);
  }
  return k;
}
/** Whether the robot is on the red alliance at `time`: AdvantageKit's station (1-3 red) or the FMS flag. */
function redAt(log: LogData, time: number) {
  const k = keysOf(log);
  if (k.ak) {
    const v = Number(log.valueAt(k.ak, time));
    return v >= 1 && v <= 3;
  }
  return k.red ? log.valueAt(k.red, time) === true : false;
}
/** The driver station at `time` in AdvantageScope's order (blue 1-3 = 0-2, red 1-3 = 3-5), or -1. */
function stationAt(log: LogData, time: number) {
  const k = keysOf(log);
  if (k.ak) {
    const v = Number(log.valueAt(k.ak, time));
    return v >= 1 && v <= 3 ? v + 2 : v >= 4 && v <= 6 ? v - 4 : -1;
  }
  if (k.number) {
    const n = Number(log.valueAt(k.number, time));
    if (n >= 1 && n <= 3) return redAt(log, time) ? n + 2 : n - 1;
  }
  return -1;
}

/** A rotation override: Rotation3d's full rotation, else the heading (Rotation2d or a number) as yaw. */
function overrideRotation(value: unknown, degrees: boolean): [number, number, number, number] | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const q = ((value as Record<string, unknown>).q ?? value) as Record<string, unknown>;
    if ([q.w, q.x, q.y, q.z].every((n) => typeof n === "number")) return [q.w, q.x, q.y, q.z] as [number, number, number, number];
  }
  const yaw = rotationOf(value, degrees);
  return yaw === undefined ? undefined : [Math.cos(yaw / 2), 0, 0, Math.sin(yaw / 2)];
}

/** Each ligament of a Mechanism2d at `time`: start, end (mechanism metres), colour and weight; and the mechanism's width. */
function mechanismLines(log: LogData, prefix: string, time: number, cache: Map<string, ReturnType<typeof mechanismOf>>) {
  if (!cache.has(prefix)) cache.set(prefix, mechanismOf(log, prefix));
  const m = cache.get(prefix);
  if (!m) return undefined;
  const value = (path: string) => log.valueAt(`${prefix}/${path}`, time);
  const dims = value("dims");
  const width = Array.isArray(dims) && typeof dims[0] === "number" ? dims[0] : 3;
  const lines: { start: [number, number]; end: [number, number]; color: string; weight: number }[] = [];
  type Ligament = { path: string; children: Ligament[] };
  const walk = (lig: Ligament, x: number, y: number, base: number) => {
    const angle = base + (Number(log.valueAt(`${prefix}/${lig.path}/angle`, time)) || 0);
    const length = Number(log.valueAt(`${prefix}/${lig.path}/length`, time)) || 0;
    const color = log.valueAt(`${prefix}/${lig.path}/color`, time);
    const weight = Number(log.valueAt(`${prefix}/${lig.path}/weight`, time)) || 6;
    const ex = x + Math.cos((angle * Math.PI) / 180) * length,
      ey = y + Math.sin((angle * Math.PI) / 180) * length;
    lines.push({ start: [x, y], end: [ex, ey], color: typeof color === "string" && color ? color : "#c0c4cc", weight });
    for (const c of lig.children) walk(c, ex, ey, angle);
  };
  for (const r of m.roots) {
    const [x, y] = rootPosition(log, `${prefix}/${r.path}`, time);
    for (const lig of r.ligaments) walk(lig, x, y, 0);
  }
  return { width, lines };
}

const CORNERS: Record<string, [number, number]> = { FL: [1, 1], FR: [1, -1], BL: [-1, 1], BR: [-1, -1] };
/** The camera looks down its -z with y up; AdvantageScope's camera poses look down x with z up. */
const CAMERA_TURN = rotations([
  { axis: "z", degrees: -90 },
  { axis: "y", degrees: -90 },
]);
/** The edges of what a camera at `at` sees (x out of the lens, y left, z up), `depth` metres out, as line segment ends. */
function viewPyramid(at: THREE.Matrix4, vfov: number, aspect: number, depth: number): number[] {
  const z = depth * Math.tan((vfov * Math.PI) / 360),
    y = z * aspect;
  const corners = [
    [y, z],
    [-y, z],
    [-y, -z],
    [y, -z],
  ].map(([cy, cz]) => new THREE.Vector3(depth, cy, cz).applyMatrix4(at).toArray());
  const eye = new THREE.Vector3().setFromMatrixPosition(at).toArray();
  return corners.flatMap((c, i) => [...eye, ...c, ...c, ...corners[(i + 1) % 4]]);
}
const is2d = (type: string | undefined) => /2d/.test(type ?? "");

export default function Field3D({ pane }: { pane: Pane }) {
  const host = useRef<HTMLDivElement>(null);
  const paneRef = useRef(pane);
  paneRef.current = pane;
  const season = seasonFor(pane);
  const mode = cameraOf(pane);
  const station = stationOf(pane);
  const robotChoice = pane.options?.robot as string | undefined;
  const fieldChoice = fieldChoiceOf(pane);
  // AdvantageScope's rendering preferences: a new mode or antialiasing builds the renderer again.
  const { mode: renderMode } = useRenderMode();
  const antialias = usePrefs((p) => p.antialias);
  const log = useStudio((s) => s.log);
  const themeKey = useThemeKey();
  const [version, setVersion] = useState(0);
  /** Kept across rebuilds of the view (a finished field download redraws it): pointer over it, its focus, keys held down. */
  const flyKeys = useRef({ hovering: false, focused: false, held: new Set<string>() });
  const [info, setInfo] = useState<Info>({ loading: true, robots: [], cameras: [], pieces: [], fields: [] });
  const [progress, setProgress] = useState<{ received?: number; total?: number; error?: string } | undefined>();
  const [setup, setSetup] = useState(false);
  // The view's less used choices (field of view, field and robot model) open beside the camera buttons.
  const [more, setMore] = useState(false);
  const [hideNote, setHideNote] = useState(false);
  const handle = useRef<Handle>(undefined);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  // The open project's robot code, whose committed robot model is the team robot shown by default.
  const [repo] = useRobotRepo();

  useEffect(() => {
    let disposed = false;
    setInfo({ loading: true, robots: [], cameras: [], pieces: [], fields: [] });
    const el = host.current!;
    let theme = readTheme(el);
    const cinematic = renderMode === "cinematic";
    const lowPower = renderMode === "low-power";
    const renderer = new THREE.WebGLRenderer({ antialias, alpha: true, powerPreference: cinematic ? "high-performance" : lowPower ? "low-power" : "default" });
    // Low power: three quarters of the resolution (AdvantageScope's), and at most 30 frames a second (schedule()).
    // A camera tile (embedded) is one of several drawn at once: at most 20 frames a second, at the screen's own pixels.
    const embedded = !!pane.options?.embedded;
    renderer.setPixelRatio(embedded ? 1 : Math.min(2, window.devicePixelRatio || 1) * (lowPower ? 0.75 : 1));
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.shadowMap.enabled = cinematic;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.dataset.render = renderMode;
    renderer.domElement.dataset.antialias = String(antialias);
    renderer.domElement.setAttribute("aria-label", "3D field view. Drag to turn, right-drag to move, scroll to zoom, W A S D to fly, Q and E down and up, I J K L to look around, Shift to go faster.");
    renderer.domElement.setAttribute("role", "img");
    // Focusable, so the keys fly the camera while the view has focus (a click gives it focus).
    renderer.domElement.tabIndex = 0;
    el.prepend(renderer.domElement);
    const scene = new THREE.Scene();
    // Orion cameras' views (core/orion.ts): a frustum each, by camera name, rebuilt when its lens changes.
    const frustums = new Map<string, { obj: THREE.LineSegments; lens: string }>();
    // CAD materials are physically based: without something to reflect they render black.
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.35;
    // Cinematic: AdvantageScope's dim sky, three shadow-casting spot lights over the field and a red and a
    // blue glow over each alliance's half. The others: an even sky with a sun and a fill light.
    scene.add(new THREE.HemisphereLight(0xffffff, 0x3c3f4a, cinematic ? 0.5 : 1.9));
    // The rig sits at the field centre in AdvantageScope's frame (x toward the blue wall), as its lights are given.
    const rig = new THREE.Group();
    rig.rotation.z = Math.PI;
    scene.add(rig);
    if (cinematic) {
      for (const [x, y, z, tx, ty, tz] of [
        [0, 1, 8, 0, -2, 0],
        [6, -3, 8, 6, 2, 0],
        [-6, -3, 8, -6, 2, 0],
      ]) {
        const spot = new THREE.SpotLight(0xffffff, 150, 0, (50 * Math.PI) / 180, 0.2, 2);
        spot.position.set(x, y, z);
        spot.target.position.set(tx, ty, tz);
        spot.castShadow = true;
        spot.shadow.mapSize.set(2048, 2048);
        spot.shadow.bias = -0.0001;
        rig.add(spot, spot.target);
      }
      const redGlow = new THREE.PointLight(0xff0000, 60);
      redGlow.position.set(-4.5, 0, 5);
      const blueGlow = new THREE.PointLight(0x0000ff, 60);
      blueGlow.position.set(4.5, 0, 5);
      rig.add(redGlow, blueGlow);
    } else {
      const sun = new THREE.DirectionalLight(0xffffff, 1.35);
      sun.position.set(3, -5, 12);
      const fill = new THREE.DirectionalLight(0xdfe6ff, 0.45);
      fill.position.set(-6, 5, 8);
      scene.add(sun, fill);
    }

    const camera = new THREE.PerspectiveCamera(fovOf(pane), 1, 0.05, 250);
    camera.up.set(0, 0, 1);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.zoomToCursor = true;
    // Free to look from any angle and go anywhere: zooming in flies through the point instead of stopping at it.
    controls.maxPolarAngle = Math.PI - 0.05;
    controls.maxDistance = 200;
    controls.minDistance = 0.2;

    let size = { length: season.field.length, width: season.field.width };
    rig.position.set(size.length / 2, size.width / 2, 0);
    // The convention the field's own poses use (AdvantageScope's "automatic"): the season's until a model says.
    let fieldSystem: CoordinateSystem = fieldSystemOf({}, String(season.year));
    // Until the person moves the camera, the field view keeps the whole field framed whatever the pane's shape.
    let framed = modeRef.current === "orbit";
    // The person has turned or moved the camera since the last preset.
    let moved = false;
    let tween: { p0: THREE.Vector3; t0: THREE.Vector3; p1: THREE.Vector3; t1: THREE.Vector3; start: number } | undefined;
    // Orbit robot: where the robot was (and its heading) when the camera last moved with it.
    let following: { at: THREE.Vector3; yaw: number } | undefined;
    let wantFollow = modeRef.current === "follow";
    let shownStation = -2;
    let frame = 0;
    let wait = 0;
    let lastFrame = 0;
    // A frame asked for by `schedule` is always drawn; one asked for by `request`, because the log, the time or the
    // camera moved on, only when that changes the picture.
    let stale = true;
    const lastDrawn = new DrawnState();
    let frames = 0;
    const schedule = () => {
      stale = true;
      request();
    };
    const request = () => {
      if (frame || wait || disposed) return;
      const early = lowPower || embedded ? lastFrame + 1000 / (embedded ? 20 : 30) - performance.now() : 0;
      if (early > 0)
        wait = window.setTimeout(() => {
          wait = 0;
          request();
        }, early);
      else frame = requestAnimationFrame(render);
    };
    const go = (p: THREE.Vector3, t: THREE.Vector3, animate: boolean) => {
      if (!animate) {
        camera.position.copy(p);
        controls.target.copy(t);
        tween = undefined;
      } else tween = { p0: camera.position.clone(), t0: controls.target.clone(), p1: p, t1: t, start: performance.now() };
      schedule();
    };
    // The field seen from the scoring-table side at 50°, as close as it can be with all of it in view
    // (walls and driver stations too), whatever the pane's shape: found by projecting its corners.
    const probe = camera.clone();
    const corner = new THREE.Vector3();
    const fieldView = () => {
      const { length, width } = size;
      const pitch = (50 * Math.PI) / 180;
      const target = new THREE.Vector3(length / 2, width / 2, 0);
      const dir = new THREE.Vector3(0, -Math.cos(pitch), Math.sin(pitch));
      probe.copy(camera);
      probe.fov = fovOf(paneRef.current);
      probe.updateProjectionMatrix();
      const fits = (dist: number) => {
        probe.position.copy(target).addScaledVector(dir, dist);
        probe.lookAt(target);
        probe.updateMatrixWorld();
        for (const x of [-0.6, length + 0.6])
          for (const y of [-0.3, width + 0.3])
            for (const z of [0, 1.2]) {
              corner.set(x, y, z).project(probe);
              if (Math.abs(corner.x) > 0.96 || Math.abs(corner.y) > 0.9 || corner.z > 1) return false;
            }
        return true;
      };
      let lo = 2,
        hi = 120;
      for (let i = 0; i < 22; i++) {
        const mid = (lo + hi) / 2;
        if (fits(mid)) hi = mid;
        else lo = mid;
      }
      return { p: target.clone().addScaledVector(dir, hi), t: target };
    };
    // Driver stations in field coordinates, AdvantageScope's order (blue 1-3, red 1-3): from the field
    // model's config (its frame has blue at +x, turned half a turn like the model), else along each wall.
    let stations: [number, number][] = [];
    const stationView = (index: number) => {
      const { length, width } = size;
      const red = index >= 3;
      const k = index % 3;
      const [sx, sy] = stations[index] ?? [red ? length : 0, width / 2 + (red ? 1 : -1) * (k - 1) * (width / 4)];
      // A driver's eyes (62 in) 1.5 m back from the station, looking at the field centre (AdvantageScope's view).
      const away = new THREE.Vector2(sx - length / 2, sy - width / 2).normalize().multiplyScalar(1.5);
      return { p: new THREE.Vector3(sx + away.x, sy + away.y, 1.57), t: new THREE.Vector3(length / 2, width / 2, 0.5) };
    };
    /** The station a driver-station camera shows now: the chosen one, or the log's (blue 2 when the log does not say). */
    const stationNow = () => {
      const chosen = stationOf(paneRef.current);
      if (chosen !== "auto") return chosen;
      const s = useStudio.getState();
      const at = s.log ? stationAt(s.log, viewTime(s)) : -1;
      return at >= 0 ? at : 1;
    };
    const setCamera = (m: CameraMode, animate: boolean) => {
      if (animate && paneRef.current.options?.view !== undefined)
        useStudio.getState().updatePane(paneRef.current.id, (p) => {
          const { view: _forget, ...options } = p.options ?? {};
          return { ...p, options };
        });
      following = undefined;
      moved = false;
      wantFollow = m === "follow";
      framed = m === "orbit";
      if (m === "orbit") {
        const v = fieldView();
        go(v.p, v.t, animate);
      } else if (m === "ds") {
        shownStation = stationNow();
        const v = stationView(shownStation);
        go(v.p, v.t, animate);
      } else schedule();
    };
    controls.addEventListener("start", () => {
      framed = false;
      moved = true;
      tween = undefined;
    });
    controls.addEventListener("change", request);

    // Fly: W/S forward and back (level with the floor), A/D sideways, Q/E down and up, Shift faster.
    // The camera and the point it turns around move together, so dragging still turns from where you are.
    // Keys still held when the view is rebuilt keep flying the new one.
    const held = flyKeys.current.held;
    let shiftHeld = false;
    // I/K look up and down, J/L turn left and right (AdvantageScope's keys).
    const FLY_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE", "KeyI", "KeyJ", "KeyK", "KeyL"]);
    let flyLast = 0;
    const flyStart = () => {
      framed = false;
      moved = true;
      tween = undefined;
      following = undefined;
      flyLast = performance.now();
      schedule();
    };
    // The keys fly this view while the pointer is over it or its pane has focus (clicking a pane focuses the pane),
    // never while typing in one of its fields.
    const ours = () => {
      const active = document.activeElement as HTMLElement | null;
      if (active?.closest("input, textarea, select, [contenteditable=true]")) return false;
      return flyKeys.current.hovering || !!(active && active !== document.body && (el.closest('[role="region"]') ?? el).contains(active));
    };
    const keyDown = (e: KeyboardEvent) => {
      shiftHeld = e.shiftKey;
      if (e.ctrlKey || e.metaKey || e.altKey || !FLY_KEYS.has(e.code) || !ours()) return;
      e.preventDefault();
      e.stopPropagation();
      if (!held.size) flyStart();
      held.add(e.code);
    };
    const keyUp = (e: KeyboardEvent) => {
      shiftHeld = e.shiftKey;
      if (held.has(e.code)) {
        // Move for the time since the last frame before letting go, or a short press on a slow machine is lost.
        if (fly(shiftHeld)) schedule();
        held.delete(e.code);
        e.preventDefault();
        if (!held.size) saveView();
      }
    };
    const keyClear = () => held.clear();
    const canvas = renderer.domElement;
    // On the window, in the capture phase, so the view claims its keys before the app's shortcuts see them.
    window.addEventListener("keydown", keyDown, true);
    window.addEventListener("keyup", keyUp, true);
    window.addEventListener("blur", keyClear);
    // On the holder, which outlives the canvas when the view is rebuilt.
    const enter = () => (flyKeys.current.hovering = true);
    const leave = () => (flyKeys.current.hovering = false);
    el.addEventListener("pointerenter", enter);
    el.addEventListener("pointerleave", leave);
    // The view had focus before it was rebuilt: keep flying it.
    if (flyKeys.current.focused) {
      flyKeys.current.focused = false;
      canvas.focus({ preventScroll: true });
    }
    const flyStep = new THREE.Vector3();
    const look = new THREE.Vector3();
    const forward = new THREE.Vector3();
    const side = new THREE.Vector3();
    /** Moves the camera for the keys held since the last frame; true while any are held. */
    const fly = (shift: boolean) => {
      if (!held.size) return false;
      const now = performance.now();
      // Time held since the last step, so slow frames move as far as fast ones (capped, so a stall can't jump).
      const dt = Math.min(0.5, (now - flyLast) / 1000);
      flyLast = now;
      const speed = (shift ? 9 : 3) * dt;
      camera.getWorldDirection(forward);
      forward.z = 0;
      if (forward.lengthSq() < 1e-6) forward.set(0, 1, 0).applyQuaternion(camera.quaternion).setZ(0);
      forward.normalize();
      side.crossVectors(forward, camera.up).normalize();
      flyStep.set(0, 0, 0);
      if (held.has("KeyW")) flyStep.add(forward);
      if (held.has("KeyS")) flyStep.sub(forward);
      if (held.has("KeyD")) flyStep.add(side);
      if (held.has("KeyA")) flyStep.sub(side);
      if (held.has("KeyE")) flyStep.z += 1;
      if (held.has("KeyQ")) flyStep.z -= 1;
      if (flyStep.lengthSq()) {
        flyStep.normalize().multiplyScalar(speed);
        camera.position.add(flyStep);
        controls.target.add(flyStep);
      }
      // Look around from where the camera is: the point it turns around moves, the camera stays.
      const turn = 2.5 * dt;
      const yaw = (held.has("KeyJ") ? turn : 0) - (held.has("KeyL") ? turn : 0);
      const pitch = (held.has("KeyI") ? turn : 0) - (held.has("KeyK") ? turn : 0);
      if (yaw || pitch) {
        look.subVectors(controls.target, camera.position);
        if (yaw) look.applyAxisAngle(camera.up, yaw);
        if (pitch) {
          const tilted = look.clone().applyAxisAngle(side.crossVectors(look, camera.up).normalize(), pitch);
          // Not straight up or down, where turning has no meaning.
          if (Math.abs(tilted.clone().normalize().z) < 0.97) look.copy(tilted);
        }
        controls.target.addVectors(camera.position, look);
      }
      return true;
    };
    // Where the person left the field camera is kept with the pane (AdvantageScope keeps it with the tab).
    let saveTimer = 0;
    const writeView = () => {
      saveTimer = 0;
      if (modeRef.current !== "orbit" || !moved) return;
      const view = [...camera.position.toArray(), ...controls.target.toArray()].map((v) => Math.round(v * 1000) / 1000).join(",");
      if (paneRef.current.options?.view === view) return;
      useStudio.getState().updatePane(paneRef.current.id, (p) => ({ ...p, options: { ...p.options, view } }));
      // A rebuild in this same commit reads it before the pane re-renders.
      paneRef.current = { ...paneRef.current, options: { ...paneRef.current.options, view } };
    };
    const saveView = () => {
      window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(() => !disposed && writeView(), 400);
    };
    controls.addEventListener("end", saveView);
    // Zooming in close to the point the camera turns around carries it forward, so scrolling keeps going.
    canvas.addEventListener(
      "wheel",
      (e) => {
        if (e.deltaY >= 0 || !controls.enabled) return;
        const dist = camera.position.distanceTo(controls.target);
        if (dist > 0.6) return;
        camera.getWorldDirection(look);
        controls.target.addScaledVector(look, 0.6 - dist + 0.25);
        framed = false;
        moved = true;
        schedule();
        saveView();
      },
      { passive: true },
    );

    // The field: the real model once loaded, the simple one meanwhile and when there is none.
    const fieldHolder = new THREE.Group();
    scene.add(fieldHolder);
    let simple: THREE.Group | undefined;
    let staged: THREE.Object3D[] = [];
    // Game pieces: a plain ball until the field model is here, then the model's own pieces (each
    // source picks one of its `gamePieces`, else the season's). Shapes' geometry is ours to free;
    // their materials are the model cache's (the ball's are ours).
    let ball: PieceShape | undefined;
    let pieceField: Asset | undefined;
    const pieceShapes = new Map<string, PieceShape | null>();
    const freeShape = (shape: PieceShape) => {
      for (const part of shape.parts) {
        part.geometry.dispose();
        if (!ownedByCache.has(part.material)) part.material.dispose();
      }
    };
    void pieceModel(undefined, season.gamePiece).then((p) => {
      if (disposed) return freeShape(p);
      ball = p;
      schedule();
    });
    /** The piece shape named `name` (undefined: the season's), loading it on first use; the ball meanwhile. */
    const pieceShape = (name: string | undefined): PieceShape | undefined => {
      if (!pieceField) return ball;
      const key = name ?? "";
      const got = pieceShapes.get(key);
      if (got !== undefined) return got ?? ball;
      pieceShapes.set(key, null);
      void pieceModel(pieceField, name ?? season.gamePiece).then((p) => {
        if (disposed) return freeShape(p);
        pieceShapes.set(key, p);
        schedule();
      });
      return ball;
    };
    const showSimple = () => {
      renderer.domElement.dataset.field = "simple";
      if (simple) {
        fieldHolder.remove(simple);
        disposeOwned(simple);
      }
      simple = simpleField(season, theme);
      fieldHolder.add(simple);
    };
    // AdvantageScope's built-in fields, standard FRC size, its "center-red" convention. The Axes field shows
    // the axes of the coordinate system in use, so it is built again when that changes.
    let builtin: BuiltinField | undefined;
    let axesSystem: CoordinateSystem | undefined;
    let builtinField: THREE.Group | undefined;
    const showBuiltin = (id: BuiltinField, system: CoordinateSystem) => {
      if (simple) {
        fieldHolder.remove(simple);
        disposeOwned(simple);
        simple = undefined;
      }
      if (builtinField) {
        fieldHolder.remove(builtinField);
        disposeOwned(builtinField);
      }
      const first = !builtin;
      builtin = id;
      axesSystem = system;
      size = { length: STANDARD_LENGTH, width: STANDARD_WIDTH };
      fieldSystem = "center-red";
      rig.position.set(size.length / 2, size.width / 2, 0);
      stations = DEFAULT_STATIONS.map(([x, y]) => [size.length / 2 - x, size.width / 2 - y]);
      builtinField = new THREE.Group();
      builtinField.position.set(size.length / 2, size.width / 2, 0);
      builtinField.rotation.z = Math.PI;
      builtinField.add(id === "axes" ? axesField(cinematic, system) : evergreenField(cinematic));
      fieldHolder.add(builtinField);
      if (first && !moved) setCamera(modeRef.current, false);
      schedule();
    };
    // Cinematic: everything solid casts shadows and everything takes them (lines and see-through parts cast none).
    const shade = (o: THREE.Object3D) => {
      if (!(o instanceof THREE.Mesh) || o.userData.shaded) return;
      o.userData.shaded = true;
      if (o instanceof LineSegments2) return;
      const clear = [o.material].flat().some((m: THREE.Material) => m.transparent);
      o.castShadow = !clear && o.name !== "carpet";
      o.receiveShadow = true;
    };

    // Robots: the chosen CAD model, cloned per pose, or the box.
    let robotAssets: Asset[] = [];
    interface Template {
      root: THREE.Group;
      name: string;
      config: AssetConfig;
      /** Where each component sits with no pose (the robot's own transform) and with one (its zeroed transform). */
      base: { p: THREE.Vector3; q: THREE.Quaternion };
      zeroed: { p: THREE.Vector3; q: THREE.Quaternion }[];
      /** Half length and width to the swerve modules (AdvantageScope: the model's extent less 0.15 m). */
      modules: [number, number];
    }
    // One template per robot model in use (the pane's and each source's own), loaded on first use.
    // null: loading (or failed): the box is drawn meanwhile.
    const templates = new Map<string, Template | null>();
    const pickRobot = (choice: string | undefined) =>
      choice === BOX ? undefined : (robotAssets.find((a) => a.name === choice) ?? (choice ? undefined : projectRobot(robotAssets, repo)));
    const templateOf = (asset: Asset | undefined): Template | undefined => {
      if (!asset) return undefined;
      const got = templates.get(asset.name);
      if (got !== undefined) return got ?? undefined;
      templates.set(asset.name, null);
      robotModel(asset)
        .then((r) => {
          if (disposed) return;
          const config = parseConfig(asset);
          const box = new THREE.Box3().setFromObject(r.root.children[0]);
          const half = (lo: number, hi: number) => (Number.isFinite(lo) && Number.isFinite(hi) ? Math.max(0.1, Math.min(hi, -lo) - 0.15) : 0.3);
          templates.set(asset.name, {
            root: r.root,
            name: config.name ?? asset.name.replace(/^Robot_/, ""),
            config,
            base: { p: new THREE.Vector3(...(config.position ?? [0, 0, 0])), q: rotations(config.rotations) },
            zeroed: (config.components ?? []).map((c) => ({ p: new THREE.Vector3(...(c.zeroedPosition ?? [0, 0, 0])), q: rotations(c.zeroedRotations) })),
            modules: [half(box.min.x, box.max.x), half(box.min.y, box.max.y)],
          });
          schedule();
        })
        .catch(() => undefined);
      return undefined;
    };
    // What the pane says under the picture: the robot model whose cameras the robot camera uses.
    let reported = "\0";
    const report = (t: Template | undefined) => {
      const cameras = (t?.config.cameras ?? []).map((c, k) => c.name ?? `Camera ${k + 1}`);
      const said = `${t?.name ?? ""}|${cameras.join("|")}`;
      if (said === reported) return;
      reported = said;
      setInfo((i) => ({ ...i, robot: t?.name, cameras }));
    };

    interface Robot {
      obj: THREE.Object3D;
      components: THREE.Object3D[];
      bumper?: THREE.MeshStandardMaterial;
    }
    const robots = new Map<string, Robot[]>();
    const lines = new Map<string, { line: Line2; sig: string }>();
    const instances = new Map<string, Instances>();
    const segments = new Map<string, Segments>();
    const tags = new Map<string, THREE.Mesh[]>();
    const heat = new Map<string, { mesh: THREE.Mesh; key: string }>();
    const mechanismCache = new WeakMap<LogData, Map<string, ReturnType<typeof mechanismOf>>>();
    const markerGeometry = new THREE.SphereGeometry(0.06, 14, 10);
    const boxGeometry = new THREE.BoxGeometry(1, 1, 1).translate(0.5, 0, 0);
    // AdvantageScope's cone: 0.25 m long pointing along x, the pose at its centre, front or back.
    const cones = {
      center: new THREE.ConeGeometry(0.06, 0.25, 16).rotateZ(-Math.PI / 2),
      front: new THREE.ConeGeometry(0.06, 0.25, 16).rotateZ(-Math.PI / 2).translate(-0.125, 0, 0),
      back: new THREE.ConeGeometry(0.06, 0.25, 16).rotateZ(-Math.PI / 2).translate(0.125, 0, 0),
    };
    // A camera the size of a real one, its lens at the pose looking along x: a body in the source's color
    // (the geometry's part 0), and a dark lens hood.
    const cameraBody = new THREE.BoxGeometry(0.03, 0.08, 0.048).translate(-0.031, 0, 0);
    const cameraLens = new THREE.CylinderGeometry(0.02, 0.014, 0.016, 16).rotateZ(-Math.PI / 2).translate(-0.008, 0, 0);
    const lensMaterial = new THREE.MeshStandardMaterial({ color: 0x222222, roughness: 0.5 });
    // AdvantageScope's axes: x red, y green, z blue, 1 m long.
    const axisParts = [
      { geometry: new THREE.SphereGeometry(0.02, 8, 4), material: new THREE.MeshStandardMaterial({ color: 0xffffff }) },
      { geometry: new THREE.CylinderGeometry(0.02, 0.02, 1, 8).rotateZ(Math.PI / 2).translate(0.5, 0, 0), material: new THREE.MeshStandardMaterial({ color: 0xff0000 }) },
      { geometry: new THREE.CylinderGeometry(0.02, 0.02, 1, 8).translate(0, 0.5, 0), material: new THREE.MeshStandardMaterial({ color: 0x00ff00 }) },
      { geometry: new THREE.CylinderGeometry(0.02, 0.02, 1, 8).rotateX(Math.PI / 2).translate(0, 0, 0.5), material: new THREE.MeshStandardMaterial({ color: 0x2020ff }) },
    ];
    const materials = new Map<string, THREE.Material>();
    const solidMaterial = (color: string) => {
      let m = materials.get(`solid|${color}`);
      if (!m) materials.set(`solid|${color}`, (m = new THREE.MeshStandardMaterial({ color, roughness: 0.6, emissive: color, emissiveIntensity: 0.25 })));
      return m;
    };
    const mechanismMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6 });
    const ghostMaterials = new Map<string, THREE.MeshStandardMaterial>();
    const ghostMaterial = (key: string, color: string) => {
      let m = ghostMaterials.get(key);
      if (!m) ghostMaterials.set(key, (m = new THREE.MeshStandardMaterial({ color, transparent: true, opacity: 0.35, depthWrite: false, roughness: 0.8 })));
      m.color.set(color);
      return m;
    };
    const lineMaterials = new Set<LineMaterial>();
    const lineMaterial = (color: string, width: number) => {
      const m = new LineMaterial({ color, linewidth: width, worldUnits: false });
      m.resolution.set(el.clientWidth, el.clientHeight);
      lineMaterials.add(m);
      return m;
    };
    function clearRobots() {
      for (const list of robots.values())
        for (const r of list) {
          scene.remove(r.obj);
          disposeOwned(r.obj);
        }
      robots.clear();
    }
    const makeRobot = (template: Template | undefined): Robot => {
      if (template) {
        const obj = template.root.clone(true);
        // robotModel(): child 0 holds the base, the rest are the articulated components.
        return { obj, components: obj.children.slice(1) };
      }
      const b = boxRobot(robotSizeFor(paneRef.current.options).size);
      return { obj: b.obj, components: [], bumper: b.bumper };
    };
    const segmentsFor = (key: string, color: string, width: number) => {
      let s = segments.get(key);
      if (!s) segments.set(key, (s = new Segments(scene, lineMaterial(color, width))));
      const m = s.line.material as LineMaterial;
      m.color.set(color);
      m.linewidth = width;
      return s;
    };
    const instancesFor = (key: string, parts: { geometry: THREE.BufferGeometry; material: THREE.Material }[], base?: THREE.Matrix4) => {
      let inst = instances.get(key);
      if (!inst) instances.set(key, (inst = new Instances(scene, parts, base)));
      return inst;
    };
    const dropHeat = (h: { mesh: THREE.Mesh }) => {
      scene.remove(h.mesh);
      h.mesh.geometry.dispose();
      const m = h.mesh.material as THREE.MeshBasicMaterial;
      m.map?.dispose();
      m.dispose();
    };
    const logIds = new WeakMap<LogData, number>();
    let nextLogId = 0;
    // The box robots are rebuilt when the pane's robot size changes.
    let boxSize = "";

    const viewport = new THREE.Vector4();
    const draw = (must: boolean, piecesLogged: boolean) => {
      renderer.getViewport(viewport);
      const view = [...camera.position.toArray(), ...camera.quaternion.toArray(), camera.fov, camera.aspect, ...viewport.toArray(), piecesLogged ? 1 : 0];
      // The field itself and the lights only change with a `schedule`.
      const changed = lastDrawn.changed(scene.children.filter((o) => o !== fieldHolder && o !== rig), view);
      if (!must && !changed) return;
      renderer.render(scene, camera);
      renderer.domElement.dataset.frames = String(++frames);
    };

    const render = () => {
      frame = 0;
      lastFrame = performance.now();
      const must = stale;
      stale = false;
      const s = useStudio.getState();
      const p = paneRef.current;
      const robotBox = robotSizeFor(p.options).size.join("x");
      if (robotBox !== boxSize) {
        // Each source picks its own model: only the box robots (the ones with bumpers) take the new size.
        for (const [key, list] of robots)
          if (list.some((r) => r.bumper)) {
            for (const r of list) {
              scene.remove(r.obj);
              disposeOwned(r.obj);
            }
            robots.delete(key);
          }
        boxSize = robotBox;
      }
      const log = s.log;
      const time = viewTime(s);
      const seen = new Set<string>();
      const red = log ? redAt(log, time) : false;
      const typeFn = (sig: PaneSignal) => type3d(p, sig, log ?? undefined, season.gamePiece);
      const typed = p.signals.filter((sig) => !sig.hidden).map((sig) => ({ sig, type: typeFn(sig), opts: objectOptions(p, sig) }));
      const parentOf = parents(p, typeFn);
      const kidsOf = (sig: PaneSignal, type: FieldType) => typed.filter((c) => c.type === type && parentOf.get(c.sig) === sig);
      // Field-relative poses are read in the coordinate system (AdvantageScope's preference, the pane's own
      // origin, or the field's convention) and drawn in the blue-wall frame; robot-relative ones (components) as logged.
      const system = systemFor(p, usePrefs.getState().coordinateSystem, fieldSystem);
      const frameAt = (t: number) => frameOf(system, !!log && redAt(log, t), size.length, size.width);
      const here = frameAt(time);
      if (builtin === "axes" && system !== axesSystem) showBuiltin("axes", system);
      const loggedPoses = (sig: PaneSignal) => (log ? poses3(log.valueAt(sig.id, time)) : []);
      const posesOf = (sig: PaneSignal) => loggedPoses(sig).map((q) => toBlue3(q, here));
      const colorOf = (sig: PaneSignal) => sig.color ?? theme.accent;
      let lead: Pose3 | undefined;
      let leadTemplate: Template | undefined;
      const cameras: { key: string; sig: PaneSignal; opts: FieldObjectOptions; color: string; poses: Pose3[] }[] = [];
      let piecesLogged = false;
      if (log)
        for (const { sig, type, opts } of typed) {
          const key = `${sig.id}:${sig.role ?? ""}:${type}`;
          const color = colorOf(sig);
          if (type === "robot" || type === "ghost") {
            const asset = pickRobot(modelOf(sig) ?? p.options?.robot?.toString());
            const template = templateOf(asset);
            // A new model (or the CAD arriving) builds the source's robots again.
            const robotKey = `${key}|${template ? asset!.name : BOX}`;
            seen.add(robotKey);
            let poses = loggedPoses(sig);
            // Rotation overrides: the heading (or whole rotation) of every pose, in the log's frame.
            for (const c of kidsOf(sig, "rotation")) {
              const q = overrideRotation(log.valueAt(c.sig.id, time), !!c.opts.degrees);
              if (q) poses = poses.map((x) => ({ ...x, q }));
            }
            poses = poses.map((x) => toBlue3(x, here));
            let fade = 1;
            if (type === "ghost" && opts.fade) {
              const times = log.times(sig.id.split("#")[0]);
              const i = log.indexAt(sig.id.split("#")[0], time);
              fade = i < 0 ? 0 : Math.max(0, Math.min(1, (1.5 - (time - times[i])) / 1.5));
            }
            if (type === "ghost") seen.add(key);
            const ghost = type === "ghost" ? ghostMaterial(key, color) : undefined;
            if (ghost) ghost.opacity = 0.35 * fade;
            let list = robots.get(robotKey);
            if (!list) robots.set(robotKey, (list = []));
            while (list.length < poses.length) {
              const r = makeRobot(template);
              if (ghost) paint(r.obj, ghost);
              scene.add(r.obj);
              list.push(r);
            }
            const parts = kidsOf(sig, "component").flatMap((c) => loggedPoses(c.sig));
            list.forEach((r, i) => {
              r.obj.visible = i < poses.length;
              if (i >= poses.length) return;
              applyPose(r.obj, poses[i]);
              r.bumper?.color.set(red ? theme.redAlliance : theme.blue);
              // Articulated parts (AdvantageScope's components): at the logged robot-relative pose with
              // the zeroed transform, or with no pose where the robot model has them.
              r.components.forEach((c, k) => {
                const mesh = c.children[0];
                const pose = parts[k];
                const at = pose ? template?.zeroed[k] : template?.base;
                if (mesh && at) {
                  mesh.position.copy(at.p);
                  mesh.quaternion.copy(at.q);
                }
                if (pose) applyPose(c, pose);
                else {
                  c.position.set(0, 0, 0);
                  c.quaternion.identity();
                }
              });
            });
            const matrices = poses.map((x) => poseMatrix(x));
            // 2D mechanisms: a box per ligament on the robot's XZ (side) or YZ (front) plane, the robot's
            // origin at the middle of the mechanism's bottom edge.
            for (const c of kidsOf(sig, "mechanism")) {
              let cache = mechanismCache.get(log);
              if (!cache) mechanismCache.set(log, (cache = new Map()));
              const m = mechanismLines(log, c.sig.id, time, cache);
              const k = `${key}|mech|${c.sig.id}`;
              seen.add(k);
              const inst = instancesFor(k, [{ geometry: boxGeometry, material: ghost ?? mechanismMaterial }]);
              const mats: THREE.Matrix4[] = [];
              const cols: THREE.Color[] = [];
              for (const rm of matrices)
                for (const l of m?.lines ?? []) {
                  const len = Math.hypot(l.end[0] - l.start[0], l.end[1] - l.start[1]);
                  const w = l.weight * 0.01;
                  if (len < 1e-3 || w < 1e-3) continue;
                  const angle = Math.atan2(l.end[1] - l.start[1], l.end[0] - l.start[0]);
                  const local = new THREE.Matrix4().compose(
                    new THREE.Vector3(l.start[0] - m!.width / 2, 0, l.start[1]),
                    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -angle),
                    new THREE.Vector3(len, w, w),
                  );
                  const plane = c.opts.plane === "yz" ? new THREE.Matrix4().makeRotationZ(Math.PI / 2) : new THREE.Matrix4();
                  mats.push(rm.clone().multiply(plane).multiply(local));
                  cols.push(new THREE.Color(ghost ? "#ffffff" : l.color));
                }
              inst.setMatrices(mats, cols);
            }
            // Vision targets: a line from the robot (0.5 m up) to each; 2D targets float at 0.5 m too.
            if (poses[0])
              for (const c of kidsOf(sig, "vision")) {
                const k = `${key}|vision|${c.sig.id}`;
                seen.add(k);
                const flat = is2d(log.signal(c.sig.id)?.type);
                const pts: number[] = [];
                for (const t of posesOf(c.sig)) pts.push(poses[0].x, poses[0].y, poses[0].z + 0.5, t.x, t.y, flat ? 0.5 : t.z);
                segmentsFor(k, colorOf(c.sig), c.opts.bold ? 3.5 : 1.5).set(pts);
              }
            // Swerve states: an arrow per module from its corner (5 m/s is 36 in), in the chosen order.
            for (const c of kidsOf(sig, "swerve")) {
              const k = `${key}|swerve|${c.sig.id}`;
              seen.add(k);
              const states = moduleStates(log.valueAt(c.sig.id, time), c.sig.id);
              const order = (c.opts.order ?? SWERVE_ORDERS[0].id).split(",").map((x) => CORNERS[x.trim()] ?? [0, 0]);
              const [hx, hy] = template?.modules ?? robotSizeFor(p.options).size.map((m) => m / 2 - 0.15);
              const pts: number[] = [];
              const v = new THREE.Vector3();
              const push = (rm: THREE.Matrix4, x: number, y: number) => {
                v.set(x, y, 0.2).applyMatrix4(rm);
                pts.push(v.x, v.y, v.z);
              };
              for (const rm of matrices)
                states.slice(0, order.length).forEach((st, i) => {
                  let speed = st.speed / 5,
                    angle = st.angle;
                  if (speed < 0) {
                    speed = -speed;
                    angle += Math.PI;
                  }
                  const [cx, cy] = [order[i][0] * hx, order[i][1] * hy];
                  const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
                  if (st.angleOnly) {
                    // A module position: the wheel's direction, no speed arrow.
                    push(rm, cx - dx * 0.1, cy - dy * 0.1);
                    push(rm, cx + dx * 0.1, cy + dy * 0.1);
                    return;
                  }
                  if (speed < 0.05) return;
                  const len = 36 * IN * speed;
                  const [fx, fy] = [cx + dx * len, cy + dy * len];
                  const back = (s: number) => [fx - dx * 0.1 - dy * 0.1 * s, fy - dy * 0.1 + dx * 0.1 * s] as const;
                  push(rm, cx, cy);
                  push(rm, fx, fy);
                  push(rm, ...back(1));
                  push(rm, fx, fy);
                  push(rm, ...back(-1));
                  push(rm, fx, fy);
                });
              segmentsFor(k, colorOf(c.sig), 3).set(pts);
            }
            if (type === "robot" && poses[0] && !lead) {
              lead = poses[0];
              leadTemplate = template;
            }
            continue;
          }
          if (type === "trajectory") {
            seen.add(key);
            const poses = posesOf(sig);
            const width = opts.bold ? 6 : 3;
            const sigKey = `${poses.map((q) => `${q.x},${q.y},${q.z}`).join(";")}|${color}|${width}`;
            let entry = lines.get(key);
            if (!entry || entry.sig !== sigKey) {
              if (entry) {
                scene.remove(entry.line);
                entry.line.geometry.dispose();
                (entry.line.material as LineMaterial).dispose();
                lineMaterials.delete(entry.line.material as LineMaterial);
              }
              const geometry = new LineGeometry();
              const flat = poses.length >= 2 ? poses.flatMap((q) => [q.x, q.y, q.z + 0.04]) : [0, 0, -10, 0, 0, -10];
              geometry.setPositions(flat);
              const line = new Line2(geometry, lineMaterial(color, width));
              line.frustumCulled = false;
              scene.add(line);
              lines.set(key, (entry = { line, sig: sigKey }));
            }
            continue;
          }
          if (type === "heatmap") {
            seen.add(key);
            const range = opts.range ?? "enabled";
            if (!logIds.has(log)) logIds.set(log, nextLogId++);
            const heatKey = `${logIds.get(log)}|${range}|${range === "visible" ? s.range.join(",") : ""}|${size.length}|${size.width}|${system}`;
            const old = heat.get(key);
            if (old?.key === heatKey) continue;
            if (old) dropHeat(old);
            const pts: number[] = [];
            const periods = keysOf(log).periods;
            for (const t of timesBetween(log, sig.id.split("#")[0], -Infinity, Infinity, 20000)) {
              if (!inRange(range, periods, t, s.range)) continue;
              const at = system === "wall-alliance" ? frameAt(t) : here;
              for (const q of poses3(log.valueAt(sig.id, t))) {
                const b = toBlue({ ...q, rot: 0 }, at);
                if (Number.isFinite(b.x) && Number.isFinite(b.y)) pts.push(b.x, b.y);
              }
            }
            const texture = new THREE.CanvasTexture(heatmapCanvas(pts, size.length, size.width));
            // Canvas row 0 is the field's y = 0 edge.
            texture.flipY = false;
            texture.magFilter = THREE.LinearFilter;
            const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size.length, size.width), new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }));
            mesh.position.set(size.length / 2, size.width / 2, 0.03);
            mesh.renderOrder = 1;
            scene.add(mesh);
            heat.set(key, { mesh, key: heatKey });
            continue;
          }
          if (type === "arrow") {
            const k = `${key}|${opts.position ?? "center"}|${color}`;
            seen.add(k);
            instancesFor(k, [{ geometry: cones[opts.position ?? "center"], material: solidMaterial(color) }]).set(posesOf(sig), true);
            continue;
          }
          if (type === "axes") {
            seen.add(key);
            instancesFor(key, axisParts).set(posesOf(sig), true);
            continue;
          }
          if (type === "gamePiece") {
            piecesLogged = true;
            const shape = pieceShape(pieceOf(sig));
            if (!shape) continue;
            const k = `${key}|${shape === ball ? "" : (pieceOf(sig) ?? "")}|${shape === ball ? "ball" : "model"}`;
            seen.add(k);
            instancesFor(k, shape.parts, shape.base).set(posesOf(sig), true);
            continue;
          }
          if (type === "aprilTag") {
            seen.add(key);
            const poses = posesOf(sig);
            // AprilTag IDs number the tags in order; the rest have no ID (AdvantageScope's smiley).
            const ids = kidsOf(sig, "aprilTagIds").flatMap((c) => {
              const v = log.valueAt(c.sig.id, time);
              return Array.isArray(v) ? v.filter((n): n is number => typeof n === "number") : [];
            });
            const want = poses.map((_, i) => `${opts.variant ?? ""}|${ids[i] ?? ""}`).join(";");
            let list = tags.get(key);
            if (!list || list.map((m) => m.userData.tag).join(";") !== want) {
              for (const m of list ?? []) scene.remove(m);
              list = poses.map((_, i) => {
                const m = tagMesh(opts.variant, ids[i]);
                m.userData.tag = `${opts.variant ?? ""}|${ids[i] ?? ""}`;
                scene.add(m);
                return m;
              });
              tags.set(key, list);
            }
            list.forEach((m, i) => applyPose(m, poses[i]));
            continue;
          }
          if (type === "camera") {
            // Drawn below, once the robot model (whose lens they may share) is known.
            cameras.push({ key, sig, opts, color, poses: posesOf(sig) });
            continue;
          }
          if (type === "points" || type === "vision") {
            // Vision targets attached to a robot are its sight lines; on their own, dots.
            if (type === "vision" && parentOf.get(sig)) continue;
            seen.add(key);
            instancesFor(key, [{ geometry: markerGeometry, material: solidMaterial(color) }]).set(posesOf(sig), false);
          }
        }
      const w = el.clientWidth,
        h = el.clientHeight;
      const m = modeRef.current;
      // The robot camera looks out of the lead robot's model (else the pane's), or a Camera source.
      const cameraTemplate = leadTemplate ?? templateOf(pickRobot(p.options?.robot?.toString()));
      const modelCameras = cameraTemplate?.config.cameras ?? [];
      const fixedAt = fixedOf(p, modelCameras.length, cameras.length);
      const modelCamera = modelCameras[Math.min(fixedAt, modelCameras.length - 1)];
      /** A camera's vertical field of view and its picture's width over height. */
      const lensOf = (opts?: FieldObjectOptions) => {
        const own = Number(p.options?.cameraAspect); // a Cameras tile: Orion's camera_info
        const res = modelCamera?.resolution ?? [4, 3];
        const model = { aspect: res[0] / res[1], fov: modelCamera?.fov ? (modelCamera.fov * res[1]) / res[0] : fovOf(paneRef.current) };
        if (!opts) return model;
        const aspect = opts.aspect === "fill" ? w / Math.max(1, h) : (opts.aspect ?? (own > 0 ? own : model.aspect));
        if (opts.fov) return { aspect, fov: (2 * Math.atan(Math.tan((opts.fov * Math.PI) / 360) / aspect) * 180) / Math.PI };
        return { aspect, fov: own > 0 ? fovOf(paneRef.current) : model.fov };
      };
      const through = m === "fixed" ? cameras[fixedAt - modelCameras.length] : undefined;
      for (const c of cameras) {
        // Looking through a camera, neither it nor its own frame is in the picture; its targets are dots, not lines into the lens.
        const poses = c === through ? c.poses.slice(1) : c.poses;
        seen.add(`${c.key}|${c.color}`).add(`${c.key}|view`);
        const bodies = instancesFor(`${c.key}|${c.color}`, [
          { geometry: cameraBody, material: solidMaterial(c.color) },
          { geometry: cameraLens, material: lensMaterial },
        ]);
        bodies.set(poses, true);
        for (const mesh of bodies.meshes) mesh.name = `camera:${c.sig.id}`;
        const lens = lensOf(c.opts);
        const pts: number[] = [];
        for (const pose of poses) pts.push(...viewPyramid(poseMatrix(pose), lens.fov, lens.aspect, 0.8));
        segmentsFor(`${c.key}|view`, c.color, 1.5).set(pts);
        const from = c.poses[0];
        for (const t of kidsOf(c.sig, "vision")) {
          const flat = is2d(log!.signal(t.sig.id)?.type);
          const targets = from ? posesOf(t.sig).map((q) => (flat ? { ...q, z: 0.5 } : q)) : [];
          const k = `${c.key}|vision|${t.sig.id}`;
          if (c === through) {
            seen.add(`${k}|dots`);
            instancesFor(`${k}|dots`, [{ geometry: markerGeometry, material: solidMaterial(colorOf(t.sig)) }]).set(targets, false);
          } else {
            seen.add(k);
            segmentsFor(k, colorOf(t.sig), t.opts.bold ? 3.5 : 1.5).set(targets.flatMap((q) => [from.x, from.y, from.z, q.x, q.y, q.z]));
          }
        }
      }
      // What is drawn, for tests and the app driver: each Camera source, how many of it show, and which is looked through.
      const camerasText = cameras.map((c) => `${c.sig.id}:${c === through ? "through" : c.poses.length}`).join(",");
      if (renderer.domElement.dataset.cameraSources !== camerasText) renderer.domElement.dataset.cameraSources = camerasText;
      // The field's own staged pieces are hidden while the log draws every piece where it really is.
      for (const o of staged) o.visible = !piecesLogged;
      for (const [key, list] of robots)
        if (!seen.has(key)) {
          for (const r of list) {
            scene.remove(r.obj);
            disposeOwned(r.obj);
          }
          robots.delete(key);
        }
      for (const [key, entry] of lines)
        if (!seen.has(key)) {
          scene.remove(entry.line);
          entry.line.geometry.dispose();
          (entry.line.material as LineMaterial).dispose();
          lineMaterials.delete(entry.line.material as LineMaterial);
          lines.delete(key);
        }
      for (const [key, inst] of instances)
        if (!seen.has(key)) {
          inst.drop();
          instances.delete(key);
        }
      for (const [key, seg] of segments)
        if (!seen.has(key)) {
          seg.drop();
          (seg.line.material as LineMaterial).dispose();
          lineMaterials.delete(seg.line.material as LineMaterial);
          segments.delete(key);
        }
      for (const [key, list] of tags)
        if (!seen.has(key)) {
          for (const m of list) scene.remove(m);
          tags.delete(key);
        }
      for (const [key, h] of heat)
        if (!seen.has(key)) {
          dropHeat(h);
          heat.delete(key);
        }
      for (const [key, m] of ghostMaterials)
        if (!seen.has(key)) {
          m.dispose();
          ghostMaterials.delete(key);
        }

      // Where each Orion camera looks: its true pose (the simulator's camera_pose), else the robot's pose
      // through its mount (robot_to_camera). Green while it sees a tag. Not drawn in a Cameras tile, which
      // looks out of one of them.
      const orion = log && !p.options?.embedded ? orionCameras(log) : [];
      const drawn = new Set<string>();
      for (const cam of orion) {
        const logged = cam.cameraPose ? poses3(log!.valueAt(cam.cameraPose, time))[0] : undefined;
        const mount = logged ? undefined : cameraMount(log!, cam, time);
        const at = logged ? poseMatrix(toBlue3(logged, here)) : lead && mount ? poseMatrix(lead).multiply(poseMatrix(mount)) : undefined;
        if (!at) continue;
        const info = cam.cameraInfo ? cameraInfo(log!.valueAt(cam.cameraInfo, time)) : undefined;
        const vfov = info ? verticalFov(info) : 50;
        const aspect = info ? info.width / info.height : 4 / 3;
        const lens = `${vfov.toFixed(2)}|${aspect.toFixed(3)}`;
        let f = frustums.get(cam.name);
        if (!f || f.lens !== lens) {
          if (f) (scene.remove(f.obj), f.obj.geometry.dispose());
          const geometry = new THREE.BufferGeometry();
          geometry.setAttribute("position", new THREE.Float32BufferAttribute(viewPyramid(new THREE.Matrix4(), vfov, aspect, 1.2), 3));
          const obj = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: 0xf59e0b }));
          obj.matrixAutoUpdate = false;
          obj.name = `Orion camera ${cam.name}`;
          obj.userData.orionCamera = cam.name;
          scene.add(obj);
          f = { obj, lens };
          frustums.set(cam.name, f);
        }
        f.obj.matrix.copy(at);
        f.obj.matrixWorldNeedsUpdate = true;
        const sees = cameraNow(log!, cam, time).tagIds.length > 0;
        (f.obj.material as THREE.LineBasicMaterial).color.set(sees ? 0x22c55e : 0xf59e0b);
        f.obj.userData.seesTag = sees;
        drawn.add(cam.name);
      }
      // What is drawn, for tests and the app driver: each camera and whether it sees a tag.
      const orionText = [...drawn].map((n) => `${n}:${frustums.get(n)!.obj.userData.seesTag ? "sees" : "none"}`).join(",");
      if (renderer.domElement.dataset.orionCameras !== orionText) renderer.domElement.dataset.orionCameras = orionText;
      for (const [name, f] of frustums)
        if (!drawn.has(name)) {
          scene.remove(f.obj);
          f.obj.geometry.dispose();
          (f.obj.material as THREE.Material).dispose();
          frustums.delete(name);
        }
      if (cinematic) scene.traverse(shade);
      report(cameraTemplate);
      // Robot camera: the model's camera on the lead robot, or a Camera source's pose, at the camera's own
      // aspect and field of view, letterboxed in the pane.
      const fixedPose =
        m !== "fixed"
          ? undefined
          : through
            ? through.poses[0] && poseMatrix(through.poses[0])
            : lead && modelCamera
              ? poseMatrix(lead).multiply(new THREE.Matrix4().compose(new THREE.Vector3(...(modelCamera.position ?? [0, 0, 0])), rotations(modelCamera.rotations), ONE))
              : undefined;
      if (fixedPose) {
        const { aspect, fov } = lensOf(through?.opts);
        camera.fov = fov;
        camera.aspect = aspect;
        camera.updateProjectionMatrix();
        fixedPose.decompose(camera.position, camera.quaternion, spot);
        camera.quaternion.multiply(CAMERA_TURN);
        const [vw, vh] = aspect > w / h ? [w, w / aspect] : [h * aspect, h];
        renderer.setScissorTest(true);
        renderer.setViewport((w - vw) / 2, (h - vh) / 2, vw, vh);
        renderer.setScissor((w - vw) / 2, (h - vh) / 2, vw, vh);
        controls.enabled = false;
        draw(must, piecesLogged);
        return;
      }
      const orbitFov = fovOf(paneRef.current);
      if (!controls.enabled || camera.fov !== orbitFov) {
        // Back from a robot camera, or a new field of view: the full pane and the orbit camera's lens.
        controls.enabled = true;
        renderer.setScissorTest(false);
        renderer.setViewport(0, 0, w, h);
        camera.fov = orbitFov;
        camera.aspect = w / Math.max(1, h);
        camera.updateProjectionMatrix();
        controls.update();
      }
      // Driver station "auto": the log's station, moving the camera when it changes.
      if (m === "ds" && !moved && stationNow() !== shownStation) setCamera("ds", true);
      // Orbit robot: the camera moves and turns with the robot, keeping the angle the person chose.
      if (wantFollow && lead) {
        const at = new THREE.Vector3(lead.x, lead.y, lead.z + 0.35);
        const yaw = new THREE.Euler().setFromQuaternion(quat(lead), "ZYX").z;
        if (!following) {
          // Behind and above the robot, looking past it toward the middle of the field (never from inside a wall).
          const toCenter = new THREE.Vector2(size.length / 2 - lead.x, (size.width / 2 - lead.y) * 0.4);
          if (toCenter.lengthSq() < 0.01) toCenter.set(-1, 0);
          toCenter.normalize().multiplyScalar(3.4);
          go(new THREE.Vector3(lead.x + toCenter.x, lead.y + toCenter.y, 2.6), at, true);
        } else if (!tween) {
          const spin = yaw - following.yaw;
          camera.position.sub(following.at).applyAxisAngle(Z, spin).add(at);
          controls.target.sub(following.at).applyAxisAngle(Z, spin).add(at);
        } else {
          // Seek or playback during the transition must move the camera and its target together.
          tween.p1.sub(following.at).applyAxisAngle(Z, yaw - following.yaw).add(at);
          tween.t1.copy(at);
        }
        following = { at, yaw };
      }
      if (tween) {
        const k = Math.min(1, (performance.now() - tween.start) / 420);
        const e = 1 - (1 - k) ** 3;
        camera.position.lerpVectors(tween.p0, tween.p1, e);
        controls.target.lerpVectors(tween.t0, tween.t1, e);
        if (k < 1) schedule();
        else tween = undefined;
      }
      if (fly(shiftHeld)) request();
      if (controls.update()) request();
      // Where the camera is and the point it looks at (field metres), for tests and agents reading the page.
      renderer.domElement.dataset.camera = camera.position
        .toArray()
        .map((v) => v.toFixed(2))
        .join(",");
      renderer.domElement.dataset.target = controls.target
        .toArray()
        .map((v) => v.toFixed(2))
        .join(",");
      draw(must, piecesLogged);
    };

    const resize = () => {
      const w = el.clientWidth,
        h = el.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      renderer.setViewport(0, 0, w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      for (const m of lineMaterials) m.resolution.set(w, h);
      if (framed && !tween) {
        const v = fieldView();
        go(v.p, v.t, false);
      }
      schedule();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    // The browser took the picture with the GL context (a GPU reset, too many views): draw it again.
    canvas.addEventListener("webglcontextrestored", schedule);
    const unsubscribe = useStudio.subscribe((s, prev) => {
      if (viewTime(s) !== viewTime(prev) || s.log !== prev.log || s.workspace !== prev.workspace || s.range !== prev.range) request();
    });
    const unsubscribePrefs = usePrefs.subscribe((s, prev) => s.coordinateSystem !== prev.coordinateSystem && schedule());
    if (isBuiltinField(fieldChoice)) showBuiltin(fieldChoice, systemFor(pane, usePrefs.getState().coordinateSystem, "center-red"));
    else showSimple();
    resize();
    setCamera(modeRef.current, false);
    // Back where the person left it, if they moved the field camera before.
    const saved = String(paneRef.current.options?.view ?? "")
      .split(",")
      .map(Number);
    if (modeRef.current === "orbit" && saved.length === 6 && saved.every(Number.isFinite)) {
      camera.position.set(saved[0], saved[1], saved[2]);
      controls.target.set(saved[3], saved[4], saved[5]);
      framed = false;
      moved = true;
      controls.update();
    }
    // Keys still held from before a rebuild go on flying.
    if (held.size) flyStart();

    (async () => {
      let list: Asset[] = [];
      try {
        list = await assets(repo);
      } catch {
        list = [];
      }
      if (disposed) return;
      robotAssets = list.filter((a) => a.kind === "robot").sort((a, b) => Number(!!b.user) - Number(!!a.user));
      const fields = list.filter((a) => a.kind === "field");
      setInfo((i) => ({ ...i, robots: robotAssets, fields }));
      schedule();
      let failed: string | undefined;
      if (builtin) {
        setInfo((i) => ({ ...i, loading: false, field: BUILTIN_FIELDS.find((f) => f.id === builtin)?.name }));
        return;
      }
      // The picked field, else the season's.
      const field = fieldChoice ? fields.find((a) => a.name === fieldChoice) : seasonField(list, season);
      if (field) {
        // The app's own field comes over the network on the web: say how far along it is.
        const stopFetching = onModelLoad((d) => {
          if (!disposed && d.path.startsWith(`${field.dir}/model`)) setInfo((i) => ({ ...i, fetching: { received: d.received, total: d.total } }));
        });
        try {
          const real = await fieldModel(field, season).finally(stopFetching);
          if (disposed) return;
          const holder = new THREE.Group();
          holder.position.set(real.offset.x, real.offset.y, 0);
          holder.add(real.root);
          // The field's own AprilTags (AdvantageScope draws them from the config: the models have none).
          for (const t of real.config.aprilTags ?? []) {
            const mesh = tagMesh(t.variant, t.id);
            mesh.position.set(...(t.position ?? [0, 0, 0]));
            mesh.quaternion.copy(rotations(t.rotations));
            real.root.add(mesh);
          }
          if (simple) {
            fieldHolder.remove(simple);
            disposeOwned(simple);
            simple = undefined;
          }
          fieldHolder.add(holder);
          size = real.size;
          fieldSystem = fieldSystemOf(real.config, field.name);
          rig.position.set(size.length / 2, size.width / 2, 0);
          stations = (real.config.driverStations ?? []).map(([x, y]) => [real.offset.x - x, real.offset.y - y]);
          staged = stagedPieces(real.root, real.config);
          if (!moved) setCamera(modeRef.current, false);
          pieceField = field;
          setInfo((i) => ({ ...i, loading: false, fetching: undefined, field: real.config.name ?? field.name, pieces: gamePieceNames(real.config) }));
          // Which field is drawn, for agents and tests: the asset name, or "simple".
          renderer.domElement.dataset.field = field.name;
          schedule();
          return;
        } catch (e) {
          // The simple field stays; the desktop app downloads its own copy below.
          failed = String(e instanceof Error ? e.message : e);
        }
      }
      if (disposed) return;
      if (!desktop) {
        setInfo((i) => ({ ...i, loading: false, fetching: undefined, why: failed ? `could not be loaded: ${failed}` : "web" }));
        return;
      }
      setInfo((i) => ({ ...i, fetching: undefined }));
      try {
        const all = await downloadables();
        const offered = fieldChoice ? all.filter((d) => d.name === fieldChoice) : all.filter((d) => season.advantageScopeField.test(d.name));
        // 2025 had two field builds; the welded one is the common one.
        const offer = offered.find((d) => !/AndyMark/.test(d.name)) ?? offered[0];
        if (disposed) return;
        setInfo((i) => ({ ...i, loading: false, offer, why: offer ? undefined : "none" }));
        // The real field comes without asking: download it now (once, however many panes want it).
        if (offer) {
          setProgress({});
          downloadAsset(offer.name).catch((e) => !disposed && setProgress({ error: String(e instanceof Error ? e.message : e) }));
        }
      } catch (e) {
        if (!disposed) setInfo((i) => ({ ...i, loading: false, why: String(e instanceof Error ? e.message : e) }));
      }
    })();

    // What is drawn where, for the visual checks (this scene is already in field metres).
    const origin = new THREE.Vector2();
    exposeScene(renderer.domElement, {
      report: () => sceneReport(scene, origin, frames),
      pick: (x, y) => pickAt(scene, camera, renderer.domElement, origin, x, y),
      look: (eye, target) => {
        camera.position.set(...eye);
        controls.target.set(...target);
        schedule();
      },
      cameras: () => ({ main: camera.position.toArray() }),
    });

    handle.current = {
      retheme: () => {
        theme = readTheme(el);
        if (simple) showSimple();
        clearRobots();
        schedule();
      },
      camera: (m) => setCamera(m, true),
      schedule,
    };

    return () => {
      disposed = true;
      handle.current = undefined;
      cancelAnimationFrame(frame);
      clearTimeout(wait);
      ro.disconnect();
      // A rebuild (or closing) must not lose where the camera was just left, nor the view's focus.
      if (saveTimer) {
        window.clearTimeout(saveTimer);
        writeView();
      }
      flyKeys.current.focused = document.activeElement === canvas;
      el.removeEventListener("pointerenter", enter);
      el.removeEventListener("pointerleave", leave);
      window.removeEventListener("keydown", keyDown, true);
      window.removeEventListener("keyup", keyUp, true);
      window.removeEventListener("blur", keyClear);
      unsubscribe();
      unsubscribePrefs();
      controls.dispose();
      clearRobots();
      for (const inst of instances.values()) inst.drop();
      for (const seg of segments.values()) seg.drop();
      for (const h of heat.values()) dropHeat(h);
      for (const { line } of lines.values()) line.geometry.dispose();
      for (const f of frustums.values()) (f.obj.geometry.dispose(), (f.obj.material as THREE.Material).dispose());
      for (const m of [...lineMaterials, ...ghostMaterials.values(), ...materials.values(), mechanismMaterial]) m.dispose();
      for (const part of axisParts) (part.geometry.dispose(), part.material.dispose());
      for (const g of [markerGeometry, boxGeometry, cameraBody, cameraLens, ...Object.values(cones)]) g.dispose();
      lensMaterial.dispose();
      for (const shape of pieceShapes.values()) if (shape) freeShape(shape);
      if (ball) freeShape(ball);
      disposeOwned(fieldHolder);
      scene.environment?.dispose();
      pmrem.dispose();
      renderer.dispose();
      // Give the GL context back now: browsers allow only a few at once.
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [season.year, version, repo, fieldChoice, renderMode, antialias]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (themeKey) handle.current?.retheme();
  }, [themeKey]);
  const firstMode = useRef(true);
  useEffect(() => {
    if (firstMode.current) firstMode.current = false;
    else handle.current?.camera(mode);
  }, [mode, station]);
  useEffect(() => {
    handle.current?.schedule();
  }, [pane]);

  // Downloads are shared by every 3D pane: show one that another pane started.
  const offer = info.offer;
  useEffect(() => {
    if (!offer) return;
    if (isDownloading(offer.name)) setProgress({});
    return onDownload((d) => {
      if (d.name !== offer.name) return;
      if (d.done) {
        setProgress(undefined);
        setVersion((v) => v + 1);
      } else if (d.error) setProgress({ error: d.error });
      else setProgress({ received: d.received, total: d.total ?? offer.size });
    });
  }, [offer]);

  // AdvantageScope's field list: every 3D field on this computer and every one its asset release offers.
  const [offers, setOffers] = useState<Downloadable[]>([]);
  useEffect(() => {
    if (desktop) downloadables().then(setOffers, () => undefined);
  }, []);
  const fieldList = [
    ...info.fields.map((f) => ({ name: f.name, label: parseConfig(f).name ?? fieldLabel(f.name) })),
    ...offers.filter((d) => /^Field3d_/.test(d.name) && !info.fields.some((f) => f.name === d.name)).map((d) => ({ name: d.name, label: `${fieldLabel(d.name)} (download ${MB(d.size)})` })),
  ];
  if (fieldChoice && !isBuiltinField(fieldChoice) && !fieldList.some((f) => f.name === fieldChoice)) fieldList.push({ name: fieldChoice, label: fieldLabel(fieldChoice) });
  // The field being fetched: the season's, or the one picked from the asset release.
  const fieldName = fieldChoice && !isBuiltinField(fieldChoice) ? fieldLabel(fieldChoice) : `the real ${season.year} field`;
  const setOption = (patch: Record<string, string | number | boolean>) => useStudio.getState().updatePane(pane.id, (p) => ({ ...p, options: { ...p.options, ...patch } }));
  const busy = !!progress && !progress.error;
  const pct = progress?.received && progress.total ? Math.min(99, Math.round((progress.received / progress.total) * 100)) : undefined;
  const types = pane.signals.filter((s) => !s.hidden).map((s) => type3d(pane, s, log ?? undefined, season.gamePiece));
  const hasRobotSignal = types.includes("robot");
  const cameraSources = pane.signals.filter((s) => !s.hidden && type3d(pane, s, log ?? undefined, season.gamePiece) === "camera");
  const teamModel = projectRobot(info.robots, repo);
  const showRobotNote = hasRobotSignal && !info.loading && !teamModel && !robotChoice;
  // Downloading the real field: a quiet progress line, not the simple-field note.
  const fetching = !info.loading && !info.field && !!info.offer && !progress?.error;
  const fieldNote = !info.loading && !info.field && !fetching;
  const fixedChoices = [...info.cameras, ...cameraSources.map((s) => shortName(s.id))];
  const fixedIndex = fixedOf(pane, info.cameras.length, cameraSources.length);
  const cameraModes = CAMERAS.filter((c) => c.id !== "fixed" || fixedChoices.length || mode === "fixed");
  const fixedOff = mode === "fixed" && !fixedChoices.length;
  const modelName = (a: Asset) => parseConfig(a).name ?? a.name.replace(/^Robot_/, "");
  const paneModel = robotChoice === BOX ? "simple box" : (info.robots.find((r) => r.name === robotChoice) ?? teamModel);
  const seasonPiece = info.pieces.find((n) => season.gamePiece.test(n)) ?? info.pieces[0];
  // AdvantageScope's per-source choices: a robot's or ghost's own model, and which of the field's game pieces a source draws.
  const sourceMenu = (sig: PaneSignal, type: FieldType): MenuItem[] => {
    const set = (patch: Record<string, string | undefined>) => setSignalOptions(pane.id, sig.id, patch, sig.role ?? "");
    if ((type === "robot" || type === "ghost") && info.robots.length)
      return [
        { separator: true },
        { label: `Robot model: pane default (${typeof paneModel === "string" ? paneModel : paneModel ? modelName(paneModel) : "simple robot"})`, checked: !modelOf(sig), run: () => set({ model: undefined }) },
        ...info.robots.map((r) => ({ label: `Robot model: ${modelName(r)}`, checked: modelOf(sig) === r.name, run: () => set({ model: r.name }) })),
        { label: "Robot model: simple box", checked: modelOf(sig) === BOX, run: () => set({ model: BOX }) },
      ];
    if (type === "camera" && cameraSources.includes(sig)) {
      const index = info.cameras.length + cameraSources.indexOf(sig);
      const looking = mode === "fixed" && fixedIndex === index;
      return [{ separator: true }, { label: "Look through this camera", checked: looking, run: () => setOption(looking ? { camera: "orbit" } : { camera: "fixed", fixedCamera: index }) }];
    }
    if (type === "gamePiece" && info.pieces.length > 1)
      return [
        { separator: true },
        ...info.pieces.map((name) => ({ label: `Game piece: ${name}`, checked: (pieceOf(sig) ?? seasonPiece) === name, run: () => set({ gamePiece: name === seasonPiece ? undefined : name }) })),
      ];
    return [];
  };

  // A view inside another (a Cameras tile): the drawing alone, with no controls or notes.
  if (pane.options?.embedded)
    return (
      <div className="st-graph st-three-embedded">
        <div className="st-graph-plot st-three" ref={host} />
      </div>
    );
  return (
    <div className="st-graph">
      <div className="st-field-bar">
        <FieldSources pane={pane} dim="3d" sourceMenu={sourceMenu} />
        {log && (
          <button className="st-btn st-btn-sm st-field-setup" disabled={info.loading} title="Pick the robot's pose, model and mechanism signals" onClick={() => setSetup(true)}>
            <Settings2 size={13} aria-hidden /> Set up robot
          </button>
        )}
        {setup && log && <RobotSetup pane={pane} log={log} robots={info.robots} close={() => setSetup(false)} />}
      </div>
      <div className="st-graph-plot st-three" ref={host}>
        <div className="st-three-bar">
          <div className="st-three-seg" role="group" aria-label="Camera">
            {cameraModes.map((c) => (
              <button key={c.id} type="button" className={mode === c.id ? "is-on" : ""} aria-pressed={mode === c.id} title={c.title} onClick={() => (mode === c.id ? handle.current?.camera(c.id) : setOption({ camera: c.id }))}>
                {c.label}
              </button>
            ))}
          </div>
          {mode === "ds" && (
            <select className="st-three-robot" aria-label="Driver station" value={String(station)} onChange={(e) => setOption({ camera: "ds", station: e.target.value })}>
              <option value="auto">Auto (from the log)</option>
              {STATIONS.map((name, i) => (
                <option key={name} value={i}>
                  {name}
                </option>
              ))}
            </select>
          )}
          {mode === "fixed" && fixedChoices.length > 1 && (
            <select className="st-three-robot" aria-label="Robot camera" value={fixedIndex} onChange={(e) => setOption({ fixedCamera: Number(e.target.value) })}>
              {fixedChoices.map((name, i) => (
                <option key={`${name}${i}`} value={i}>
                  {name}
                </option>
              ))}
            </select>
          )}
          <button type="button" className={`st-three-more ${more ? "is-on" : ""}`} aria-label="View options" aria-expanded={more} title="Field of view, field model, robot model" onClick={() => setMore(!more)}>
            <SlidersHorizontal size={13} />
          </button>
          {more && (mode === "orbit" || mode === "follow" || mode === "ds") && (
            <FovInput value={fovOf(pane)} set={(fov) => setOption({ fov })} />
          )}
          {more && <select className="st-three-robot" aria-label="Field model" title="The field the robots are drawn on" value={fieldChoice} onChange={(e) => setOption({ field3d: e.target.value })}>
            <option value="">{season.year} field</option>
            {BUILTIN_FIELDS.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
            {fieldList.map((f) => (
              <option key={f.name} value={f.name}>
                {f.label}
              </option>
            ))}
          </select>}
          {more && info.robots.length > 0 && (
            <select className="st-three-robot" aria-label="Robot model" value={robotChoice ?? ""} onChange={(e) => setOption({ robot: e.target.value })}>
              <option value="">{teamModel ? "Team robot" : "Simple robot"}</option>
              {info.robots.map((r) => (
                <option key={r.name} value={r.name}>
                  {parseConfig(r).name ?? r.name.replace(/^Robot_/, "")}
                </option>
              ))}
              <option value={BOX}>Simple box</option>
            </select>
          )}
        </div>
      </div>
      {/* Notes sit under the drawing, never over it; the drawing takes the room left. */}
      <div className="st-three-notes">
        {info.loading && (
          <div className="st-three-note is-quiet" role="status" aria-label="3D field loading">
            {info.fetching ? `Loading the ${season.year} field… ${info.fetching.total ? `${Math.min(99, Math.round((info.fetching.received / info.fetching.total) * 100))}%` : MB(info.fetching.received)}` : "Loading the 3D field…"}
          </div>
        )}
        {fetching && (
          <div className="st-three-note is-quiet" role="status" aria-label="3D field download">
            {pct !== undefined ? `Downloading ${fieldName}… ${pct}%` : `Downloading ${fieldName}…`}
            <span className="st-three-progress" style={{ "--p": `${pct ?? 0}%` } as CSSProperties} data-indeterminate={pct === undefined || undefined} aria-hidden />
          </div>
        )}
        {fixedOff && !info.loading && (
          <div className="st-three-note is-quiet" role="status">
            This robot model has no cameras. Add a pose shown as a Camera, or pick a robot model with cameras.
          </div>
        )}
        {!hideNote && (fieldNote || showRobotNote) && (
          <div className="st-three-note" role="status" aria-label="3D field notes">
            <button type="button" className="st-three-close" aria-label="Hide note" onClick={() => setHideNote(true)}>
              ×
            </button>
            {fieldNote && (
              <p>
                <strong>Simple field.</strong>{" "}
                {info.offer
                  ? `${fieldName[0].toUpperCase()}${fieldName.slice(1)} could not be downloaded.`
                  : info.why === "web"
                    ? "The real field model downloads in the Mayhem desktop app."
                    : info.why === "none"
                      ? `AdvantageScope's asset library has no ${season.year} field model.`
                      : info.why?.startsWith("could not be loaded")
                        ? `The real field model ${info.why}`
                        : `The real field model could not be listed: ${info.why}`}
              </p>
            )}
            {fieldNote && info.offer && (
              <div className="st-three-actions">
                <button
                  type="button"
                  className="st-btn st-btn-sm st-btn-primary"
                  disabled={busy}
                  onClick={() => {
                    setProgress({});
                    downloadAsset(info.offer!.name).catch((e) => setProgress({ error: String(e instanceof Error ? e.message : e) }));
                  }}
                >
                  Try again ({MB(info.offer.size)})
                </button>
              </div>
            )}
            {progress?.error && <p className="st-three-error">{progress.error}</p>}
            {fieldNote && info.why && info.why !== "web" && info.why !== "none" && (
              <button type="button" className="st-btn st-btn-sm" onClick={() => setVersion((v) => v + 1)}>
                Try again
              </button>
            )}
            {showRobotNote && (
              <p className="st-three-muted">
                {repo ? (
                  <>
                    Simple robot shown: this project's robot code has no robot model. Commit its AdvantageScope model to <code>tools/sim/advantagescope</code> in the robot code, or pick one under View options (bottom right).
                  </>
                ) : (
                  <>
                    Simple robot shown. Put your robot's CAD in AdvantageScope's <code>userAssets</code> folder (Help › Show Assets Folder) to see it here.
                  </>
                )}
              </p>
            )}
          </div>
        )}
      </div>
      {!pane.signals.length && <AssignFooter text="Drop a pose here or choose a signal" groups={POSE_GROUPS} pick={(id) => useStudio.getState().addSignal(pane.id, { id, role: (log && bestKind(log, id).role) || "robot" })} />}
    </div>
  );
}

