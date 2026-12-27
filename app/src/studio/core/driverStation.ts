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
/** What the 2027 FIRST Driver Station sends the robot, in its own log or as SystemCore reports it. */
const DS_CONTROL = [/^DS:\/Dscomm\/Control\/Robot\/ControlData$/, /(^|\/)Netcomm\/Control\/(Robot\/)?ControlData$/];
/** `ControlWord.robotMode`, by name (the logged schema's enum) and by number (a schema without one). */
const AUTONOMOUS = new Set<unknown>(["autonomous", 1]);
const UTILITY = new Set<unknown>(["utility", 3]);

function find(log: LogData, tests: RegExp[], type?: string) {
  // Under its own name first, then in logs opened together (/Log0/DS:enabled).
  for (const name of [(n: string) => n, removeMergePrefix])
    for (const test of tests) {
      const e = log.entries.find((x) => (!type || x.type === type) && test.test(name(x.name)));
      if (e) return e;
    }
  return undefined;
}

/** A text signal as 0/1: whether it says `word`. */
function textIs(log: LogData, id: string, word: string): NumberSeries | null {
  const s = log.texts(id);
  return s && { t: Float64Array.from(s.t), v: Float64Array.from(s.v, (v) => (v.toLowerCase() === word ? 1 : 0)) };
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
  if (enabled) {
    // AdvantageKit 2027 names the mode in one string.
    const mode = find(log, [/\/DriverStation\/RobotMode$/i], "string");
    const auto = booleans(loose ? [...AUTO, /(^|\/)Autonomous$/] : AUTO);
    return { enabled, auto: auto ?? (mode ? textIs(log, mode.key, "autonomous") : null), test: booleans(TEST) ?? (mode ? textIs(log, mode.key, "utility") : null) };
  }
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
  const control = find(log, DS_CONTROL);
  const on = control && log.numbers(`${control.key}#ControlWord/enabled`);
  if (on) {
    const mode = (name: string) => textIs(log, `${control.key}#ControlWord/robotMode`, name);
    return { enabled: on, auto: mode("autonomous"), test: mode("utility") };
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
