/** FIRST's 2027 Driver Station: the names it logs and publishes under (`DS:/Dscomm/…`), its alerts and its console.
 * The key names and formats are AdvantageScope's (RobotState, LogAlertState, ConsoleController). */
import { removeMergePrefix } from "./mergePrefix.ts";
import type { EntryInfo } from "./wpilog.ts";
import type { LogData } from "./source.ts";

export const DSCOMM = "DS:/Dscomm";
/** What the Driver Station sends the robot: the control word and the joysticks. */
export const CONTROL_DATA = `${DSCOMM}/Control/Robot/ControlData`;

/** Whether a log came from (or is live from) the FIRST Driver Station. */
export const hasDscomm = (log: LogData) => log.entries.some((e) => removeMergePrefix(e.name).startsWith(`${DSCOMM}/`));

/** An entry by name: its own, or the same name in one of the logs opened together. */
export function entryNamed(log: LogData, name: string): EntryInfo | undefined {
  const own = log.entry(name);
  if (own || !log.merge) return own;
  return log.entries.find((e) => removeMergePrefix(e.name) === name);
}

/** The signal at a path that is an entry of its own, or a field inside a message logged further up it
 * (`DS:/Dscomm/Status/Power/Battery` as an entry, or as `Battery` in `DS:/Dscomm/Status/Power`). */
export function signalAt(log: LogData, path: string): string | undefined {
  const own = entryNamed(log, path);
  if (own) return own.key;
  for (let cut = path.lastIndexOf("/"); cut > 0; cut = path.lastIndexOf("/", cut - 1)) {
    const e = entryNamed(log, path.slice(0, cut));
    if (!e) continue;
    const id = `${e.key}#${path.slice(cut + 1)}`;
    if (log.signal(id)) return id;
  }
  return undefined;
}

export interface DsAlert {
  /** The alert's own id, shown until its text arrives. */
  id: string;
  group: string;
  /** 0 error, 1 warning, 2 info. */
  level: number;
  active: string;
  text: string;
}

const ALERT = /^(.*DS:\/Dscomm\/Alerts)\/([^/]+)\/([012])\/(.+)\/active$/;

/** The Driver Station's alerts under `id`: every one for the Alerts folder, or one group's. */
export function dsAlerts(log: LogData, id: string): DsAlert[] {
  if (!id.includes(`${DSCOMM}/Alerts`)) return [];
  const out: DsAlert[] = [];
  for (const e of log.entries) {
    const m = ALERT.exec(e.name);
    if (m && (id === m[1] || id === `${m[1]}/${m[2]}`)) out.push({ id: m[4], group: m[2], level: Number(m[3]), active: e.key, text: e.name.replace(/active$/, "text") });
  }
  return out;
}

/** The folder holding the Driver Station's alerts, in each log that has some. */
export function dsAlertRoots(log: LogData): string[] {
  return [...new Set(log.entries.flatMap((e) => ALERT.exec(e.name)?.[1] ?? []))];
}

export interface DsLine {
  t: number;
  text: string;
  level: "error" | "warning" | "info";
}
const CONSOLE = /(^|\/)DS:\/Dscomm\/Console\/(ConsoleLine|ErrorInfo|ProgramCrashInfo)$/;
export const isDsConsole = (name: string) => CONSOLE.test(name);

/** The Driver Station's console messages in an entry: printed lines, errors and warnings with where they came from,
 * and robot program crashes. */
export function dsConsoleLines(log: LogData, key: string): DsLine[] {
  const kind = CONSOLE.exec(log.entry(key)?.name ?? "")?.[2];
  if (!kind) return [];
  const out: DsLine[] = [];
  const times = log.times(key);
  for (let i = 0; i < times.length; i++) {
    const record = log.structured(key, i) as Record<string, unknown> | string | undefined;
    const body = record && typeof record === "object" ? record[kind] : record;
    if (typeof body === "string") {
      if (body) out.push({ t: times[i], text: body, level: "info" });
      continue;
    }
    if (!body || typeof body !== "object") continue;
    const b = body as Record<string, unknown>;
    const text = [b.Details, b.Location, b.CallStack].filter((s) => typeof s === "string" && s).join("\n");
    if (text) out.push({ t: times[i], text, level: kind === "ProgramCrashInfo" || b.IsError === true ? "error" : "warning" });
  }
  return out;
}
