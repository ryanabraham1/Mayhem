// 2D field images and controller layouts from AdvantageScope (BSD 3-Clause, Littleton Robotics; see
// app/public/licenses/AdvantageScope-Assets.txt). Corners, sizes and component positions are copied from
// each asset's config.json, in the pixels of AdvantageScope's original image (`size`); the bundled WebP
// files are smaller, so drawing scales by the loaded image's width. Images load only when a pane shows them.
import { useEffect, useState } from "react";
import field2022 from "./assets/field-2022.webp";
import field2023 from "./assets/field-2023.webp";
import field2024 from "./assets/field-2024.webp";
import field2025Welded from "./assets/field-2025-welded.webp";
import field2025AndyMark from "./assets/field-2025-andymark.webp";
import field2026 from "./assets/field-2026.webp";
import fieldEvergreen from "./assets/field-evergreen.webp";
import xboxBlue from "./assets/joystick-xbox-blue.webp";
import xboxWhite from "./assets/joystick-xbox-white.webp";
import ps4 from "./assets/joystick-ps4.webp";
import f310 from "./assets/joystick-f310.webp";

/**
 * Where a log's poses put (0, 0), as AdvantageScope names it. "wall-blue": WPILib's blue alliance wall
 * (2023 onward). "wall-alliance": the robot's own alliance wall (2022). "center-red": the field center,
 * x toward the blue wall, as seen from the red alliance (SystemCore).
 */
export type CoordinateSystem = "wall-blue" | "wall-alliance" | "center-red";

export interface FieldImage {
  id: string;
  name: string;
  /** The game year, matching Studio's season choice (pane.options.season). */
  year?: number;
  image: string;
  /** Size of AdvantageScope's original image; `topLeft` and `bottomRight` are in its pixels. */
  size: [number, number];
  topLeft: [number, number];
  bottomRight: [number, number];
  /** Field length (along x) and width (along y), inches. */
  widthInches: number;
  heightInches: number;
  coordinateSystem: CoordinateSystem;
  source?: string;
}

// In every image the red alliance wall is on the left and the blue wall on the right.
export const FIELD_IMAGES: FieldImage[] = [
  {
    id: "2026",
    name: "2026 REBUILT",
    year: 2026,
    image: field2026,
    size: [3902, 1584],
    topLeft: [524, 95],
    bottomRight: [3378, 1489],
    widthInches: 651.22,
    heightInches: 317.677,
    coordinateSystem: "wall-blue",
    source: "https://www.chiefdelphi.com/t/2026-rebuilt-high-resolution-field-image/510611",
  },
  {
    id: "2025-welded",
    name: "2025 Reefscape (welded)",
    year: 2025,
    image: field2025Welded,
    size: [3773, 1528],
    topLeft: [421, 91],
    bottomRight: [3352, 1437],
    widthInches: 690.875,
    heightInches: 317,
    coordinateSystem: "wall-blue",
    source: "https://www.chiefdelphi.com/t/4k-field-image-2025-reefscape/478797",
  },
  {
    id: "2025-andymark",
    name: "2025 Reefscape (AndyMark)",
    year: 2025,
    image: field2025AndyMark,
    size: [3773, 1528],
    topLeft: [421, 91],
    bottomRight: [3352, 1437],
    widthInches: 690.875,
    heightInches: 316.614,
    coordinateSystem: "wall-blue",
    source: "https://www.chiefdelphi.com/t/4k-field-image-2025-reefscape/478797",
  },
  {
    id: "2024",
    name: "2024 Crescendo",
    year: 2024,
    image: field2024,
    size: [3840, 1554],
    topLeft: [513, 78],
    bottomRight: [3327, 1475],
    widthInches: 651.25,
    heightInches: 323.25,
    coordinateSystem: "wall-blue",
    source: "https://www.chiefdelphi.com/t/2024-crescendo-top-down-field-renders/447764",
  },
  {
    id: "2023",
    name: "2023 Charged Up",
    year: 2023,
    image: field2023,
    size: [3608, 1462],
    topLeft: [482, 89],
    bottomRight: [3126, 1373],
    widthInches: 651.25,
    heightInches: 315.5,
    coordinateSystem: "wall-blue",
    source: "https://www.chiefdelphi.com/t/2023-top-down-field-renders/421365",
  },
  {
    id: "2022",
    name: "2022 Rapid React",
    year: 2022,
    image: field2022,
    size: [7045, 2934],
    topLeft: [884, 148],
    bottomRight: [6160, 2786],
    widthInches: 648,
    heightInches: 324,
    coordinateSystem: "wall-alliance",
    source: "https://www.chiefdelphi.com/t/2022-top-down-field-renders/399031",
  },
  {
    id: "evergreen",
    name: "Evergreen (blank)",
    image: fieldEvergreen,
    size: [5000, 2500],
    topLeft: [267, 132],
    bottomRight: [4733, 2356],
    widthInches: 648,
    heightInches: 324,
    coordinateSystem: "center-red",
  },
];

/** The field a pane shows: its own choice, else the image for its season, else the current game. */
export function fieldImageFor(options: Record<string, unknown> | undefined): FieldImage {
  const byId = FIELD_IMAGES.find((f) => f.id === options?.field);
  if (byId) return byId;
  return FIELD_IMAGES.find((f) => f.year !== undefined && String(f.year) === String(options?.season)) ?? FIELD_IMAGES[0];
}

export const INCHES = 0.0254;

// Controllers. Indices are as the driver station and WPILib numbered them up to 2026: buttons from 1, axes and POVs
// from 0. `sdlPart` gives a part's 2027 numbers.
export type JoystickPart =
  | { type: "button"; name: string; center: [number, number]; size: [number, number]; ellipse?: boolean; button?: number; pov?: "up" | "right" | "down" | "left" }
  | { type: "stick"; name: string; center: [number, number]; radius: number; x: number; y: number; button: number }
  | { type: "axis"; name: string; center: [number, number]; size: [number, number]; axis: number };

/** The 2027 (SDL) numbers of each gamepad input by the name it has here, as WPILib 2027's Gamepad class lists them. */
const SDL_BUTTONS: Record<string, number> = {
  A: 0, Cross: 0, B: 1, Circle: 1, X: 2, Square: 2, Y: 3, Triangle: 3,
  Back: 4, "Share / Create": 4, PS: 5, Start: 6, Options: 6,
  "Left stick": 7, "Right stick": 8, "Left bumper": 9, L1: 9, "Right bumper": 10, R1: 10,
  "D-pad up": 11, "D-pad down": 12, "D-pad left": 13, "D-pad right": 14, Touchpad: 20,
};
const SDL_AXES: Record<string, number> = { "Left trigger": 4, L2: 4, "Right trigger": 5, R2: 5 };

/** A part as a 2027 log numbers it. A D-pad arrow lights from its own button or the POV. */
export function sdlPart(part: JoystickPart): JoystickPart {
  if (part.type === "axis") return { ...part, axis: SDL_AXES[part.name] ?? part.axis };
  const button = SDL_BUTTONS[part.name];
  if (part.type === "button") return { ...part, button };
  return part.name === "Right stick" ? { ...part, x: 2, y: 3, button } : { ...part, x: 0, y: 1, button };
}

export interface JoystickLayout {
  id: string;
  name: string;
  image?: string;
  size?: [number, number];
  parts: JoystickPart[];
}

const pad = (c: [number, number], s: number): JoystickPart[] => [
  { type: "button", name: "D-pad up", center: [c[0], c[1] - s], size: [s, s], pov: "up" },
  { type: "button", name: "D-pad right", center: [c[0] + s, c[1]], size: [s, s], pov: "right" },
  { type: "button", name: "D-pad down", center: [c[0], c[1] + s], size: [s, s], pov: "down" },
  { type: "button", name: "D-pad left", center: [c[0] - s, c[1]], size: [s, s], pov: "left" },
];

const xboxParts: JoystickPart[] = [
  { type: "button", name: "A", center: [828, 329], size: [80, 80], ellipse: true, button: 1 },
  { type: "button", name: "B", center: [891, 267], size: [80, 80], ellipse: true, button: 2 },
  { type: "button", name: "X", center: [762, 263], size: [80, 80], ellipse: true, button: 3 },
  { type: "button", name: "Y", center: [826, 201], size: [80, 80], ellipse: true, button: 4 },
  { type: "button", name: "Left bumper", center: [335, 100], size: [208, 60], button: 5 },
  { type: "button", name: "Right bumper", center: [820, 100], size: [208, 60], button: 6 },
  { type: "button", name: "Back", center: [507, 262], size: [60, 60], ellipse: true, button: 7 },
  { type: "button", name: "Start", center: [649, 262], size: [60, 60], ellipse: true, button: 8 },
  { type: "axis", name: "Left trigger", center: [145, 150], size: [60, 160], axis: 2 },
  { type: "axis", name: "Right trigger", center: [1013, 150], size: [60, 160], axis: 3 },
  { type: "stick", name: "Left stick", center: [330, 264], radius: 60, x: 0, y: 1, button: 9 },
  { type: "stick", name: "Right stick", center: [705, 409], radius: 60, x: 4, y: 5, button: 10 },
  ...pad([451, 421], 52),
];

export const JOYSTICK_LAYOUTS: JoystickLayout[] = [
  { id: "xbox", name: "Xbox controller", image: xboxBlue, size: [1158, 804], parts: xboxParts },
  { id: "xbox-white", name: "Xbox controller (white)", image: xboxWhite, size: [1158, 804], parts: xboxParts },
  {
    id: "ps",
    name: "PS4 / PS5 controller",
    image: ps4,
    size: [2837, 1772],
    parts: [
      { type: "button", name: "Square", center: [1990, 615], size: [185, 185], ellipse: true, button: 1 },
      { type: "button", name: "Cross", center: [2165, 793], size: [185, 185], ellipse: true, button: 2 },
      { type: "button", name: "Circle", center: [2338, 616], size: [185, 185], ellipse: true, button: 3 },
      { type: "button", name: "Triangle", center: [2162, 441], size: [185, 185], ellipse: true, button: 4 },
      { type: "button", name: "L1", center: [697, 210], size: [355, 100], button: 5 },
      { type: "button", name: "R1", center: [2145, 210], size: [355, 100], button: 6 },
      { type: "button", name: "Share / Create", center: [935, 380], size: [100, 160], button: 9 },
      { type: "button", name: "Options", center: [1908, 380], size: [100, 160], button: 10 },
      { type: "button", name: "PS", center: [1422, 950], size: [150, 150], ellipse: true, button: 13 },
      { type: "button", name: "Touchpad", center: [1420, 490], size: [820, 415], button: 14 },
      { type: "axis", name: "L2", center: [260, 260], size: [140, 400], axis: 3 },
      { type: "axis", name: "R2", center: [2577, 260], size: [140, 400], axis: 4 },
      { type: "stick", name: "Left stick", center: [1040, 945], radius: 150, x: 0, y: 1, button: 11 },
      { type: "stick", name: "Right stick", center: [1802, 945], radius: 150, x: 2, y: 5, button: 12 },
      ...pad([680, 615], 140),
    ],
  },
  {
    id: "f310",
    name: "Logitech F310",
    image: f310,
    size: [1621, 1012],
    parts: [
      { type: "button", name: "A", center: [1193, 541], size: [95, 95], ellipse: true, button: 1 },
      { type: "button", name: "B", center: [1294, 440], size: [95, 95], ellipse: true, button: 2 },
      { type: "button", name: "X", center: [1093, 440], size: [95, 95], ellipse: true, button: 3 },
      { type: "button", name: "Y", center: [1196, 340], size: [95, 95], ellipse: true, button: 4 },
      { type: "button", name: "Left bumper", center: [410, 125], size: [165, 76], button: 5 },
      { type: "button", name: "Right bumper", center: [1215, 125], size: [165, 76], button: 6 },
      { type: "button", name: "Back", center: [667, 338], size: [85, 64], button: 7 },
      { type: "button", name: "Start", center: [945, 340], size: [85, 64], button: 8 },
      { type: "axis", name: "Left trigger", center: [120, 204], size: [80, 234], axis: 2 },
      { type: "axis", name: "Right trigger", center: [1501, 204], size: [80, 234], axis: 3 },
      { type: "stick", name: "Left stick", center: [607, 663], radius: 100, x: 0, y: 1, button: 9 },
      { type: "stick", name: "Right stick", center: [1000, 663], radius: 100, x: 4, y: 5, button: 10 },
      ...pad([415, 435], 70),
    ],
  },
  { id: "generic", name: "Generic (every input)", parts: [] },
];

/** The layout to start with for a controller: by its reported name when the log has it, else by its shape. */
export function guessLayout(name: string | undefined, buttons: number, axes: number, sdl?: { touchpad: boolean }): JoystickLayout["id"] {
  const n = (name ?? "").toLowerCase();
  if (/xbox|x-box|xinput/.test(n)) return "xbox";
  if (/dualsense|dualshock|wireless controller|ps[45]/.test(n)) return "ps";
  if (/f310|logitech dual action|gamepad f/.test(n)) return "f310";
  // SDL gives every gamepad the same numbers, so any fits the picture; other devices have few or odd axes.
  if (sdl) return axes < 6 ? "generic" : sdl.touchpad ? "ps" : "xbox";
  if (n) return "generic";
  if (axes === 6 && buttons >= 10 && buttons <= 11) return "xbox";
  if (axes === 6 && buttons >= 14) return "ps";
  return "generic";
}

const images = new Map<string, HTMLImageElement>();

/** An image that loads on first use and is shared by every pane; null until it has loaded. */
export function useImage(url: string | undefined): HTMLImageElement | null {
  const [, setLoaded] = useState(0);
  const cached = url ? images.get(url) : undefined;
  useEffect(() => {
    if (!url) return;
    let img = images.get(url);
    if (!img) {
      img = new Image();
      img.decoding = "async";
      img.src = url;
      images.set(url, img);
    }
    const done = () => setLoaded((n) => n + 1);
    if (img.complete && img.naturalWidth) return done();
    img.addEventListener("load", done);
    return () => img.removeEventListener("load", done);
  }, [url]);
  return cached && cached.complete && cached.naturalWidth ? cached : null;
}
