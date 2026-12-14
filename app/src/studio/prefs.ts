/** Studio preferences that outlive a log: how times are shown, how live data is subscribed to and kept, the
 * signal sidebar's width, and The Blue Alliance API key the video pane uses. Kept in localStorage; every read survives storage being blocked. */
import { create } from "zustand";
import type { LogData } from "./core/source.ts";
import { formatTime } from "./views/canvas";

/** "zero": seconds since the first data (AdvantageScope's default). "original": the log's own timestamps. */
export type TimestampMode = "zero" | "original";
/** "logging": record every topic (look back at anything). "lowBandwidth": only fields in use (AdvantageScope's default). */
export type LiveMode = "logging" | "lowBandwidth";

export interface StudioPrefs {
  timestamps: TimestampMode;
  liveMode: LiveMode;
  /** Minutes of live data kept; null keeps everything (up to the 1 GB recording limit). */
  discardMinutes: number | null;
  /** Signal sidebar width, px, once the person has set one; null fits the window (256 px, 232 on a laptop). */
  sidebarWidth: number | null;
  /** Where live data comes from: NetworkTables, or the robot's Phoenix Diagnostics server. */
  liveSource: "nt" | "phoenix";
  /** The Blue Alliance API key (AdvantageScope's "TBA API Key" preference), kept on this computer; "" when unset. */
  tbaKey: string;
}

const KEY = "mayhem.studio.prefs.v1";
/** Where the video pane kept the TBA key before it was a preference: read once, then moved here. */
const OLD_TBA_KEY = "mayhem.studio.tba-key";
export const DEFAULT_PREFS: StudioPrefs = { timestamps: "zero", liveMode: "logging", discardMinutes: 20, sidebarWidth: null, liveSource: "nt", tbaKey: "" };
export const DISCARD_CHOICES: (number | null)[] = [1, 5, 10, 20, 30, 60, null];

function load(): StudioPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<StudioPrefs>;
    return {
      timestamps: raw.timestamps === "original" ? "original" : "zero",
      liveMode: raw.liveMode === "lowBandwidth" ? "lowBandwidth" : "logging",
      discardMinutes: raw.discardMinutes === null ? null : typeof raw.discardMinutes === "number" && raw.discardMinutes > 0 ? raw.discardMinutes : DEFAULT_PREFS.discardMinutes,
      sidebarWidth: typeof raw.sidebarWidth === "number" ? clampWidth(raw.sidebarWidth) : DEFAULT_PREFS.sidebarWidth,
      liveSource: raw.liveSource === "phoenix" ? "phoenix" : "nt",
      tbaKey: typeof raw.tbaKey === "string" ? raw.tbaKey : (localStorage.getItem(OLD_TBA_KEY) ?? "").trim(),
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export const clampWidth = (w: number) => Math.round(Math.min(640, Math.max(200, w)));

function save(prefs: StudioPrefs) {
  const { timestamps, liveMode, discardMinutes, sidebarWidth, liveSource, tbaKey } = prefs;
  try {
    localStorage.setItem(KEY, JSON.stringify({ timestamps, liveMode, discardMinutes, sidebarWidth, liveSource, tbaKey }));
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
