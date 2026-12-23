/** When the robot was enabled, and in which mode, read from the driver station data a log carries
 * (WPILib DataLogManager `DS:*`, AdvantageKit `/DriverStation/*`, DogLog `/Robot/DriverStation/*`). */
import { removeMergePrefix } from "./merge.ts";
import type { LogData, NumberSeries } from "./source.ts";

export type Mode = "auto" | "teleop" | "test";
export interface Period {
  mode: Mode;
  start: number;
  end: number;
}

const ENABLED = [/^DS:enabled$/, /^\/DriverStation\/Enabled$/i, /\/DriverStation\/Enabled$/i, /(^|\/)Enabled$/];
const AUTO = [/^DS:autonomous$/, /^\/DriverStation\/Autonomous$/i, /\/DriverStation\/Autonomous$/i, /(^|\/)Autonomous$/];
const TEST = [/^DS:test$/, /\/DriverStation\/Test$/i];

function find(log: LogData, tests: RegExp[]): NumberSeries | null {
  // Under its own name first, then in logs opened together (/Log0/DS:enabled).
  for (const name of [(n: string) => n, removeMergePrefix])
    for (const test of tests) {
      const e = log.entries.find((x) => x.type === "boolean" && test.test(name(x.name)));
      if (e) return log.numbers(e.key);
    }
  return null;
}

function at(s: NumberSeries | null, t: number): boolean {
  if (!s) return false;
  let lo = 0,
    hi = s.t.length - 1,
    found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (s.t[mid] <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found >= 0 && s.v[found] > 0.5;
}

export function matchPeriods(log: LogData): Period[] {
  const enabled = find(log, ENABLED);
  if (!enabled) return [];
  const auto = find(log, AUTO);
  const test = find(log, TEST);
  // Every moment any of the three changes.
  const times = new Set<number>();
  for (const s of [enabled, auto, test]) if (s) for (let i = 0; i < s.t.length; i++) if (i === 0 || s.v[i] !== s.v[i - 1]) times.add(s.t[i]);
  const sorted = [...times].sort((a, b) => a - b);
  const out: Period[] = [];
  let current: Period | null = null;
  for (const t of sorted) {
    const on = at(enabled, t);
    const mode: Mode | null = on ? (at(test, t) ? "test" : at(auto, t) ? "auto" : "teleop") : null;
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
