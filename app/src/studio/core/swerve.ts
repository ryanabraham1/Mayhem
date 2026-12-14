/** The swerve view's settings, as AdvantageScope's swerve tab has them (SwerveController, SwerveRenderer). */
import type { ModuleState } from "./geometry.ts";

/** AdvantageScope's module arrangements: for each corner FL, FR, BL, BR, which of the signal's modules is drawn there. */
export const SWERVE_ARRANGEMENTS = ["0,1,2,3", "1,0,3,2", "0,1,3,2", "0,3,1,2", "3,0,2,1", "1,0,2,3"] as const;

/** A signal's four modules in corner order (FL, FR, BL, BR); other counts are left as they are. */
export function arrangeModules(modules: ModuleState[], arrangement = "0,1,2,3"): ModuleState[] {
  if (modules.length !== 4) return modules;
  const order = arrangement.split(",").map(Number);
  if (order.length !== 4 || order.some((i) => !(i >= 0 && i < 4))) return modules;
  return order.map((source) => modules[source]);
}

/** Corner names in arrangement order, e.g. "0,3,1,2" → "FL=0 FR=3 BL=1 BR=2". */
export const describeArrangement = (arrangement: string) =>
  arrangement
    .split(",")
    .map((source, i) => `${["FL", "FR", "BL", "BR"][i]}=${source}`)
    .join(" ");

/** The frame drawn in a box of `size`: length (front to back, screen up) and width, from the robot's size in metres. */
export function frameBox(sizeX: number, sizeY: number, size: number): { length: number; width: number } {
  const aspect = sizeY > 0 && sizeX > 0 ? sizeY / sizeX : 1;
  return { length: size / Math.max(aspect, 1), width: size * Math.min(aspect, 1) };
}

/** Vector length as a fraction of full scale: speed over max speed, clamped to ±1 as AdvantageScope does. */
export const normalizedSpeed = (speed: number, maxSpeed: number) => Math.max(-1, Math.min(1, speed / (maxSpeed > 0 ? maxSpeed : 1)));
