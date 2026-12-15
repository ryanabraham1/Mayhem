// Orion vision coprocessors in a log or a live session: their cameras' topics under /orion/<cam>/ (orion-vision
// docs/NT_SCHEMA.md). A real Orion publishes `observation` (orion.obs.v1), `tag_ids`, `pose`, `fps`,
// `latency_ms` and `connected`; Orion's simulator (OrionVisionSim, docs/SIMULATION.md) adds the true
// `camera_pose`, the lens (`camera_info`) and the mount (`sim/robot_to_camera`), and `/orion/sim/active`.
// Web-safe.
import type { LogData } from "./source.ts";
import { poses3, type Pose3 } from "./geometry.ts";

/** Topics directly under /orion/ that are not cameras. */
const NOT_CAMERAS = new Set(["sim", "robot", "server", "status"]);
/** Topics that make a folder under /orion/ a camera. */
const CAMERA_TOPICS = new Set(["observation", "tag_ids", "camera_pose", "camera_info", "fps", "latency_ms", "connected", "robot_to_camera", "pose"]);

/** One Orion camera's signals in a log: the entry keys of the topics it has. */
export interface OrionCamera {
  name: string;
  observation?: string;
  tagIds?: string;
  cameraPose?: string;
  cameraInfo?: string;
  fps?: string;
  latency?: string;
  /** The mount the simulator uses, else the robot code's override (`robot_to_camera`). */
  mount?: string;
}

const ORION = /^(?:NT:)?\/orion\/([A-Za-z0-9_-]+)\/((?:sim\/)?[A-Za-z_]+)$/;

/** The Orion cameras a log has, by name. Cached per log (a live log's entries grow: the count is part of the key). */
const cache = new WeakMap<LogData, { n: number; cameras: OrionCamera[]; sim?: string }>();
export function orionCameras(log: LogData): OrionCamera[] {
  return scan(log).cameras;
}

function scan(log: LogData) {
  const hit = cache.get(log);
  if (hit && hit.n === log.entries.length) return hit;
  const byName = new Map<string, OrionCamera>();
  let sim: string | undefined;
  for (const e of log.entries) {
    const m = ORION.exec(e.name);
    if (!m) continue;
    const [, cam, topic] = m;
    if (cam === "sim" && topic === "active") sim = e.key;
    if (NOT_CAMERAS.has(cam) || !(CAMERA_TOPICS.has(topic) || topic === "sim/robot_to_camera")) continue;
    // A WPILib DataLog has the same topic as "NT:/orion/…"; the first one found is kept.
    const c = byName.get(cam) ?? { name: cam };
    byName.set(cam, c);
    if (topic === "observation") c.observation ??= e.key;
    else if (topic === "tag_ids") c.tagIds ??= e.key;
    else if (topic === "camera_pose") c.cameraPose ??= e.key;
    else if (topic === "camera_info") c.cameraInfo ??= e.key;
    else if (topic === "fps") c.fps ??= e.key;
    else if (topic === "latency_ms") c.latency ??= e.key;
    else if (topic === "sim/robot_to_camera") c.mount = e.key;
    else if (topic === "robot_to_camera") c.mount ??= e.key;
  }
  const next = { n: log.entries.length, cameras: [...byName.values()].filter((c) => c.observation || c.tagIds || c.cameraPose).sort((a, b) => a.name.localeCompare(b.name)), sim };
  cache.set(log, next);
  return next;
}

/** Whether Orion's simulator says it is running at `time`. */
export function orionSimActive(log: LogData, time: number): boolean {
  const key = scan(log).sim;
  return !!key && log.valueAt(key, time) === true;
}

/** A camera's lens: `camera_info` {width, height, fx, fy, cx, cy, k1, k2, p1, p2, k3}. */
export interface CameraInfo {
  width: number;
  height: number;
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  /** OpenCV's k1, k2, p1, p2, k3. */
  dist: [number, number, number, number, number];
}

export function cameraInfo(value: unknown): CameraInfo | undefined {
  if (!Array.isArray(value) || value.length < 6 || !value.every((v) => typeof v === "number" && Number.isFinite(v))) return undefined;
  const [width, height, fx, fy, cx, cy, k1 = 0, k2 = 0, p1 = 0, p2 = 0, k3 = 0] = value as number[];
  if (!(width > 0 && height > 0 && fx > 0 && fy > 0)) return undefined;
  return { width, height, fx, fy, cx, cy, dist: [k1, k2, p1, p2, k3] };
}

/** The vertical field of view in degrees: 2·atan(h / 2fy). */
export const verticalFov = (info: CameraInfo) => (2 * Math.atan(info.height / (2 * info.fy)) * 180) / Math.PI;

/** A raw (distorted) image pixel as the ideal pinhole camera Studio renders sees it: undistorted (OpenCV's
 * model, inverted by fixed-point iteration), then drawn with the vertical focal length about the image centre,
 * as a camera of the same vertical field of view and aspect draws it. */
export function toRendered(info: CameraInfo, u: number, v: number): [number, number] {
  const [k1, k2, p1, p2, k3] = info.dist;
  const xd = (u - info.cx) / info.fx,
    yd = (v - info.cy) / info.fy;
  let x = xd,
    y = yd;
  for (let i = 0; i < 8; i++) {
    const r2 = x * x + y * y;
    const radial = 1 + k1 * r2 + k2 * r2 * r2 + k3 * r2 * r2 * r2;
    const dx = 2 * p1 * x * y + p2 * (r2 + 2 * x * x);
    const dy = p1 * (r2 + 2 * y * y) + 2 * p2 * x * y;
    x = (xd - dx) / radial;
    y = (yd - dy) / radial;
  }
  return [info.width / 2 + info.fy * x, info.height / 2 + info.fy * y];
}

/** One detected tag of an observation: its id and four corners in raw image pixels (detector order). */
export interface SeenTag {
  id: number;
  usedInPose: boolean;
  corners: [number, number][];
}
export interface Observation {
  frame: number;
  /** Capture time, µs (the robot's time base when synced). */
  captureUs: number;
  latencyMs: number;
  fps: number;
  width: number;
  height: number;
  poseValid: boolean;
  tags: SeenTag[];
}

const HEADER = 40,
  POSE = 100,
  TAG = 112;

/** Decodes an `orion.obs.v1` observation (docs/NT_SCHEMA.md): undefined for any other version or a payload of the wrong length. */
export function decodeObservation(bytes: unknown): Observation | undefined {
  if (!(bytes instanceof Uint8Array) || bytes.length < HEADER + POSE) return undefined;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint8(0) !== 1) return undefined;
  const flags = v.getUint8(1);
  const count = v.getUint16(2, true);
  if (bytes.length !== HEADER + POSE + TAG * count) return undefined;
  const tags: SeenTag[] = [];
  for (let i = 0; i < count; i++) {
    const at = HEADER + POSE + TAG * i;
    const corners: [number, number][] = [];
    for (let c = 0; c < 4; c++) corners.push([v.getFloat32(at + 8 + c * 8, true), v.getFloat32(at + 12 + c * 8, true)]);
    tags.push({ id: v.getInt16(at, true), usedInPose: (v.getUint8(at + 3) & 1) !== 0, corners });
  }
  return {
    frame: v.getUint32(4, true),
    captureUs: Number(v.getBigInt64(8, true)),
    latencyMs: v.getUint32(16, true) / 1000,
    width: v.getUint16(24, true),
    height: v.getUint16(26, true),
    fps: v.getFloat32(28, true),
    poseValid: (flags & 2) !== 0,
    tags,
  };
}

/** What a camera sees at `time`: its latest observation (or just the tag ids), its pose and lens, fps and latency. */
export interface CameraNow {
  observation?: Observation;
  tagIds: number[];
  pose?: Pose3;
  info?: CameraInfo;
  fps?: number;
  latencyMs?: number;
  /** Seconds since its latest frame. */
  age?: number;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

export function cameraNow(log: LogData, cam: OrionCamera, time: number): CameraNow {
  const observation = cam.observation ? decodeObservation(log.valueAt(cam.observation, time)) : undefined;
  const ids = cam.tagIds ? log.valueAt(cam.tagIds, time) : undefined;
  const tagIds = observation ? observation.tags.map((t) => t.id) : Array.isArray(ids) ? (ids as unknown[]).filter((x): x is number => typeof x === "number") : [];
  const pose = cam.cameraPose ? poses3(log.valueAt(cam.cameraPose, time))[0] : undefined;
  const info = cam.cameraInfo ? cameraInfo(log.valueAt(cam.cameraInfo, time)) : undefined;
  const latest = cam.observation ?? cam.tagIds ?? cam.cameraPose;
  let age: number | undefined;
  if (latest) {
    const t = log.times(latest);
    let lo = 0,
      hi = t.length - 1,
      at = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (t[mid] <= time) {
        at = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (at >= 0) age = time - t[at];
  }
  return {
    observation,
    tagIds,
    pose,
    info,
    fps: num(cam.fps ? log.valueAt(cam.fps, time) : undefined) ?? observation?.fps,
    latencyMs: num(cam.latency ? log.valueAt(cam.latency, time) : undefined) ?? observation?.latencyMs,
    age,
  };
}

/** A camera's mount on the robot (robot → camera), if the log has one. */
export function cameraMount(log: LogData, cam: OrionCamera, time: number): Pose3 | undefined {
  return cam.mount ? poses3(log.valueAt(cam.mount, time))[0] : undefined;
}
