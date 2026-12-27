/** When the robot was enabled, and in which mode, read from the driver station data a log carries
 * (WPILib DataLogManager `DS:*`, 2027's packed `DS:controlWord`, AdvantageKit `/DriverStation/*`, DogLog `/Robot/DriverStation/*`). */
import { isOn, modeSignals } from "./driverStation.ts";
import type { LogData } from "./source.ts";

export type Mode = "auto" | "teleop" | "test";
export interface Period {
  mode: Mode;
  start: number;
  end: number;
}

export function matchPeriods(log: LogData): Period[] {
  const signals = modeSignals(log, true);
  if (!signals) return [];
  const { enabled, auto, test } = signals;
  // Every moment any of the three changes.
  const times = new Set<number>();
  for (const s of [enabled, auto, test]) if (s) for (let i = 0; i < s.t.length; i++) if (i === 0 || s.v[i] !== s.v[i - 1]) times.add(s.t[i]);
  const sorted = [...times].sort((a, b) => a - b);
  const out: Period[] = [];
  let current: Period | null = null;
  for (const t of sorted) {
    const on = isOn(enabled, t);
    const mode: Mode | null = on ? (isOn(test, t) ? "test" : isOn(auto, t) ? "auto" : "teleop") : null;
    if (current && current.mode !== mode) {
      current.end = t;
      out.push(current);
      current = null;
    }
    if (mode && !current) current = { mode, start: t, end: t };
  }
  if (current) {
    current.end = log.end;
    out.push(current);
  }
  return out.filter((p) => p.end > p.start);
}
