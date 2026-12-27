/** The robot's enabled state and mode as a log records them. WPILib 2026 and earlier (and AdvantageKit and DogLog)
 * log three booleans; WPILib 2027 packs them into one `struct:ControlWord` (`DS:controlWord`, or
 * `/DriverStation/ControlWord` on NetworkTables). */
import { removeMergePrefix } from "./mergePrefix.ts";
import type { LogData, NumberSeries } from "./source.ts";

export interface ModeSignals {
  enabled: NumberSeries;
  auto: NumberSeries | null;
  test: NumberSeries | null;
}

const ENABLED = [/^DS:enabled$/, /^\/DriverStation\/Enabled$/i, /\/DriverStation\/Enabled$/i];
const AUTO = [/^DS:autonomous$/, /^\/DriverStation\/Autonomous$/i, /\/DriverStation\/Autonomous$/i];
const TEST = [/^DS:test$/, /\/DriverStation\/Test$/i];
const CONTROL_WORD = [/^DS:controlWord$/, /(^|[/:])DriverStation\/ControlWord$/i];
/** `ControlWord.robotMode`, by name (the logged schema's enum) and by number (a schema without one). */
const AUTONOMOUS = new Set<unknown>(["autonomous", 1]);
const UTILITY = new Set<unknown>(["utility", 3]);

function find(log: LogData, tests: RegExp[], type: string) {
  // Under its own name first, then in logs opened together (/Log0/DS:enabled).
  for (const name of [(n: string) => n, removeMergePrefix])
    for (const test of tests) {
      const e = log.entries.find((x) => x.type === type && test.test(name(x.name)));
      if (e) return e;
    }
  return undefined;
}

/** Whether an entry is the driver station's packed control word. */
export const isControlWord = (type: string, name: string) => type === "struct:ControlWord" && CONTROL_WORD.some((re) => re.test(removeMergePrefix(name)));

/** The mode signals of a log, or null when it has none. `loose` also takes any boolean called "Enabled". */
export function modeSignals(log: LogData, loose = false): ModeSignals | null {
  const booleans = (tests: RegExp[]) => {
    const e = find(log, tests, "boolean");
    return e ? log.numbers(e.key) : null;
  };
  const enabled = booleans(ENABLED);
  if (enabled) return { enabled, auto: booleans(loose ? [...AUTO, /(^|\/)Autonomous$/] : AUTO), test: booleans(TEST) };
  const word = find(log, CONTROL_WORD, "struct:ControlWord");
  if (word) {
    const t = log.times(word.key);
    const flag = (test: (word: Record<string, unknown>) => boolean): NumberSeries => {
      const v = new Float64Array(t.length);
      for (let i = 0; i < t.length; i++) {
        const value = log.decode(word.key, i);
        v[i] = value && typeof value === "object" && test(value as Record<string, unknown>) ? 1 : 0;
      }
      return { t, v };
    };
    return { enabled: flag((w) => w.enabled === true), auto: flag((w) => AUTONOMOUS.has(w.robotMode)), test: flag((w) => UTILITY.has(w.robotMode)) };
  }
  if (!loose) return null;
  const any = booleans([/(^|\/)Enabled$/]);
  return any && { enabled: any, auto: booleans([...AUTO, /(^|\/)Autonomous$/]), test: booleans(TEST) };
}

/** Whether a 0/1 series is on at `t`: its last value at or before it. */
export function isOn(s: NumberSeries | null, t: number): boolean {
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
