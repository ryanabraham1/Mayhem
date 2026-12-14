import type { Pane } from "../core/layout.ts";

/** AdvantageScope's camera modes: orbit the field, orbit the robot, a driver station, or a camera fixed to the robot. */
export type CameraMode = "orbit" | "follow" | "ds" | "fixed";
export const CAMERAS: { id: CameraMode; label: string; title: string }[] = [
  { id: "orbit", label: "Field", title: "Move anywhere: drag to turn, right-drag to pan, scroll to zoom, W A S D to fly (Q/E down/up, Shift faster)." },
  { id: "follow", label: "Robot", title: "Orbit the robot: the camera moves and turns with it" },
  { id: "ds", label: "Driver station", title: "From behind a driver station, at a driver's eye height" },
  { id: "fixed", label: "Robot camera", title: "Through a camera on the robot (from the robot model's config, or a camera override pose)" },
];
export const cameraOf = (pane: Pane): CameraMode => {
  const c = pane.options?.camera;
  return c === "follow" || c === "fixed" ? c : c === "ds" || c === "blue" || c === "red" ? "ds" : "orbit";
};
/** The orbit cameras' vertical field of view in degrees (AdvantageScope's "Set FOV"), 50 by default. */
export const FOV_CHOICES = [30, 40, 50, 60, 75, 90, 110];
export const DEFAULT_FOV = 50;
/** AdvantageScope's "Set FOV…" accepts any whole-degree value in this range. */
export const FOV_MIN = 10;
export const FOV_MAX = 160;
export const fovOf = (pane: Pane) => {
  const f = Number(pane.options?.fov);
  return Number.isFinite(f) && f >= FOV_MIN && f <= FOV_MAX ? f : DEFAULT_FOV;
};
