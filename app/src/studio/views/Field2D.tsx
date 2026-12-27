import { useMemo, useRef, useState } from "react";
import { ChevronDown, Crosshair, EyeOff, Maximize, RotateCw, X } from "lucide-react";
import { PALETTE, type Pane, type PaneSignal } from "../core/layout.ts";
import type { LogData } from "../core/source.ts";
import { matchPeriods, type Period } from "../core/match.ts";
import { moduleStates, poses2, type ModuleState, type Pose2 } from "../core/geometry.ts";
import { useStudio } from "../store";
import { useCanvas, type Theme } from "./canvas";
import { openMenu, openMenuAt, type MenuItem } from "../Menu";
import { AssignFooter, POSE_GROUPS } from "./AssignFooter";
import { DEFAULT_SEASON, SEASONS, type Season } from "../../suite/core/seasons.ts";
import { FIELD_IMAGES, INCHES, fieldImageFor, useImage, type FieldImage } from "../fieldAssets";
import { usePrefs } from "../prefs";
import { coordinateMenuItem } from "./fieldMenus.ts";
import { frameOf, fromBlue, systemFor, toBlue as toBlueFrame, type CoordinateSystem } from "./coordinates";
import { robotSizeFor, robotSizes } from "./robotSize.ts";
import {
  APRILTAG_VARIANTS,
  CHILD_TYPES,
  FIELD_TYPES,
  HEAT_RANGES,
  SWERVE_ORDERS,
  addFieldSource,
  as2d,
  isMechanism,
  objectOptions,
  parents,
  rotationOf,
  type3d,
  typeLabel,
  typeOf,
  typesFor,
  withOptions,
  withType,
  type FieldDim,
  CAMERA_ASPECTS,
  CAMERA_FOVS,
  type FieldObjectOptions,
  type FieldType,
} from "./fieldObjects";
import { viewTime } from "../timeSelection";
import { relatedPaneItems } from "../relatedMenu";
import { revealSignal } from "../signalTree";

export { addFieldSource };
export const seasonFor = (pane: Pane): Season => SEASONS.find((s) => String(s.year) === String(pane.options?.season)) ?? DEFAULT_SEASON;

/** Which way the field is turned on screen. "auto" lays it flat, or upright when the pane is tall. */
export type Orientation = "auto" | "blue-left" | "red-bottom" | "red-left" | "blue-bottom";
/**
 * AdvantageScope's 2D camera: the whole field (pan and zoom freely), locked to the lead robot, or locked
 * to it and turned with it. Kept in `pane.options.follow`: true (locked) or "rotate".
 */
export type FieldCamera = "unlocked" | "robot" | "rotate";
export const FIELD_CAMERAS: { id: FieldCamera; label: string }[] = [
  { id: "unlocked", label: "Unlocked" },
  { id: "robot", label: "Locked to robot" },
  { id: "rotate", label: "Locked to robot & rotation" },
];
export const fieldCameraOf = (pane: Pane): FieldCamera => (pane.options?.follow === "rotate" ? "rotate" : pane.options?.follow === true ? "robot" : "unlocked");
const followValue = (c: FieldCamera) => (c === "rotate" ? "rotate" : c === "robot");

export const ORIENTATIONS: { id: Orientation; label: string }[] = [
  { id: "auto", label: "Auto (fit the pane)" },
  { id: "blue-left", label: "Blue alliance on the left" },
  { id: "red-bottom", label: "Red alliance at the bottom" },
  { id: "red-left", label: "Red alliance on the left" },
  { id: "blue-bottom", label: "Blue alliance at the bottom" },
];
/** A pane's own origin (chosen before the coordinate system was a Studio preference): only this pane. */
const UNITS = { m: { label: "Meters", k: 1, unit: "m" }, in: { label: "Inches", k: 1 / INCHES, unit: "in" }, ft: { label: "Feet", k: 1 / (12 * INCHES), unit: "ft" } } as const;
type Units = keyof typeof UNITS;

// Screen direction of the field's +x and +y (blue-wall frame) for each orientation: screen x = a·dx + c·dy, y = b·dx + d·dy.
const AXES: Record<Exclude<Orientation, "auto">, [number, number, number, number]> = {
  "blue-left": [1, 0, 0, -1],
  "red-bottom": [0, 1, 1, 0],
  "red-left": [-1, 0, 0, 1],
  "blue-bottom": [0, -1, -1, 0],
};
/** Turning the picture a quarter turn clockwise. */
const NEXT: Record<Exclude<Orientation, "auto">, Exclude<Orientation, "auto">> = { "blue-left": "red-bottom", "red-bottom": "red-left", "red-left": "blue-bottom", "blue-bottom": "blue-left" };

const fieldSize = (f: FieldImage) => ({ length: f.widthInches * INCHES, width: f.heightInches * INCHES });

/** Field and margin to fit in the pane, meters: the field plus the image's narrowest border, as AdvantageScope frames it. */
function framing(f: FieldImage) {
  const { length, width } = fieldSize(f);
  const ppm = (f.bottomRight[0] - f.topLeft[0]) / length;
  const margin = Math.min(f.topLeft[0], f.topLeft[1], f.size[0] - f.bottomRight[0], f.size[1] - f.bottomRight[1]) / ppm;
  return { length, width, margin };
}

export function resolveOrientation(o: Orientation, f: FieldImage, w: number, h: number): Exclude<Orientation, "auto"> {
  if (o !== "auto") return o;
  const { length, width, margin } = framing(f);
  const flat = Math.min(w / (length + 2 * margin), h / (width + 2 * margin));
  const upright = Math.min(w / (width + 2 * margin), h / (length + 2 * margin));
  return upright > flat * 1.15 ? "blue-bottom" : "blue-left";
}

// Alliance, for origins on the alliance wall: the logs AdvantageScope reads it from.
const ALLIANCE_KEYS = [
  "/DriverStation/AllianceStation",
  "NT:/AdvantageKit/DriverStation/AllianceStation",
  "DS:/Dscomm/Control/Robot/ControlData/ControlWord/allianceStation",
  "NT:/DriverStation/IsRedAlliance",
  "/DriverStation/IsRedAlliance",
  "NT:/FMSInfo/IsRedAlliance",
  "DS:allianceStation",
  "AllianceStation",
];
export function redAllianceAt(log: LogData, time: number): boolean {
  const key = ALLIANCE_KEYS.find((k) => log.entry(k));
  if (!key) return false;
  const v = log.valueAt(key, time);
  if (typeof v === "boolean") return v;
  if (typeof v === "string") return v.startsWith("Red");
  if (typeof v === "number" || typeof v === "bigint") return Number(v) > 0 && Number(v) <= 3;
  return false;
}

/** A pose from the log's frame into the blue-wall frame the field is drawn in. */
export function toBlueWall(p: Pose2, system: CoordinateSystem, red: boolean, length: number, width: number): Pose2 {
  return toBlueFrame(p, frameOf(system, red, length, width));
}


const HEAT = [
  [0, 0.15, 0.4, 1],
  [0.15, 0.25, 1, 0.95],
  [0.35, 0.1, 0.8, 0.9],
  [0.55, 0.15, 0.85, 0.3],
  [0.75, 1, 0.85, 0.1],
  [1, 1, 0.2, 0.1],
];
const HEAT_CELL = 0.15;
/** Density of where something spent time, as a small canvas over the field (one pixel per HEAT_CELL meters). */
export function heatmapCanvas(points: number[], length: number, width: number) {
  const cols = Math.ceil(length / HEAT_CELL),
    rows = Math.ceil(width / HEAT_CELL);
  let grid = new Float32Array(cols * rows);
  for (let i = 0; i < points.length; i += 2) {
    const c = Math.floor(points[i] / HEAT_CELL),
      r = Math.floor(points[i + 1] / HEAT_CELL);
    if (c >= 0 && c < cols && r >= 0 && r < rows) grid[r * cols + c]++;
  }
  for (let pass = 0; pass < 4; pass++) {
    const next = new Float32Array(grid.length);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        let sum = 0;
        for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) sum += grid[Math.min(rows - 1, Math.max(0, r + dr)) * cols + Math.min(cols - 1, Math.max(0, c + dc))];
        next[r * cols + c] = sum / 9;
      }
    grid = next;
  }
  const max = grid.reduce((m, v) => Math.max(m, v), 0);
  const canvas = document.createElement("canvas");
  canvas.width = cols;
  canvas.height = rows;
  const ctx = canvas.getContext("2d");
  if (!ctx || !max) return canvas;
  const img = ctx.createImageData(cols, rows);
  for (let i = 0; i < grid.length; i++) {
    const t = Math.sqrt(grid[i] / max);
    if (t < 0.02) continue;
    const k = HEAT.findIndex((s) => s[0] >= t);
    const [t1, r1, g1, b1] = HEAT[Math.max(0, k)],
      [t0, r0, g0, b0] = HEAT[Math.max(0, k - 1)];
    const f = t1 > t0 ? (t - t0) / (t1 - t0) : 1;
    img.data[i * 4] = 255 * (r0 + (r1 - r0) * f);
    img.data[i * 4 + 1] = 255 * (g0 + (g1 - g0) * f);
    img.data[i * 4 + 2] = 255 * (b0 + (b1 - b0) * f);
    img.data[i * 4 + 3] = 255 * Math.min(0.8, 0.25 + t * 0.7);
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** Whether `t` is in the part of the match a heatmap covers. A log without driver station data counts as all enabled. */
export function inRange(range: FieldObjectOptions["range"], periods: Period[], t: number, visible: [number, number]) {
  if (range === "full") return true;
  if (range === "visible") return t >= visible[0] && t <= visible[1];
  if (!periods.length) return true;
  const p = periods.find((x) => t >= x.start && t <= x.end);
  if (!p) return false;
  if (range === "auto") return p.mode === "auto";
  if (range === "teleop") return p.mode === "teleop";
  if (range === "teleop-no-endgame") return p.mode === "teleop" && p.end - t > 30;
  return true;
}

/** Record times of `key` between t0 and t1, at most `max` of them, evenly picked. */
export function timesBetween(log: LogData, key: string, t0: number, t1: number, max: number): number[] {
  const t = log.times(key);
  const out: number[] = [];
  let lo = 0;
  while (lo < t.length && t[lo] < t0) lo++;
  let hi = lo;
  while (hi < t.length && t[hi] <= t1) hi++;
  const step = Math.max(1, Math.ceil((hi - lo) / max));
  for (let i = lo; i < hi; i += step) out.push(t[i]);
  return out;
}

const keyOf = (id: string) => id.split("#")[0];
export const shortName = (id: string) =>
  id
    .replace(/\u0000/g, " ")
    .split("/")
    .filter(Boolean)
    .slice(-2)
    .join("/") || id;

type View = { zoom: number; cx: number; cy: number };
type Drawn = { pose: Pose2; sig: PaneSignal; type: FieldType };

export function Field2D({ pane }: { pane: Pane }) {
  const log = useStudio((s) => s.log);
  const visibleRange = useStudio((s) => s.range);
  const view = useRef<View | null>(null);
  const drag = useRef<{ x: number; y: number; at: [number, number]; view: View; moved: boolean } | null>(null);
  const hover = useRef<[number, number] | null>(null);
  const followed = useRef(false);
  // Keep the field raster fixed during playback. Only the overlay changes between samples.
  const background = useRef<{ key: string; bitmap: HTMLCanvasElement } | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const field = fieldImageFor(pane.options);
  const image = useImage(field.image);
  const { length, width, margin } = framing(field);
  const orientation = (pane.options?.orientation as Orientation | undefined) ?? "auto";
  const coordinatePref = usePrefs((p) => p.coordinateSystem);
  const system = systemFor(pane, coordinatePref, field.coordinateSystem);
  const [robotLength, robotWidth] = robotSizeFor(pane.options).size;
  const trail = Number(pane.options?.trail ?? 3);
  const camera = fieldCameraOf(pane);
  const follow = camera !== "unlocked";
  // Locked to robot & rotation: the turn about the lead robot that points it the way AdvantageScope does.
  const spin = useRef(0);
  const units: Units = (pane.options?.units as Units | undefined) ?? "m";
  const set = (options: Record<string, string | number | boolean>) => useStudio.getState().updatePane(pane.id, (p) => ({ ...p, options: { ...p.options, ...options } }));
  const periods = useMemo(() => (log ? matchPeriods(log) : []), [log]);

  // Whole-log paths of robots (their first pose), in the log's own frame: [t, x, y, ...].
  const paths = useMemo(() => {
    const out = new Map<PaneSignal, Float64Array>();
    if (!log) return out;
    for (const sig of pane.signals) {
      if (typeOf(pane, sig) !== "robot") continue;
      const t = log.times(keyOf(sig.id));
      const step = Math.max(1, Math.floor(t.length / 4000));
      const pts: number[] = [];
      for (let i = 0; i < t.length; i += step) {
        const p = poses2(log.valueAt(sig.id, t[i]), log.signal(sig.id)?.type)[0];
        if (p && Number.isFinite(p.x)) pts.push(t[i], p.x, p.y);
      }
      out.set(sig, Float64Array.from(pts));
    }
    return out;
  }, [log, pane]);

  // Heatmaps, in the field frame, over each one's part of the log.
  const heatmaps = useMemo(() => {
    const out = new Map<PaneSignal, HTMLCanvasElement>();
    if (!log) return out;
    for (const sig of pane.signals) {
      if (typeOf(pane, sig) !== "heatmap") continue;
      const range = objectOptions(pane, sig).range ?? "enabled";
      const pts: number[] = [];
      for (const t of timesBetween(log, keyOf(sig.id), -Infinity, Infinity, 20000)) {
        if (!inRange(range, periods, t, visibleRange)) continue;
        const red = system === "wall-alliance" && redAllianceAt(log, t);
        for (const p of poses2(log.valueAt(sig.id, t), log.signal(sig.id)?.type)) {
          if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
          const b = toBlueWall(p, system, red, length, width);
          pts.push(b.x, b.y);
        }
      }
      out.set(sig, heatmapCanvas(pts, length, width));
    }
    return out;
  }, [log, pane, periods, visibleRange, system, length, width]);

  // A single pose shown as a trajectory: its path over the visible range or the whole log.
  const histories = useMemo(() => {
    const out = new Map<PaneSignal, Pose2[]>();
    if (!log) return out;
    for (const sig of pane.signals) {
      if (typeOf(pane, sig) !== "trajectory" || /\[\]$/.test(log.signal(sig.id)?.type ?? "")) continue;
      const whole = objectOptions(pane, sig).window === "full";
      const [t0, t1] = whole ? [-Infinity, Infinity] : visibleRange;
      const poses = timesBetween(log, keyOf(sig.id), t0, t1, 2000).map((t) => poses2(log.valueAt(sig.id, t), log.signal(sig.id)?.type));
      if (poses.every((p) => p.length <= 1))
        out.set(
          sig,
          poses.flatMap((p) => p.slice(0, 1)),
        );
    }
    return out;
  }, [log, pane, visibleRange]);

  /** Field (blue-wall meters) to screen pixels for a pane of w×h, and back. */
  const transform = (w: number, h: number) => {
    const turn = resolveOrientation(orientation, field, w, h);
    const [a, b, c, d] = AXES[turn];
    const upright = turn === "red-bottom" || turn === "blue-bottom";
    const fit = Math.min(w / ((upright ? width : length) + 2 * margin), h / ((upright ? length : width) + 2 * margin));
    const v = view.current ?? { zoom: 1, cx: length / 2, cy: width / 2 };
    const s = fit * v.zoom;
    let m = new DOMMatrix([s * a, s * b, s * c, s * d, w / 2 - s * (a * v.cx + c * v.cy), h / 2 - s * (b * v.cx + d * v.cy)]);
    // Turned with the robot: the field turns about the robot (the view's centre).
    if (camera === "rotate" && spin.current) m = m.multiply(new DOMMatrix().translate(v.cx, v.cy).rotate((spin.current * 180) / Math.PI).translate(-v.cx, -v.cy));
    const inverse = m.inverse();
    const px = (x: number, y: number): [number, number] => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];
    const inv = (sx: number, sy: number): [number, number] => [inverse.a * sx + inverse.c * sy + inverse.e, inverse.b * sx + inverse.d * sy + inverse.f];
    return { m, s, px, inv, v, turn };
  };

  const { ref: canvas, redraw } = useCanvas(
    (ctx, w, h, theme) => {
      const st = useStudio.getState();
      const time = viewTime(st);
      const red = st.log ? redAllianceAt(st.log, time) : false;
      const frame = frameOf(system, red, length, width);
      const toBlue = (p: Pose2) => toBlueFrame(p, frame);
      const toLog = (p: Pose2) => fromBlue(p, frame);
      const lg = st.log;
      const posesAt = (sig: PaneSignal, t: number) => (lg ? poses2(lg.valueAt(sig.id, t), lg.signal(sig.id)?.type).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)) : []);
      const visible = pane.signals.filter((x) => !x.hidden);
      // 3D-only types (a pane shown in 3D before) draw as their nearest 2D kind.
      const typed = visible.map((sig) => ({ sig, type: as2d(typeOf(pane, sig)), opts: objectOptions(pane, sig) }));
      const parentOf = parents(pane);
      const lead = follow ? typed.find((x) => x.type === "robot") : undefined;
      const leadPose = lead ? posesAt(lead.sig, time)[0] : undefined;
      if (leadPose) {
        const p = toBlue(leadPose);
        view.current = { zoom: view.current?.zoom ?? 2, cx: p.x, cy: p.y };
        // AdvantageScope adds the robot's heading to the canvas turn, so the robot always faces the way
        // its own frame's +x (toward the blue wall) is drawn: the field's -x here.
        spin.current = camera === "rotate" ? Math.PI - p.rot : 0;
        followed.current = true;
      } else if (!follow && followed.current) {
        // Following stopped (here or from the pane menu): back to the whole field.
        view.current = null;
        spin.current = 0;
        followed.current = false;
      }
      const { m, s: ppm, px, inv } = transform(w, h);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      if (image && !follow) {
        const { width: bw, height: bh } = ctx.canvas;
        const key = [field.id, bw, bh, m.a, m.b, m.c, m.d, m.e, m.f].join("|");
        if (background.current?.key !== key) {
          const bitmap = background.current?.bitmap ?? document.createElement("canvas");
          bitmap.width = bw;
          bitmap.height = bh;
          const layer = bitmap.getContext("2d")!;
          layer.setTransform(ctx.getTransform());
          drawFieldImage(layer, field, image, m, theme, px, length, width);
          background.current = { key, bitmap };
        }
        ctx.save();
        ctx.resetTransform();
        ctx.drawImage(background.current.bitmap, 0, 0);
        ctx.restore();
      } else drawFieldImage(ctx, field, image, m, theme, px, length, width);
      for (const { sig } of typed) {
        const heat = heatmaps.get(sig);
        if (!heat) continue;
        ctx.save();
        ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(heat, 0, 0, heat.width * HEAT_CELL, heat.height * HEAT_CELL);
        ctx.restore();
      }
      if (!lg) return;
      const colorOf = (sig: PaneSignal) => sig.color ?? theme.accent;
      const line = (pts: Pose2[], color: string, lw: number, alpha = 1) => {
        if (pts.length < 2) return;
        ctx.strokeStyle = color;
        ctx.globalAlpha = alpha;
        ctx.lineWidth = lw;
        ctx.beginPath();
        pts.forEach((p, i) => (i ? ctx.lineTo(...px(p.x, p.y)) : ctx.moveTo(...px(p.x, p.y))));
        ctx.stroke();
        ctx.globalAlpha = 1;
      };
      const order: FieldType[] = ["trajectory", "points", "arrow", "ghost", "robot", "camera"];
      const drawn: Drawn[] = [];
      for (const { sig, type, opts } of [...typed].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type))) {
        if (type === "heatmap" || CHILD_TYPES.includes(type)) continue;
        const color = colorOf(sig);
        if (type === "trajectory") {
          const history = histories.get(sig);
          line((history ?? posesAt(sig, time)).map(toBlue), color, Math.max(2, (opts.bold ? 0.15 : 0.05) * ppm));
          continue;
        }
        if (type === "points") {
          ctx.fillStyle = color;
          ctx.strokeStyle = "#fff";
          ctx.lineWidth = 1;
          for (const p of posesAt(sig, time).map(toBlue)) {
            ctx.beginPath();
            ctx.arc(...px(p.x, p.y), Math.max(3.5, 0.06 * ppm), 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
          continue;
        }
        if (type === "arrow") {
          for (const p of posesAt(sig, time).map(toBlue)) drawArrow(ctx, p, 1.2, opts.position ?? "center", color, px, ppm);
          continue;
        }
        // Lines from a robot, ghost or camera to the vision targets attached to it.
        const sightLines = (p: Pose2, alpha = 1) => {
          for (const c of typed) {
            if (c.type !== "vision" || parentOf.get(c.sig) !== sig) continue;
            ctx.strokeStyle = colorOf(c.sig);
            ctx.globalAlpha = 0.85 * alpha;
            ctx.lineWidth = Math.max(1.5, (c.opts.bold ? 0.075 : 0.025) * ppm);
            for (const t of posesAt(c.sig, time).map(toBlue)) {
              ctx.beginPath();
              ctx.moveTo(...px(p.x, p.y));
              ctx.lineTo(...px(t.x, t.y));
              ctx.stroke();
            }
            ctx.globalAlpha = 1;
          }
        };
        if (type === "camera") {
          for (const p of posesAt(sig, time).map(toBlue)) {
            sightLines(p);
            drawCamera(ctx, p, color, px, ppm);
            drawn.push({ pose: p, sig, type });
          }
          continue;
        }
        // Robots and ghosts, with what is attached to them.
        const children = typed.filter((c) => parentOf.get(c.sig) === sig);
        let poses = posesAt(sig, time);
        for (const c of children.filter((c) => c.type === "rotation")) {
          const rot = rotationOf(lg.valueAt(c.sig.id, time), !!c.opts.degrees);
          if (rot !== undefined) poses = poses.map((p) => ({ ...p, rot }));
        }
        const blue = poses.map(toBlue);
        if (type === "robot") {
          const path = paths.get(sig);
          if (path) {
            const all: Pose2[] = [];
            for (let i = 0; i < path.length; i += 3) all.push(toBlue({ x: path[i + 1], y: path[i + 2], rot: 0 }));
            line(all, color, 1.5, 0.22);
          }
          if (trail > 0) {
            const samples = timesBetween(lg, keyOf(sig.id), time - trail, time, 120).map((t) => posesAt(sig, t).map(toBlue));
            blue.forEach((_, i) =>
              line(
                samples.flatMap((ps) => (ps.length === blue.length ? [ps[i]] : [])),
                color,
                Math.max(2, 0.05 * ppm),
                0.9,
              ),
            );
          }
        }
        let fade = 1;
        if (type === "ghost" && opts.fade) {
          const times = lg.times(keyOf(sig.id));
          const i = lg.indexAt(keyOf(sig.id), time);
          fade = i < 0 ? 0 : Math.max(0, Math.min(1, (1.5 - (time - times[i])) / 1.5));
        }
        const bumpers = type === "robot" && opts.alliance ? (red ? theme.redAlliance : theme.blue) : color;
        for (const p of blue) {
          sightLines(p, fade);
          drawRobot(ctx, p, robotLength, robotWidth, bumpers, px, ppm, type === "ghost", fade);
          for (const c of children.filter((c) => c.type === "swerve"))
            drawModules(ctx, p, robotLength, robotWidth, moduleStates(lg.valueAt(c.sig.id, time), c.sig.id), c.opts.order ?? SWERVE_ORDERS[0].id, colorOf(c.sig), px, ppm);
          drawn.push({ pose: p, sig, type });
        }
      }
      // Vision targets with no robot to come from: just the targets.
      for (const { sig, type } of typed) {
        if (type !== "vision" || parentOf.get(sig)) continue;
        ctx.fillStyle = colorOf(sig);
        for (const p of posesAt(sig, time).map(toBlue)) {
          ctx.beginPath();
          ctx.arc(...px(p.x, p.y), Math.max(3.5, 0.08 * ppm), 0, Math.PI * 2);
          ctx.fill();
        }
      }
      canvas.current?.setAttribute(
        "aria-description",
        drawn.length ? drawn.map((d) => `${shortName(d.sig.id)} (${d.type}) at ${poseText(toLog(d.pose), units)}`).join("; ") : "No robots at this time",
      );
      // Hover: where the pointer is in the log's frame, and the robot under it.
      const at = hover.current;
      if (at && !drag.current?.moved) {
        const [fx, fy] = inv(at[0], at[1]);
        const hit = drawn.find((r) => Math.hypot(r.pose.x - fx, r.pose.y - fy) <= Math.max(robotLength, robotWidth) * 0.6);
        const u = UNITS[units];
        const local = toLog({ x: fx, y: fy, rot: 0 });
        const lines = hit
          ? [`${shortName(hit.sig.id)} · ${FIELD_TYPES.find((t) => t.id === hit.type)?.label}`, poseText(toLog(hit.pose), units)]
          : [`x ${(local.x * u.k).toFixed(2)} ${u.unit}  y ${(local.y * u.k).toFixed(2)} ${u.unit}`];
        drawTip(ctx, theme, at[0], at[1], lines, w, h);
      }
    },
    (s) => [s.log, viewTime(s)],
    [pane, paths, heatmaps, histories, field, image, robotLength, robotWidth, trail, orientation, system, camera, units],
  );

  const turnNow = () => {
    const r = canvas.current?.getBoundingClientRect();
    return resolveOrientation(orientation, field, r?.width ?? 2, r?.height ?? 1);
  };
  const resetView = () => {
    view.current = null;
    setZoomed(false);
    redraw();
  };

  return (
    <div className="st-graph st-field2d">
      <div className="st-field-bar">
        <FieldSources pane={pane} />
        <div className="st-field-tools">
          <select aria-label="Field image" title={field.name} value={field.id} onChange={(e) => set(fieldChoice(e.target.value))}>
            {FIELD_IMAGES.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
          <button
            className="st-icon-btn st-tool-secondary"
            aria-label="Rotate field"
            title={`Rotate field (now: ${ORIENTATIONS.find((o) => o.id === turnNow())?.label.toLowerCase()})`}
            onClick={() => set({ orientation: NEXT[turnNow()] })}
          >
            <RotateCw size={15} />
          </button>
          {pane.signals.some((x) => typeOf(pane, x) === "robot") && (
            <button
              className={`st-icon-btn st-tool-secondary ${follow ? "is-on" : ""}`}
              aria-label="Follow robot"
              aria-pressed={follow}
              title={follow ? `Camera: ${FIELD_CAMERAS.find((c) => c.id === camera)?.label.toLowerCase()} (click to unlock)` : "Follow robot"}
              onClick={() => {
                setZoomed(false);
                set({ follow: follow ? false : true });
              }}
            >
              <Crosshair size={15} />
            </button>
          )}
          {zoomed && !follow && (
            <button className="st-icon-btn" aria-label="Reset view" title="Reset view" onClick={resetView}>
              <Maximize size={14} />
            </button>
          )}
        </div>
      </div>
      <div className="st-graph-plot">
        <canvas
          ref={canvas}
          className="st-canvas is-grab"
          aria-label={`${pane.title ?? "2D field"} view`}
          onWheel={(e) => {
            const r = canvas.current!.getBoundingClientRect();
            const { inv, v } = transform(r.width, r.height);
            const [mx, my] = inv(e.clientX - r.left, e.clientY - r.top);
            const zoom = Math.min(20, Math.max(0.5, v.zoom * Math.exp(-e.deltaY * 0.002)));
            const k = v.zoom / zoom;
            view.current = { zoom, cx: mx + (v.cx - mx) * k, cy: my + (v.cy - my) * k };
            setZoomed(true);
            redraw();
          }}
          onPointerDown={(e) => {
            const r = canvas.current!.getBoundingClientRect();
            const { v } = transform(r.width, r.height);
            (e.target as Element).setPointerCapture?.(e.pointerId);
            drag.current = { x: e.clientX, y: e.clientY, at: [e.clientX - r.left, e.clientY - r.top], view: { ...v }, moved: false };
          }}
          onPointerMove={(e) => {
            const r = canvas.current!.getBoundingClientRect();
            hover.current = [e.clientX - r.left, e.clientY - r.top];
            const d = drag.current;
            if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 2) {
              view.current = d.view;
              const { inv } = transform(r.width, r.height);
              const [x0, y0] = inv(d.at[0], d.at[1]);
              const [x1, y1] = inv(e.clientX - r.left, e.clientY - r.top);
              view.current = { zoom: d.view.zoom, cx: d.view.cx + x0 - x1, cy: d.view.cy + y0 - y1 };
              d.moved = true;
              if (!zoomed) setZoomed(true);
            }
            redraw();
          }}
          onPointerUp={() => (drag.current = null)}
          onPointerLeave={() => {
            hover.current = null;
            redraw();
          }}
          onDoubleClick={resetView}
        />
      </div>
      {!pane.signals.length && <AssignFooter text="Drop a pose here or choose a signal" groups={POSE_GROUPS} pick={(id) => addFieldSource(pane.id, id)} />}
    </div>
  );
}

/**
 * Each source in the pane, as AdvantageScope lists them: its color, name, what it is drawn as (one
 * click to change), and its options. The 3D field (`dim` "3d") offers its own types too.
 */
export function FieldSources({ pane, dim = "2d", sourceMenu }: { pane: Pane; dim?: FieldDim; sourceMenu?: (sig: PaneSignal, type: FieldType) => MenuItem[] }) {
  const log = useStudio((s) => s.log);
  const update = (f: (p: Pane) => Pane) => useStudio.getState().updatePane(pane.id, f);
  const piece = seasonFor(pane).gamePiece;
  const typeFn = (sig: PaneSignal) => (dim === "3d" ? type3d(pane, sig, log ?? undefined, piece) : typeOf(pane, sig));
  const parentOf = parents(pane, typeFn);
  if (!pane.signals.length) return <div className="st-src-list" role="list" aria-label="Field sources" />;
  return (
    <div className="st-src-list" role="list" aria-label="Field sources">
      {pane.signals.map((sig) => {
        const type = typeFn(sig);
        const opts = objectOptions(pane, sig);
        const name = shortName(sig.id);
        const s = log?.signal(sig.id);
        const allowed = typesFor(s?.type, s?.kind, dim, !!log && dim === "3d" && isMechanism(log, sig.id));
        const choices = allowed.includes(type) ? allowed : [type, ...allowed];
        const child = CHILD_TYPES.includes(type);
        const robotColor = type === "robot" && opts.alliance;
        // A Mechanism2d is a folder of signals, not one signal.
        const missing = !!log && !s && !(dim === "3d" && isMechanism(log, sig.id));
        const find = (p: Pane) => p.signals.find((x) => x.id === sig.id && x.role === sig.role) ?? sig;
        const patch = (o: FieldObjectOptions) => update((p) => withOptions(p, find(p), o));
        const remove = () => update((p) => ({ ...p, signals: p.signals.filter((x) => x !== find(p)) }));
        const setHidden = () => update((p) => ({ ...p, signals: p.signals.map((x) => (x === find(p) ? { ...x, hidden: !x.hidden } : x)) }));
        // One dropdown per source: what it is drawn as, its options, visibility and color.
        const menu: MenuItem[] = [
          { heading: "Show as" },
          ...choices.map((t) => ({ label: typeLabel(t, dim), radio: true, checked: t === type, run: () => update((p) => withType(p, find(p), t, dim === "3d")) })),
          ...(() => {
            const options = [...typeOptions(type, opts, patch, !!s?.type && !/\[\]$/.test(s.type), dim), ...(sourceMenu?.(sig, type) ?? [])];
            return options.length ? [{ separator: true } as const, { heading: "Options" }, ...options] : [];
          })(),
          { separator: true },
          { label: sig.hidden ? "Show" : "Hide", run: setHidden },
          { separator: true },
          { heading: "Color" },
          ...(type === "robot" ? [{ label: "Alliance color (red or blue)", checked: !!opts.alliance, run: () => patch({ alliance: true }) }] : []),
          ...PALETTE.slice(0, 8).map((c) => ({
            label: "Color",
            swatch: c,
            checked: !robotColor && sig.color === c,
            run: () => update((p) => withOptions({ ...p, signals: p.signals.map((x) => (x === find(p) ? { ...x, color: c } : x)) }, { ...find(p), color: c }, { alliance: false })),
          })),
          ...relatedPaneItems(log, pane, sig),
          { separator: true },
          { label: "Reveal in Signals", run: () => revealSignal(sig.id) },
          { label: "Remove", danger: true, run: remove },
        ];
        const parent = parentOf.get(sig);
        return (
          <div
            key={`${sig.id}:${sig.role ?? ""}`}
            role="listitem"
            aria-label={`${name}, ${typeLabel(type, dim)}${sig.hidden ? ", hidden" : ""}`}
            data-type={type}
            className={`st-src ${child ? "is-child" : ""} ${sig.hidden ? "is-hidden" : ""} ${missing ? "is-missing" : ""}`}
          >
            {child && (
              <span className="st-src-link" aria-hidden="true">
                ↳
              </span>
            )}
            <button
              type="button"
              className="st-src-main"
              aria-label={`${name} options`}
              aria-haspopup="menu"
              title={`${sig.id}${parent ? `\nAttached to ${shortName(parent.id)}` : child ? "\nAdd a robot above it to attach it" : ""}\nShown as ${typeLabel(type, dim).toLowerCase()}. Click for type, options, visibility and color.`}
              onClick={(e) => openMenuAt(e.currentTarget, menu)}
              onContextMenu={(e) => {
                e.preventDefault();
                openMenu(e.clientX, e.clientY, menu);
              }}
            >
              <i className="st-src-color" aria-hidden style={{ background: robotColor ? "linear-gradient(90deg, var(--red-alliance, #cf3434) 50%, var(--blue-alliance, #2d56d6) 50%)" : (sig.color ?? "var(--mx-accent)") }} />
              <span className="st-src-name">{name}</span>
              {pane.signals.length > 1 || type !== "robot" ? <span className="st-src-type">{typeLabel(type, dim)}</span> : null}
              {sig.hidden && <EyeOff size={12} aria-hidden />}
              <ChevronDown size={13} aria-hidden className="st-src-chevron" />
            </button>
            <button type="button" className="st-src-x" aria-label={`Remove ${name}`} title={`Remove ${name} from this field`} onClick={remove}>
              <X size={12} aria-hidden />
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** The options AdvantageScope gives each kind of source. */
function typeOptions(type: FieldType, o: FieldObjectOptions, patch: (o: FieldObjectOptions) => void, single: boolean, dim: FieldDim = "2d"): MenuItem[] {
  switch (type) {
    case "ghost":
      return [{ label: "Fade out when it stops updating", checked: !!o.fade, run: () => patch({ fade: !o.fade }) }];
    case "trajectory":
      return [
        { label: "Bold line", checked: !!o.bold, run: () => patch({ bold: !o.bold }) },
        ...(single
          ? [
              { label: "Path over the visible time range", checked: o.window !== "full", run: () => patch({ window: "visible" }) },
              { label: "Path over the whole log", checked: o.window === "full", run: () => patch({ window: "full" }) },
            ]
          : []),
      ];
    case "vision":
      return [{ label: "Bold lines", checked: !!o.bold, run: () => patch({ bold: !o.bold }) }];
    case "heatmap":
      return HEAT_RANGES.map((r) => ({ label: r.label, checked: (o.range ?? "enabled") === r.id, run: () => patch({ range: r.id }) }));
    case "arrow":
      return (["front", "center", "back"] as const).map((p) => ({ label: `Pose at the ${dim === "3d" ? "cone" : "arrow"}'s ${p}`, checked: (o.position ?? "center") === p, run: () => patch({ position: p }) }));
    case "mechanism":
      return [
        { label: "Side view (XZ plane)", checked: o.plane !== "yz", run: () => patch({ plane: "xz" }) },
        { label: "Front view (YZ plane)", checked: o.plane === "yz", run: () => patch({ plane: "yz" }) },
      ];
    case "aprilTag":
      return APRILTAG_VARIANTS.map((v) => ({ label: v.label, checked: (o.variant ?? APRILTAG_VARIANTS[0].id) === v.id, run: () => patch({ variant: v.id }) }));
    case "camera":
      // The lens matters where the camera is looked through.
      if (dim === "2d") return [];
      return [
        { label: "Field of view: the robot model's", checked: o.fov === undefined, run: () => patch({ fov: undefined }) },
        ...CAMERA_FOVS.map((fov) => ({ label: `Field of view: ${fov}° across`, checked: o.fov === fov, run: () => patch({ fov }) })),
        { separator: true },
        { label: "Picture: the robot model's", checked: o.aspect === undefined, run: () => patch({ aspect: undefined }) },
        ...CAMERA_ASPECTS.map((a) => ({ label: `Picture: ${a.label}`, checked: o.aspect === a.id, run: () => patch({ aspect: a.id }) })),
      ];
    case "swerve":
      return SWERVE_ORDERS.map((r) => ({ label: `Modules ${r.label}`, checked: (o.order ?? SWERVE_ORDERS[0].id) === r.id, run: () => patch({ order: r.id }) }));
    case "rotation":
      return [
        { label: "Numbers are radians", checked: !o.degrees, run: () => patch({ degrees: false }) },
        { label: "Numbers are degrees", checked: !!o.degrees, run: () => patch({ degrees: true }) },
      ];
    default:
      return [];
  }
}

/** Picking a field image also picks its season, so the 3D field shows the same game. */
const fieldChoice = (id: string): Record<string, string | number> => {
  const year = FIELD_IMAGES.find((f) => f.id === id)?.year;
  return year && SEASONS.some((s) => s.year === year) ? { field: id, season: year } : { field: id };
};
/** A heading in whole degrees, in (-180, 180]. */
const degrees = (rot: number) => {
  const d = Math.round((((rot * 180) / Math.PI) % 360 + 360) % 360);
  return d > 180 ? d - 360 : d;
};
const poseText = (p: Pose2, units: Units = "m") => {
  const u = UNITS[units];
  return `x ${(p.x * u.k).toFixed(2)} ${u.unit}  y ${(p.y * u.k).toFixed(2)} ${u.unit}  ${degrees(p.rot)}°`;
};

function drawFieldImage(
  ctx: CanvasRenderingContext2D,
  f: FieldImage,
  image: HTMLImageElement | null,
  m: DOMMatrix,
  theme: Theme,
  px: (x: number, y: number) => [number, number],
  length: number,
  width: number,
) {
  if (image) {
    // Image pixels (of the original size) to the blue-wall field frame: blue wall on the right, y down the image.
    const ppx = (f.bottomRight[0] - f.topLeft[0]) / length,
      ppy = (f.bottomRight[1] - f.topLeft[1]) / width;
    const toField = new DOMMatrix([-1 / ppx, 0, 0, 1 / ppy, length + f.topLeft[0] / ppx, -f.topLeft[1] / ppy]);
    const t = m.multiply(toField);
    ctx.save();
    ctx.transform(t.a, t.b, t.c, t.d, t.e, t.f);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, f.size[0], f.size[1]);
    ctx.restore();
    return;
  }
  // Until the image has loaded: the field's outline and center line.
  const corners = [px(0, 0), px(length, 0), px(length, width), px(0, width)];
  ctx.fillStyle = theme.canvas;
  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 2;
  ctx.beginPath();
  corners.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(...px(length / 2, 0));
  ctx.lineTo(...px(length / 2, width));
  ctx.stroke();
}

/** A point on a robot at `p`: `fx` forward, `fy` to its left, meters. */
const onRobot = (p: Pose2, px: (x: number, y: number) => [number, number]) => (fx: number, fy: number) =>
  px(p.x + fx * Math.cos(p.rot) - fy * Math.sin(p.rot), p.y + fx * Math.sin(p.rot) + fy * Math.cos(p.rot));

/** A robot as AdvantageScope draws it: dark frame, bumpers in its color, a white arrow to its front. A ghost is see-through. */
function drawRobot(ctx: CanvasRenderingContext2D, p: Pose2, length: number, width: number, color: string, px: (x: number, y: number) => [number, number], ppm: number, ghost: boolean, fade = 1) {
  const at = onRobot(p, px);
  const l = length / 2,
    w = width / 2;
  const corners = [at(l, w), at(l, -w), at(-l, -w), at(-l, w)];
  ctx.beginPath();
  corners.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fillStyle = ghost ? color : "#222";
  ctx.globalAlpha = (ghost ? 0.2 : 0.92) * fade;
  ctx.fill();
  ctx.globalAlpha = (ghost ? 0.75 : 1) * fade;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2, 0.076 * ppm);
  ctx.stroke();
  ctx.strokeStyle = ghost ? color : "#fff";
  ctx.lineWidth = Math.max(1.5, 0.038 * ppm);
  const s = Math.min(length, width);
  ctx.beginPath();
  ctx.moveTo(...at(-0.3 * s, 0));
  ctx.lineTo(...at(0.3 * s, 0));
  ctx.lineTo(...at(0.15 * s, 0.15 * s));
  ctx.moveTo(...at(0.3 * s, 0));
  ctx.lineTo(...at(0.15 * s, -0.15 * s));
  ctx.stroke();
  ctx.globalAlpha = 1;
}

/** An arrow at a pose, with a crossbar where the pose is (AdvantageScope's arrow object). */
function drawArrow(ctx: CanvasRenderingContext2D, p: Pose2, size: number, position: "front" | "center" | "back", color: string, px: (x: number, y: number) => [number, number], ppm: number) {
  const at = onRobot(p, px);
  const i = ["front", "center", "back"].indexOf(position);
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2.5, 0.06 * ppm);
  ctx.beginPath();
  ctx.moveTo(...at(size * (-0.6 + 0.3 * i), 0));
  ctx.lineTo(...at(size * 0.3 * i, 0));
  ctx.lineTo(...at(size * (-0.15 + 0.3 * i), size * 0.15));
  ctx.moveTo(...at(size * 0.3 * i, 0));
  ctx.lineTo(...at(size * (-0.15 + 0.3 * i), -size * 0.15));
  ctx.moveTo(...at(0, size * (i === 0 ? 0.15 : 0.1)));
  ctx.lineTo(...at(0, -size * (i === 0 ? 0.15 : 0.1)));
  ctx.stroke();
}

/** A camera at a pose: its lens hood in front, its body behind in its color. At least 14 px long, however far the field is zoomed out. */
function drawCamera(ctx: CanvasRenderingContext2D, p: Pose2, color: string, px: (x: number, y: number) => [number, number], ppm: number) {
  const at = onRobot(p, px);
  const unit = Math.max(0.0254 * 2, 14 / 2.9 / ppm); // meters per unit of the shape below
  const shape = (points: [number, number][], fill: string, stroke: string) => {
    ctx.fillStyle = fill;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = Math.max(1.25, 0.4 * unit * ppm);
    ctx.beginPath();
    points.forEach(([x, y], i) => (i ? ctx.lineTo(...at(x * unit, y * unit)) : ctx.moveTo(...at(x * unit, y * unit))));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  };
  shape([[-1.4, 0.8], [0, 1.4], [0, -1.4], [-1.4, -0.8]], "#222", "#fff");
  shape([[-1.4, 1.6], [-2.9, 1.6], [-2.9, -1.6], [-1.4, -1.6]], color, "#222");
}

const CORNERS: Record<string, [number, number]> = { FL: [1, 1], FR: [1, -1], BL: [-1, 1], BR: [-1, -1] };
/** Each swerve module's speed as an arrow from its corner of the robot (5 m/s spans 0.9 m). */
function drawModules(
  ctx: CanvasRenderingContext2D,
  p: Pose2,
  length: number,
  width: number,
  states: ModuleState[],
  order: string,
  color: string,
  px: (x: number, y: number) => [number, number],
  ppm: number,
) {
  const corners = order.split(",").map((c) => CORNERS[c.trim()] ?? [0, 0]);
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2, 0.04 * ppm);
  states.slice(0, corners.length).forEach((m, i) => {
    let speed = m.speed,
      angle = m.angle;
    if (Math.abs(speed) < 0.05 && !m.angleOnly) return;
    if (speed < 0) {
      speed = -speed;
      angle += Math.PI;
    }
    const base: Pose2 = {
      x: p.x + (corners[i][0] * length * Math.cos(p.rot)) / 2 - (corners[i][1] * width * Math.sin(p.rot)) / 2,
      y: p.y + (corners[i][0] * length * Math.sin(p.rot)) / 2 + (corners[i][1] * width * Math.cos(p.rot)) / 2,
      rot: p.rot + angle,
    };
    const at = onRobot(base, px);
    if (m.angleOnly) {
      // A module position: the wheel's direction, the same length at any speed, no arrowhead.
      ctx.beginPath();
      ctx.moveTo(...at(-0.1, 0));
      ctx.lineTo(...at(0.1, 0));
      ctx.stroke();
      return;
    }
    const len = (speed / 5) * 0.9,
      head = Math.min(0.1, len * 0.4);
    ctx.beginPath();
    ctx.moveTo(...at(0, 0));
    ctx.lineTo(...at(len, 0));
    ctx.moveTo(...at(len - head, head));
    ctx.lineTo(...at(len, 0));
    ctx.lineTo(...at(len - head, -head));
    ctx.stroke();
  });
}

/** A small label next to the pointer. */
export function drawTip(ctx: CanvasRenderingContext2D, theme: Theme, x: number, y: number, lines: string[], w: number, h: number) {
  ctx.font = `11px ${theme.mono}`;
  const tw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 14;
  const th = lines.length * 15 + 8;
  const bx = Math.min(w - tw - 4, x + 14),
    by = Math.min(h - th - 4, y + 14);
  ctx.fillStyle = theme.panel;
  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 1;
  ctx.globalAlpha = 0.95;
  ctx.beginPath();
  ctx.roundRect(bx, by, tw, th, 6);
  ctx.fill();
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.fillStyle = theme.text;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  lines.forEach((l, i) => ctx.fillText(l, bx + 7, by + 5 + i * 15));
}

/** The 2D field's part of the pane menu: field, rotation, origin, robot size, trail, units and follow, each list opening at `at`. */
export function field2dMenu(pane: Pane, at: [number, number]): MenuItem[] {
  const update = (options: Record<string, string | number | boolean>) => useStudio.getState().updatePane(pane.id, (p) => ({ ...p, options: { ...p.options, ...options } }));
  const field = fieldImageFor(pane.options);
  const orientation = (pane.options?.orientation as Orientation | undefined) ?? "auto";
  const camera = fieldCameraOf(pane);
  const trail = Number(pane.options?.trail ?? 3);
  const units: Units = (pane.options?.units as Units | undefined) ?? "m";
  const size = robotSizeFor(pane.options);
  const sub = (items: MenuItem[]) => () => openMenu(at[0], at[1], items);
  return [
    { label: `Field: ${field.name}`, hint: "›", run: sub(FIELD_IMAGES.map((f) => ({ label: f.name, checked: f.id === field.id, run: () => update(fieldChoice(f.id)) }))) },
    {
      label: `Rotation: ${ORIENTATIONS.find((o) => o.id === orientation)?.label}`,
      hint: "›",
      run: sub(ORIENTATIONS.map((o) => ({ label: o.label, checked: o.id === orientation, run: () => update({ orientation: o.id }) }))),
    },
    coordinateMenuItem(pane, sub),
    { label: `Robot size: ${size.label}`, hint: "›", run: sub(robotSizes().map((s) => ({ label: s.label, checked: s.id === size.id, run: () => update({ robotSize: s.id }) }))) },
    {
      label: `Trail: ${trail ? `${trail} s` : "off"}`,
      hint: "›",
      run: sub([0, 1, 3, 10, 30].map((t) => ({ label: t ? `${t} s` : "No trail", checked: t === trail, run: () => update({ trail: t }) }))),
    },
    { label: `Units: ${UNITS[units].label}`, hint: "›", run: sub((Object.keys(UNITS) as Units[]).map((u) => ({ label: UNITS[u].label, checked: u === units, run: () => update({ units: u }) }))) },
    {
      label: `Camera: ${FIELD_CAMERAS.find((c) => c.id === camera)?.label}`,
      hint: "›",
      run: sub(FIELD_CAMERAS.map((c) => ({ label: c.label, checked: c.id === camera, run: () => update({ follow: followValue(c.id) }) }))),
    },
  ];
}

export const fieldRoleFor = (type: string | undefined): PaneSignal["role"] => (type?.endsWith("[]") && type !== "double[]" ? "trajectory" : "robot");
