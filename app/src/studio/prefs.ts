/** Studio preferences that outlive a log: how times are shown, how live data is subscribed to and kept, the
 * signal sidebar's width, The Blue Alliance API key the video pane uses, and AdvantageScope's field
 * preferences (the coordinate system every 2D and 3D field reads poses in, and how the 3D field renders). Kept in localStorage; every read survives storage being blocked. */
import { create } from "zustand";
import type { LogData } from "./core/source.ts";
import { formatTime } from "./views/canvas";

/** "zero": seconds since the first data (AdvantageScope's default). "original": the log's own timestamps. */
export type TimestampMode = "zero" | "original";
/** "logging": record every topic (look back at anything). "lowBandwidth": only fields in use (AdvantageScope's default). */
export type LiveMode = "logging" | "lowBandwidth";

/**
 * Where a log's poses put (0, 0), AdvantageScope's "Coordinate System" preference. "automatic": the
 * field's own convention. "wall-blue": WPILib's blue alliance wall (FRC 2023 onward). "wall-alliance":
 * the robot's own alliance wall (FRC 2022). "center-red": the field centre, x toward the blue wall
 * (SystemCore). "center-rotated": the field centre, turned a quarter turn (FTC).
 */
export type CoordinatePref = "automatic" | "wall-blue" | "wall-alliance" | "center-red" | "center-rotated";
export const COORDINATE_CHOICES: { id: CoordinatePref; label: string }[] = [
  { id: "automatic", label: "Automatic (the field's convention)" },
  { id: "wall-blue", label: "Blue alliance wall (FRC 2023 on)" },
  { id: "wall-alliance", label: "Robot's alliance wall (FRC 2022)" },
  { id: "center-red", label: "Field center, red's view (SystemCore)" },
  { id: "center-rotated", label: "Field center, rotated (FTC)" },
];
/**
 * AdvantageScope's 3D rendering modes. "cinematic": shadows and spot lights. "standard": soft even
 * light. "low-power": 30 frames a second at three quarters of the resolution.
 */
export type RenderMode = "cinematic" | "standard" | "low-power";
export const RENDER_CHOICES: { id: RenderMode; label: string }[] = [
  { id: "cinematic", label: "Cinematic (shadows)" },
  { id: "standard", label: "Standard" },
  { id: "low-power", label: "Low power" },
];

export interface StudioPrefs {
  timestamps: TimestampMode;
  liveMode: LiveMode;
  /** Minutes of live data kept; null keeps everything (up to the 1 GB recording limit). */
  discardMinutes: number | null;
  /** Signal sidebar width, px, once the person has set one; null fits the window (256 px, 232 on a laptop). */
  sidebarWidth: number | null;
  /** Where live data comes from: NetworkTables, or the robot's Phoenix Diagnostics server. */
  liveSource: "nt" | "phoenix" | "systemcore" | "ds";
  /** The Blue Alliance API key (AdvantageScope's "TBA API Key" preference), kept on this computer; "" when unset. */
  tbaKey: string;
  /** How every 2D and 3D field reads poses (a pane's own origin, set before this existed, still wins). */
  coordinateSystem: CoordinatePref;
  /** 3D rendering on mains power (AdvantageScope's "3D Mode (AC)"). */
  render3d: RenderMode;
  /** 3D rendering on battery, where the browser can tell ("3D Mode (Battery)"); "" is the same as on mains. */
  render3dBattery: RenderMode | "";
  /** Antialiasing in the 3D field. */
  antialias: boolean;
}

const KEY = "mayhem.studio.prefs.v1";
/** Where the video pane kept the TBA key before it was a preference: read once, then moved here. */
const OLD_TBA_KEY = "mayhem.studio.tba-key";
export const DEFAULT_PREFS: StudioPrefs = {
  timestamps: "zero",
  liveMode: "logging",
  discardMinutes: 20,
  sidebarWidth: null,
  liveSource: "nt",
  tbaKey: "",
  coordinateSystem: "automatic",
  render3d: "standard",
  // AdvantageScope leaves battery the same as mains; Studio saves power on a laptop's battery.
  render3dBattery: "low-power",
  antialias: true,
};
const isRender = (v: unknown): v is RenderMode => RENDER_CHOICES.some((c) => c.id === v);
export const DISCARD_CHOICES: (number | null)[] = [1, 5, 10, 20, 30, 60, null];

function load(): StudioPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<StudioPrefs>;
    return {
      timestamps: raw.timestamps === "original" ? "original" : "zero",
      liveMode: raw.liveMode === "lowBandwidth" ? "lowBandwidth" : "logging",
      discardMinutes: raw.discardMinutes === null ? null : typeof raw.discardMinutes === "number" && raw.discardMinutes > 0 ? raw.discardMinutes : DEFAULT_PREFS.discardMinutes,
      sidebarWidth: typeof raw.sidebarWidth === "number" ? clampWidth(raw.sidebarWidth) : DEFAULT_PREFS.sidebarWidth,
      liveSource: raw.liveSource === "phoenix" || raw.liveSource === "systemcore" || raw.liveSource === "ds" ? raw.liveSource : "nt",
      tbaKey: typeof raw.tbaKey === "string" ? raw.tbaKey : (localStorage.getItem(OLD_TBA_KEY) ?? "").trim(),
      coordinateSystem: COORDINATE_CHOICES.some((c) => c.id === raw.coordinateSystem) ? raw.coordinateSystem! : DEFAULT_PREFS.coordinateSystem,
      render3d: isRender(raw.render3d) ? raw.render3d : DEFAULT_PREFS.render3d,
      render3dBattery: raw.render3dBattery === "" || isRender(raw.render3dBattery) ? raw.render3dBattery : DEFAULT_PREFS.render3dBattery,
      antialias: typeof raw.antialias === "boolean" ? raw.antialias : DEFAULT_PREFS.antialias,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export const clampWidth = (w: number) => Math.round(Math.min(640, Math.max(200, w)));

function save(prefs: StudioPrefs) {
  const kept = Object.fromEntries(Object.keys(DEFAULT_PREFS).map((k) => [k, prefs[k as keyof StudioPrefs]]));
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
    localStorage.removeItem(OLD_TBA_KEY);
  } catch {
    /* storage blocked: the choice lasts this session */
  }
}

export const usePrefs = create<StudioPrefs & { set(p: Partial<StudioPrefs>): void }>((set, get) => ({
  ...load(),
  set(p) {
    set(p.tbaKey === undefined ? p : { ...p, tbaKey: p.tbaKey.trim() });
    save(get());
  },
}));

// A key saved by an older Mayhem moves into the preferences the first time Studio loads.
try {
  if (localStorage.getItem(OLD_TBA_KEY) !== null) save(usePrefs.getState());
} catch {
  /* storage blocked */
}

/** Seconds as the person chose to see them: from the start of the data, or the log's original clock. */
export function displaySeconds(t: number, log: LogData | null): number {
  if (!log) return t;
  return usePrefs.getState().timestamps === "original" ? t - (log.merge?.shift ?? 0) : t - (log.zero ?? log.start);
}

/** A time in the log, formatted for display in the chosen timestamp mode. */
export function formatLogTime(t: number, log: LogData | null, digits = 2): string {
  if (usePrefs.getState().timestamps === "original" && log) {
    const s = displaySeconds(t, log);
    return Number.isFinite(s) ? `${s.toFixed(digits)}s` : "–";
  }
  return formatTime(displaySeconds(t, log), digits);
}
