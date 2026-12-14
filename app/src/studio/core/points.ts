/** The points view's model, as AdvantageScope's points tab (PointsController, PointsRenderer): sets of 2D
 * points from Translation2d[] / TargetCorner[] / pose signals, or from split x and y number arrays, placed
 * on a camera-sized area with a chosen axis orientation and origin. */
import { poses2 } from "./geometry.ts";
import type { LogData } from "./source.ts";
import type { PaneSignal } from "./layout.ts";

export type PointShape = "plus" | "cross" | "circle";
export type PointSize = "small" | "medium" | "large";
export type Orientation = "xr,yd" | "xr,yu" | "xu,yl";
export type Origin = "ul" | "ur" | "ll" | "lr" | "c";

export const ORIENTATIONS: { value: Orientation; label: string }[] = [
  { value: "xr,yd", label: "x right, y down" },
  { value: "xr,yu", label: "x right, y up" },
  { value: "xu,yl", label: "x up, y left" },
];
export const ORIGINS: { value: Origin; label: string }[] = [
  { value: "ul", label: "Upper left" },
  { value: "ur", label: "Upper right" },
  { value: "ll", label: "Lower left" },
  { value: "lr", label: "Lower right" },
  { value: "c", label: "Center" },
];
/** Marker radius in px at each size (AdvantageScope draws them at ¼, ½ and full template size). */
export const POINT_RADIUS: Record<PointSize, number> = { small: 3, medium: 6, large: 12 };

export interface PointSet {
  signal: PaneSignal;
  points: [number, number][];
  shape: PointShape;
  size: PointSize;
  groupSize: number;
}

const shapeOf = (v: unknown): PointShape => (v === "cross" || v === "circle" ? v : "plus");
const sizeOf = (v: unknown): PointSize => (v === "small" || v === "large" ? v : "medium");

/** A number array holding one coordinate (component x or y). */
export const isSplit = (sig: PaneSignal) => sig.options?.component === "x" || sig.options?.component === "y";

/**
 * The point sets at a time. A split signal starts a set (the other coordinate 0) and the split signals right
 * after it with the other component fill that coordinate in, as AdvantageScope's split sources and children do.
 */
export function pointSets(log: LogData, signals: PaneSignal[], time: number): PointSet[] {
  const sets: PointSet[] = [];
  const shown = signals.filter((s) => !s.hidden);
  for (let i = 0; i < shown.length; i++) {
    const sig = shown[i];
    const base = { signal: sig, shape: shapeOf(sig.options?.shape), size: sizeOf(sig.options?.size), groupSize: Math.max(0, Math.round(Number(sig.options?.groupSize ?? 0))) };
    if (!isSplit(sig)) {
      sets.push({ ...base, points: poses2(log.valueAt(sig.id, time), log.signal(sig.id)?.type).map((p) => [p.x, p.y]) });
      continue;
    }
    const values = numbers(log.valueAt(sig.id, time));
    const first = sig.options!.component;
    const points: [number, number][] = values.map((v) => (first === "x" ? [v, 0] : [0, v]));
    while (i + 1 < shown.length && isSplit(shown[i + 1]) && shown[i + 1].options!.component !== first) {
      const child = shown[++i];
      const axis = child.options!.component === "x" ? 0 : 1;
      numbers(log.valueAt(child.id, time)).forEach((v, k) => k < points.length && (points[k][axis] = v));
    }
    sets.push({ ...base, points });
  }
  return sets;
}

function numbers(value: unknown): number[] {
  if (Array.isArray(value)) return value.filter((v): v is number => typeof v === "number");
  return typeof value === "number" ? [value] : [];
}

/** A point in screen terms (x right, y down) of a `width`×`height` area, from its value: AdvantageScope's
 * orientation then origin. */
export function placePoint([x, y]: [number, number], orientation: Orientation, origin: Origin, width: number, height: number): [number, number] {
  let p: [number, number] = orientation === "xr,yu" ? [x, -y] : orientation === "xu,yl" ? [-y, -x] : [x, y];
  if (origin === "ur") p = [p[0] + width, p[1]];
  else if (origin === "ll") p = [p[0], p[1] + height];
  else if (origin === "lr") p = [p[0] + width, p[1] + height];
  else if (origin === "c") p = [p[0] + width / 2, p[1] + height / 2];
  return p;
}

export const inside = ([x, y]: [number, number], width: number, height: number) => x >= 0 && x <= width && y >= 0 && y <= height;

/** The color of the point at `index`: groups of `groupSize` share one palette color; without groups, the signal's. */
export const pointColor = (index: number, groupSize: number, palette: readonly string[], own: string) => (groupSize >= 1 ? palette[Math.floor(index / groupSize) % palette.length] : own);
