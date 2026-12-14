/** Studio preferences that outlive a log: how times are shown, how live data is subscribed to and kept, and the
 * signal sidebar's width. Kept in localStorage; every read survives storage being blocked. */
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
}

const KEY = "mayhem.studio.prefs.v1";
export const DEFAULT_PREFS: StudioPrefs = { timestamps: "zero", liveMode: "logging", discardMinutes: 20, sidebarWidth: null, liveSource: "nt" };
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
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export const clampWidth = (w: number) => Math.round(Math.min(640, Math.max(200, w)));

export const usePrefs = create<StudioPrefs & { set(p: Partial<StudioPrefs>): void }>((set, get) => ({
  ...load(),
  set(p) {
    set(p);
    const { timestamps, liveMode, discardMinutes, sidebarWidth, liveSource } = get();
    try {
      localStorage.setItem(KEY, JSON.stringify({ timestamps, liveMode, discardMinutes, sidebarWidth, liveSource }));
    } catch {
      /* storage blocked: the choice lasts this session */
    }
  },
}));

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
