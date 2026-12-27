import type { PointerEvent } from "react";

/** Two fingers on a time axis: the time each one touched stays under it, so spreading them zooms in, closing them
 * zooms out and moving both pans. */
export class Pinch {
  private fingers = new Map<number, { x: number; t: number }>();
  /** From the second finger down until every finger is up, so lifting one doesn't also click or drag. */
  active = false;

  /** A finger down at `x` (a fraction of the axis) over time `t`; true once it makes a pinch. */
  down(e: PointerEvent, x: number, t: number): boolean {
    if (e.pointerType !== "touch") return false;
    if (this.fingers.size < 2) this.fingers.set(e.pointerId, { x, t });
    if (this.fingers.size === 2) this.active = true;
    return this.active;
  }

  /** The range the axis should show with the finger now at `x`, or null when it is no pinch. */
  move(e: PointerEvent, x: number): [number, number] | null {
    const f = this.fingers.get(e.pointerId);
    if (f) f.x = x;
    if (!this.active || this.fingers.size < 2) return null;
    const [a, b] = [...this.fingers.values()];
    const span = (b.t - a.t) / (b.x - a.x);
    if (!Number.isFinite(span) || span <= 0) return null;
    return [a.t - a.x * span, a.t + (1 - a.x) * span];
  }

  /** A finger lifted (or its touch was taken over); true when it was part of a pinch. */
  up(e: PointerEvent): boolean {
    this.fingers.delete(e.pointerId);
    const was = this.active;
    if (!this.fingers.size) this.active = false;
    return was;
  }
}
