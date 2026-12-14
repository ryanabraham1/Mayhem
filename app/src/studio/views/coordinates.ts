// Where a log's poses put (0, 0), and how they map into the frame Studio draws every field in: WPILib's
// blue-wall frame (metres, origin at the blue alliance's right corner, x down the field). The same
// conversions as AdvantageScope's convertFromCoordinateSystem (src/shared/geometry.ts), which goes to
// its own field-centre frame instead.
import type { Pane } from "../core/layout.ts";
import type { CoordinatePref } from "../prefs";

/** A field's own convention, or one a person picked. "wall-red" is only a pane's own (older) choice. */
export type CoordinateSystem = "wall-blue" | "wall-red" | "wall-alliance" | "center-red" | "center-rotated";

/** The log frame to the blue-wall frame: turn by `turn` about z, then shift by (tx, ty). */
export interface Frame {
  turn: number;
  tx: number;
  ty: number;
}
export const IDENTITY: Frame = { turn: 0, tx: 0, ty: 0 };

/** The frame poses in `system` are in, on a field `length` by `width`; `red`: the robot is on the red alliance now. */
export function frameOf(system: CoordinateSystem, red: boolean, length: number, width: number): Frame {
  if (system === "center-red") return { turn: Math.PI, tx: length / 2, ty: width / 2 };
  if (system === "center-rotated") return { turn: Math.PI / 2, tx: length / 2, ty: width / 2 };
  if (system === "wall-red" || (system === "wall-alliance" && red)) return { turn: Math.PI, tx: length, ty: width };
  return IDENTITY;
}

export interface Pose2 {
  x: number;
  y: number;
  rot: number;
}
/** A pose in the log's frame, in the blue-wall frame. */
export function toBlue<P extends Pose2>(p: P, f: Frame): P {
  if (f === IDENTITY || (!f.turn && !f.tx && !f.ty)) return p;
  const c = Math.cos(f.turn),
    s = Math.sin(f.turn);
  return { ...p, x: c * p.x - s * p.y + f.tx, y: s * p.x + c * p.y + f.ty, rot: p.rot + f.turn };
}
/** A blue-wall pose back in the log's frame. */
export function fromBlue<P extends Pose2>(p: P, f: Frame): P {
  const c = Math.cos(f.turn),
    s = Math.sin(f.turn);
  const dx = p.x - f.tx,
    dy = p.y - f.ty;
  return { ...p, x: c * dx + s * dy, y: -s * dx + c * dy, rot: p.rot - f.turn };
}

/**
 * The system a pane reads poses in: the pane's own origin (chosen before the preference existed) wins,
 * then the Studio preference, then (automatic) the field's own convention.
 */
export function systemFor(pane: Pane, pref: CoordinatePref, field: CoordinateSystem): CoordinateSystem {
  const own = pane.options?.origin;
  if (own === "wall-blue" || own === "wall-red" || own === "wall-alliance" || own === "center-red" || own === "center-rotated") return own;
  return pref === "automatic" ? field : pref;
}

/** A 3D pose (quaternion w, x, y, z) in the log's frame, in the blue-wall frame: turned about z, then shifted. */
export function toBlue3<P extends { x: number; y: number; z: number; q: [number, number, number, number] }>(p: P, f: Frame): P {
  if (!f.turn && !f.tx && !f.ty) return p;
  const c = Math.cos(f.turn),
    s = Math.sin(f.turn);
  const cw = Math.cos(f.turn / 2),
    sz = Math.sin(f.turn / 2);
  const [w, x, y, z] = p.q;
  return { ...p, x: c * p.x - s * p.y + f.tx, y: s * p.x + c * p.y + f.ty, q: [cw * w - sz * z, cw * x - sz * y, cw * y + sz * x, cw * z + sz * w] };
}

const SYSTEMS: CoordinateSystem[] = ["wall-blue", "wall-alliance", "center-red", "center-rotated"];
/**
 * A 3D field asset's own convention: its config's `coordinateSystem`, else the one its season used
 * (the robot's alliance wall in 2022, the blue wall since).
 */
export function fieldSystemOf(config: { coordinateSystem?: string }, name: string): CoordinateSystem {
  const own = SYSTEMS.find((s) => s === config.coordinateSystem);
  return own ?? (/2022/.test(name) ? "wall-alliance" : "wall-blue");
}
