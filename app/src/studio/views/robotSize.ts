/** The robot's size on the 2D and 3D fields, from a field pane's `robotSize` option. One meaning for both:
 * "project" (the open Mayhem project's robot), "30" / "27" / "24" (AdvantageScope's sizes, inches), or a
 * number of meters (as agents set it). */
import { PROJECT_KEY } from "../../suite/storage.ts";

const INCHES = 0.0254;

export interface RobotSize {
  id: string;
  label: string;
  /** Meters: length along the robot's heading, then width. */
  size: [number, number];
}

/** The robot's bumper size from the open Mayhem project, meters (length along its heading, width), if there is one. */
function projectRobot(): [number, number] | null {
  try {
    const robot = (JSON.parse(localStorage.getItem(PROJECT_KEY) ?? "null") as { robot?: { length?: unknown; width?: unknown } } | null)?.robot;
    return typeof robot?.length === "number" && typeof robot.width === "number" && robot.length > 0 && robot.width > 0 ? [robot.length, robot.width] : null;
  } catch {
    return null;
  }
}

/** Robot size choices: the project's robot, then AdvantageScope's large, medium and small (30, 27, 24 in). */
export function robotSizes(): RobotSize[] {
  const project = projectRobot();
  return [
    ...(project ? [{ id: "project", label: `This project's robot (${project[0].toFixed(2)} × ${project[1].toFixed(2)} m)`, size: project }] : []),
    { id: "30", label: "30 in (large)", size: [30 * INCHES, 30 * INCHES] },
    { id: "27", label: "27 in (medium)", size: [27 * INCHES, 27 * INCHES] },
    { id: "24", label: "24 in (small)", size: [24 * INCHES, 24 * INCHES] },
  ];
}

/** The size a pane's `robotSize` option means (the first choice when it is unset or unknown). */
export function robotSizeFor(options: Record<string, unknown> | undefined): RobotSize {
  const sizes = robotSizes();
  const raw = options?.robotSize;
  const chosen = raw === undefined ? undefined : sizes.find((s) => s.id === String(raw));
  if (chosen) return chosen;
  const meters = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  if (Number.isFinite(meters) && meters >= 0.2 && meters <= 3) return { id: String(raw), label: `${meters} m`, size: [meters, meters] };
  return sizes[0];
}
