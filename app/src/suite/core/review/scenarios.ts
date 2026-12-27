/**
 * Sim proof scenarios: scripted driver inputs and autos run through the robot's own simulation
 * (probe.cpp), and what to check in the recorded log. Written in plain lines so drive team members
 * and agents can both read them:
 *
 *   tools/mayhem/scenarios.json
 *   { "scenarios": [ {
 *       "name": "Hold A shoots",
 *       "steps": ["teleop", "wait 0.5", "hold A 2", "press RT", "wait 1"],
 *       "expect": ["Shooter mode is SHOOTING by 1.5 s", "Intake mode never OUTTAKING"]
 *   } ] }
 *
 * Steps (see STEP_HELP): modes, `select auto`, `wait`, `wait until`, driver and operator buttons,
 * sticks and triggers, Driver Station / FMS state, and simulated sensors. Expectations (see
 * EXPECT_HELP): machine states, any logged value, where the robot is, the auto, tipping,
 * collisions and the battery. Times are seconds from the scenario's start.
 */
import { seasonOf } from "../seasons.ts";
import { valueAt, type Recording } from "../analysis.ts";
import type { MachineManifest } from "../machines.ts";
import type { SuiteProject } from "../model.ts";

export const BUTTONS = ["A", "B", "X", "Y", "LB", "RB", "LT", "RT", "Back", "Start", "LS", "RS", "Up", "Down", "Left", "Right"] as const;
export type Button = (typeof BUTTONS)[number];

/** Every step line, for tool descriptions and errors. */
export const STEP_HELP =
  "`teleop` | `auto` | `disabled`; `select auto <name>`; `wait <s>`; `wait until <machine or NT topic> is|above|below <value> [within <s> s]` (default 10 s; a wait that never comes true fails the scenario); " +
  "`press <button>` (tap), `hold <button> <s>`, `down <button>`, `up <button>`, `stick left|right <x> <y>` (forward is +y), `trigger LT|RT <0..1>`: the driver's controller (port 0); prefix `operator` for port 1 or `controller <port>` for any other (`operator press A`); " +
  "`match time <s>` (counts down while enabled), `game data <text>`, `fms on|off`, `estop` / `estop off`, `station red|blue <1-3>`; " +
  "`set DIO <channel> true|false`, `set AI <channel> <volts>`, `set <SimDevice> <value> <v>` (a HAL SimDevice value; `sim_do {devices: true}` lists them, e.g. a Talon FX limit switch: `set \"CANDIO:Talon FX (v6)[19]/Fwd Limit\" value true`). " +
  `Buttons: ${BUTTONS.join(" ")}.`;

/** Every expectation line. */
export const EXPECT_HELP =
  "`<machine> is <STATE> by|at <t> s`, `<machine> reaches <STATE>`, `<machine> never <STATE>`; " +
  "`value <log channel> is|above|below <v> [by|at <t> s]`, `value <log channel> never is|above|below <v>` (channel: exact name or its ending, e.g. Shooter/VelocityRPS); " +
  "`robot within <r> m of <x>, <y> [by|at <t> s]` (blue-origin meters); `auto completes`, `no tip-over`, `no collisions`, `battery stays above <v> V`.";

export type ProbeStep =
  | { kind: "mode"; mode: "teleop" | "auto" | "disabled" }
  | { kind: "auto"; name: string }
  | { kind: "button"; button: Button; down: boolean; controller?: number }
  | { kind: "axis"; axis: "leftX" | "leftY" | "rightX" | "rightY" | "leftTrigger" | "rightTrigger"; value: number; controller?: number }
  | { kind: "wait"; seconds: number }
  | { kind: "waitUntil"; text: string; topics: string[]; op: "is" | "above" | "below"; value: string; seconds: number }
  | { kind: "matchTime"; seconds: number }
  | { kind: "gameData"; text: string }
  | { kind: "fms"; on: boolean }
  | { kind: "estop"; on: boolean }
  | { kind: "station"; alliance: "red" | "blue"; number: number }
  | { kind: "device"; type: "DIO" | "AI" | "SimDevice"; device: string; key?: string; value: string };

export interface Scenario {
  id: string;
  name: string;
  /** `button`: generated per controller button; `auto`: every routine; `custom`: scenarios.json. */
  group: "button" | "auto" | "custom";
  alliance: "blue" | "red";
  /**
   * Run on the simulated field: bumps, walls, hub, trenches and every game piece. On by default,
   * so the robot meets the field the way it would in a match; without it the robot drives
   * through the bumps on a flat, empty floor.
   */
  field: boolean;
  steps: string[];
  expect: string[];
  /** The auto this runs, for path replays. */
  routine?: string;
}

const button = (text: string): Button => {
  const b = BUTTONS.find((x) => x.toLowerCase() === text.toLowerCase());
  if (!b) throw new Error(`Unknown button "${text}" (use ${BUTTONS.join(", ")}).`);
  return b;
};
const seconds = (text: string | undefined, line: string) => {
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0 || n > 180) throw new Error(`Expected seconds in "${line}".`);
  return n;
};
/** Where a `wait until` subject is published: an NT topic, or a machine's Mayhem state topic. */
export function waitTopics(subject: string): string[] {
  if (subject.startsWith("/")) return [subject];
  const pascal = subject.replace(/(^|[\s_-]+)(\w)/g, (_, __, c: string) => c.toUpperCase());
  return [...new Set([`Mayhem/States/${subject}/state`, `Mayhem/States/${pascal}/state`, subject])];
}
const unquote = (s: string) => s.replace(/^"(.*)"$/, "$1");

/** Plain step lines to the probe's step list. */
export function compileSteps(lines: string[]): ProbeStep[] {
  const out: ProbeStep[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    let words = line.split(/\s+/);
    // Whose controller: the driver's (port 0) unless the line starts with operator / controller <n>.
    let controller = 0;
    if (/^operator$/i.test(words[0] ?? "")) {
      controller = 1;
      words = words.slice(1);
    } else if (/^driver$/i.test(words[0] ?? "")) words = words.slice(1);
    else if (/^controller$/i.test(words[0] ?? "") && /^[0-5]$/.test(words[1] ?? "")) {
      controller = Number(words[1]);
      words = words.slice(2);
    }
    const port = controller ? { controller } : {};
    const [verb, ...rest] = words;
    const v = verb?.toLowerCase();
    const controllerStep = ["press", "hold", "down", "up", "stick", "trigger"].includes(v ?? "");
    if (controller && !controllerStep) throw new Error(`"${line}": only press, hold, down, up, stick and trigger take a controller.`);
    let m: RegExpExecArray | null;
    if (v === "teleop" || v === "auto" || v === "disabled") {
      if (rest.length) throw new Error(`"${line}": use "select auto <name>" to choose an auto.`);
      out.push({ kind: "mode", mode: v });
    } else if (v === "select" && rest[0]?.toLowerCase() === "auto" && rest.length > 1) out.push({ kind: "auto", name: rest.slice(1).join(" ") });
    else if ((m = /^wait until (.+?) (is|above|below) (\S+?)(?: within ([\d.]+)\s*s?)?$/i.exec(line))) {
      const max = m[4] === undefined ? 10 : seconds(m[4], line);
      out.push({ kind: "waitUntil", text: line, topics: waitTopics(unquote(m[1])), op: m[2].toLowerCase() as "is", value: unquote(m[3]), seconds: max });
    } else if (v === "wait") out.push({ kind: "wait", seconds: seconds(rest[0], line) });
    else if (v === "press") out.push({ kind: "button", button: button(rest[0] ?? ""), down: true, ...port }, { kind: "wait", seconds: 0.06 }, { kind: "button", button: button(rest[0] ?? ""), down: false, ...port });
    else if (v === "hold") out.push({ kind: "button", button: button(rest[0] ?? ""), down: true, ...port }, { kind: "wait", seconds: seconds(rest[1], line) }, { kind: "button", button: button(rest[0] ?? ""), down: false, ...port });
    else if (v === "down" || v === "up") out.push({ kind: "button", button: button(rest[0] ?? ""), down: v === "down", ...port });
    else if (v === "stick" && (rest[0] === "left" || rest[0] === "right") && rest.length === 3) {
      const [x, y] = [Number(rest[1]), Number(rest[2])];
      if (![x, y].every((n) => Number.isFinite(n) && Math.abs(n) <= 1)) throw new Error(`Stick values must be -1..1 in "${line}".`);
      // Xbox: pushing a stick forward reads negative Y.
      out.push({ kind: "axis", axis: rest[0] === "left" ? "leftX" : "rightX", value: x, ...port }, { kind: "axis", axis: rest[0] === "left" ? "leftY" : "rightY", value: -y, ...port });
    } else if (v === "trigger" && /^(LT|RT)$/i.test(rest[0] ?? "") && rest.length === 2) {
      const x = Number(rest[1]);
      if (!Number.isFinite(x) || x < 0 || x > 1) throw new Error(`Trigger values must be 0..1 in "${line}".`);
      out.push({ kind: "axis", axis: /^LT$/i.test(rest[0]) ? "leftTrigger" : "rightTrigger", value: x, ...port });
    } else if ((m = /^match time ([\d.]+)\s*s?$/i.exec(line))) out.push({ kind: "matchTime", seconds: seconds(m[1], line) });
    else if ((m = /^game data(?: (.*))?$/i.exec(line))) out.push({ kind: "gameData", text: unquote(m[1] ?? "") });
    else if ((m = /^fms (on|off)$/i.exec(line))) out.push({ kind: "fms", on: m[1].toLowerCase() === "on" });
    else if ((m = /^estop(?: (on|off|clear))?$/i.exec(line))) out.push({ kind: "estop", on: !m[1] || m[1].toLowerCase() === "on" });
    else if ((m = /^station (red|blue) ([123])$/i.exec(line))) out.push({ kind: "station", alliance: m[1].toLowerCase() as "red", number: Number(m[2]) });
    else if ((m = /^set (DIO|AI) (\d+) (\S+)$/i.exec(line))) {
      const type = m[1].toUpperCase() as "DIO" | "AI";
      if (type === "DIO" && !/^(true|false|1|0)$/i.test(m[3])) throw new Error(`"${line}": a DIO is true or false.`);
      if (type === "AI" && !Number.isFinite(Number(m[3]))) throw new Error(`"${line}": an analog input takes volts.`);
      out.push({ kind: "device", type, device: m[2], value: m[3].toLowerCase() });
    } else if ((m = /^set ("[^"]+"|\S+) ("[^"]+"|\S+) (\S+)$/i.exec(line))) out.push({ kind: "device", type: "SimDevice", device: unquote(m[1]), key: unquote(m[2]), value: m[3] });
    else throw new Error(`Unknown step "${line}". Steps: ${STEP_HELP}`);
  }
  return out;
}

/** Every button tapped and held from teleop idle, every auto, and the team's own scenarios. */
export function scenarioSet(project: SuiteProject | undefined, scenariosJson: string | undefined): { scenarios: Scenario[]; errors: string[] } {
  const scenarios: Scenario[] = [];
  const errors: string[] = [];
  for (const b of BUTTONS) {
    scenarios.push({ id: `tap-${b}`, name: `Tap ${b}`, group: "button", alliance: "blue", field: true, steps: ["teleop", "wait 1", `press ${b}`, "wait 2.5"], expect: [] });
    scenarios.push({ id: `hold-${b}`, name: `Hold ${b} for 2 s`, group: "button", alliance: "blue", field: true, steps: ["teleop", "wait 1", `hold ${b} 2`, "wait 1.5"], expect: [] });
  }
  for (const r of project?.routines ?? [])
    scenarios.push({
      id: `auto-${r.id}`,
      name: `Auto: ${r.name}`,
      group: "auto",
      alliance: "blue",
      field: true,
      steps: ["disabled", "wait 0.1", `select auto ${r.name}`, "wait 0.5", "auto", `wait ${seasonOf(project!.field).autoSeconds}`, "disabled", "wait 0.2"],
      expect: ["auto completes", "no tip-over"],
      routine: r.id,
    });
  if (scenariosJson !== undefined) {
    try {
      const value = JSON.parse(scenariosJson);
      const list = Array.isArray(value) ? value : value?.scenarios;
      if (!Array.isArray(list)) throw new Error('Expected { "scenarios": [...] }.');
      list.forEach((s: Partial<Scenario>, i: number) => {
        try {
          if (typeof s?.name !== "string" || !s.name.trim()) throw new Error("needs a name");
          if (!Array.isArray(s.steps) || !s.steps.every((x) => typeof x === "string")) throw new Error("steps must be a list of lines");
          compileSteps(s.steps);
          const expect = Array.isArray(s.expect) ? s.expect.filter((x): x is string => typeof x === "string") : [];
          expect.forEach((e) => parseExpectation(e));
          // Runs and their logs are kept by id: names that differ only in punctuation get their own.
          const slug = `custom-${s.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
          let id = slug;
          for (let n = 2; scenarios.some((x) => x.id === id); n++) id = `${slug}-${n}`;
          scenarios.push({
            id,
            name: s.name,
            group: "custom",
            alliance: s.alliance === "red" ? "red" : "blue",
            field: s.field !== false,
            steps: s.steps,
            expect,
          });
        } catch (e) {
          errors.push(`scenarios.json #${i + 1}: ${(e as Error).message}`);
        }
      });
    } catch (e) {
      errors.push(`scenarios.json: ${(e as Error).message}`);
    }
  }
  return { scenarios, errors };
}

/** The probe's input for one scenario. */
export const probeInput = (s: Scenario) => ({ alliance: s.alliance, field: s.field, steps: compileSteps(s.steps) });

export type Expectation =
  | { kind: "state"; machine: string; state: string; by?: number; at?: number; never?: boolean }
  | { kind: "auto-completes" }
  | { kind: "no-tip" }
  | { kind: "no-collisions" }
  | { kind: "battery"; volts: number }
  | { kind: "value"; channel: string; op: "is" | "above" | "below"; value: string; by?: number; at?: number; never?: boolean }
  | { kind: "near"; radius: number; x: number; y: number; by?: number; at?: number };

export function parseExpectation(text: string): Expectation {
  const t = text.trim();
  if (/^auto completes$/i.test(t)) return { kind: "auto-completes" };
  if (/^no tip-?over$/i.test(t)) return { kind: "no-tip" };
  if (/^no collisions$/i.test(t)) return { kind: "no-collisions" };
  let m = /^battery stays above ([\d.]+)\s*V$/i.exec(t);
  if (m) return { kind: "battery", volts: Number(m[1]) };
  m = /^value (.+?) (never )?(is|above|below) (\S+?)(?: (by|at) ([\d.]+)\s*s)?$/i.exec(t);
  if (m) {
    if (m[2] && m[5]) throw new Error(`"${t}": "never" checks the whole run; leave out "${m[5]} ${m[6]} s".`);
    const op = m[3].toLowerCase() as "is" | "above" | "below";
    if (op !== "is" && !Number.isFinite(Number(m[4]))) throw new Error(`"${t}": ${op} needs a number.`);
    return { kind: "value", channel: m[1].replace(/^"(.*)"$/, "$1"), op, value: m[4].replace(/^"(.*)"$/, "$1"), ...(m[2] ? { never: true } : {}), ...(m[5] ? { [m[5].toLowerCase()]: Number(m[6]) } : {}) };
  }
  m = /^robot within ([\d.]+)\s*m of \(?\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)?(?: (by|at) ([\d.]+)\s*s)?$/i.exec(t);
  if (m) return { kind: "near", radius: Number(m[1]), x: Number(m[2]), y: Number(m[3]), ...(m[4] ? { [m[4].toLowerCase()]: Number(m[5]) } : {}) };
  m = /^(.+?) is (\S+) (by|at) ([\d.]+)\s*s$/i.exec(t);
  if (m) return { kind: "state", machine: m[1], state: m[2], [m[3].toLowerCase()]: Number(m[4]) };
  m = /^(.+?) reaches (\S+)$/i.exec(t);
  if (m) return { kind: "state", machine: m[1], state: m[2] };
  m = /^(.+?) never (\S+)$/i.exec(t);
  if (m) return { kind: "state", machine: m[1], state: m[2], never: true };
  throw new Error(`Can't read expectation "${t}". Expectations: ${EXPECT_HELP}`);
}

export interface Physics {
  tippedOver?: boolean;
  brownedOut?: boolean;
  hits?: string[];
  minBatteryVolts?: number;
  maxTotalCurrent?: number;
  end?: [number, number, number];
}

/** A `wait until` step as the probe ran it. */
export interface WaitResult {
  text: string;
  /** Scenario seconds the wait started, and when it came true. */
  from: number;
  met: boolean;
  time?: number;
  topic?: string;
  last?: unknown;
}

/** A logged channel a `value` expectation reads: every change, seconds from the scenario's start. */
export interface Signal {
  channel: string;
  changes: { time: number; value: number | boolean | string }[];
}

/** A channel the scenario outcome is judged and compared on. */
export interface Track {
  name: string;
  channel: string;
  /** Value changes, seconds from the scenario's start. */
  changes: { time: number; value: string }[];
}

export interface Outcome {
  tracks: Track[];
  poses: { time: number; x: number; y: number; heading: number }[];
  autoStatus?: string;
  physics?: Physics;
  /** `wait until` steps, from the probe. */
  waits?: WaitResult[];
  /** Channels `value` expectations read, by the channel text the expectation names. */
  signals?: Record<string, Signal | null>;
  /** Scenario seconds since the log started (the robot program's boot). */
  offset: number;
  /** Scenario seconds when the log's first sample was written; anything earlier is not in it. */
  logStart?: number;
  duration: number;
}

/**
 * A run's poses split where the pose jumped instead of driving: an odometry reset (the auto setting
 * its start pose) or a gap in the log. Drawn as separate lines, so the replay doesn't draw a line
 * across the field from where the robot sat to the auto's start. Same rule as `poseTrail` in plot.ts.
 */
export function poseSegments<P extends { time: number; x: number; y: number }>(poses: P[]): P[][] {
  const segments: P[][] = [];
  let current: P[] = [];
  for (const p of poses) {
    const last = current[current.length - 1];
    if (last) {
      const d = Math.hypot(p.x - last.x, p.y - last.y);
      const dt = p.time - last.time;
      if (d > 0.4 && (dt <= 0 || dt > 0.25 || d / dt > 8)) {
        segments.push(current);
        current = [];
      }
    }
    current.push(p);
  }
  if (current.length) segments.push(current);
  return segments.filter((seg) => seg.length > 1);
}

const STATUS_CHANNEL = /Mayhem\/Auto\/Status$/;
const plainId = (id: string) => id.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase());
/** Every machine's state (Mayhem's `Mayhem/States/<id>/state`, or a manifest's state channel), the drive mode and the auto status: what a driver would notice. */
function trackChannels(recording: Recording, machines: MachineManifest[]): { name: string; channel: string }[] {
  const out: { name: string; channel: string }[] = [];
  const seen = new Set<string>();
  for (const c of recording.channels) {
    const m = /^\/?(?:RealOutputs\/)?Mayhem\/States\/([^/]+)\/state$/.exec(c.name);
    if (!m || !c.samples.length || seen.has(m[1])) continue;
    seen.add(m[1]);
    out.push({ name: machines.find((x) => x.id === m[1])?.name ?? plainId(m[1]), channel: c.name });
  }
  for (const m of machines) {
    if (seen.has(m.id) || !m.stateChannel) continue;
    const c = recording.channels.find((x) => x.name === m.stateChannel || x.name.endsWith(m.stateChannel!));
    if (c) out.push({ name: m.name, channel: c.name });
  }
  for (const c of recording.channels)
    if (!c.name.startsWith("NT:") && (/RealOutputs\/Drive\/?Mode$/.test(c.name) || STATUS_CHANNEL.test(c.name)))
      out.push({ name: STATUS_CHANNEL.test(c.name) ? "Auto status" : "Drive mode", channel: c.name });
  return out.filter((t, i) => out.findIndex((o) => o.channel === t.channel) === i);
}

/** The robot's position: the simulated true pose when logged, else the logged robot pose. */
function poseChannels(recording: Recording) {
  const named = (re: RegExp) => recording.channels.find((c) => !c.name.startsWith("NT:") && re.test(c.name) && c.samples.length);
  const x = named(/Sim\/RobotPose\/x$/) ?? named(/RealOutputs\/.*Robot\/?Pose\/x$/i) ?? named(/RealOutputs\/(?!Vision|ShotCalculator).*Pose\/x$/i);
  if (!x) return undefined;
  const prefix = x.name.slice(0, -1);
  const get = (n: string) => recording.channels.find((c) => c.name === prefix + n);
  return { x, y: get("y"), heading: get("heading") ?? get("rotation"), qw: get("qw"), qz: get("qz") };
}

/** The scenario's outcome from its log: state timelines, path and auto status. */
export function outcomeOf(recording: Recording, machines: MachineManifest[], physics?: Physics, durationHint?: number, extra: { channels?: string[]; waits?: WaitResult[] } = {}): Outcome {
  // The harness's clock starts with the robot program, at the scenario's start.
  const firsts = recording.channels.flatMap((c) => (c.samples.length ? [c.samples[0].time] : []));
  const offset = Math.min(...firsts.concat([0]));
  // When the log began recording the state machines (metadata written at boot doesn't count).
  const machineStart = Math.min(...recording.channels.filter((c) => /(^|\/)Mayhem\/States\//.test(c.name)).flatMap((c) => (c.samples.length ? [c.samples[0].time] : [])));
  const tracks: Track[] = trackChannels(recording, machines).map(({ name, channel }) => {
    const c = recording.channels.find((x) => x.name === channel)!;
    const changes: Track["changes"] = [];
    for (const s of c.samples) {
      const value = String(s.value);
      if (changes[changes.length - 1]?.value !== value) changes.push({ time: s.time - offset, value });
    }
    return { name, channel, changes };
  });
  const p = poseChannels(recording);
  const poses: Outcome["poses"] = [];
  if (p?.y) {
    let last = -Infinity;
    for (const s of p.x.samples) {
      if (s.time - last < 0.1 || typeof s.value !== "number") continue;
      const y = valueAt(p.y, s.time);
      if (typeof y !== "number") continue;
      const h = p.heading && valueAt(p.heading, s.time);
      const qw = p.qw && valueAt(p.qw, s.time),
        qz = p.qz && valueAt(p.qz, s.time);
      const heading = typeof h === "number" ? h : typeof qw === "number" && typeof qz === "number" ? 2 * Math.atan2(qz, qw) : 0;
      poses.push({ time: s.time - offset, x: s.value, y, heading });
      last = s.time;
    }
  }
  const status = recording.channels.find((c) => !c.name.startsWith("NT:") && STATUS_CHANNEL.test(c.name));
  const end = Math.max(...recording.channels.flatMap((c) => (c.samples.length ? [c.samples[c.samples.length - 1].time] : [])).concat([0]));
  return {
    tracks,
    poses,
    ...(status?.samples.length ? { autoStatus: String(status.samples[status.samples.length - 1].value) } : {}),
    ...(physics ? { physics } : {}),
    ...(extra.waits?.length ? { waits: extra.waits } : {}),
    ...(extra.channels?.length ? { signals: Object.fromEntries(extra.channels.map((q) => [q, signalOf(recording, q, offset)])) } : {}),
    offset,
    ...(machineStart < Infinity ? { logStart: machineStart - offset } : {}),
    duration: durationHint ?? end - offset,
  };
}

/** The channels a scenario's `value` expectations read. */
export function signalQueries(s: Scenario): string[] {
  const out = new Set<string>();
  for (const line of s.expect) {
    try {
      const e = parseExpectation(line);
      if (e.kind === "value") out.add(e.channel);
    } catch {
      // reported by checkExpectations
    }
  }
  return [...out];
}

/** The logged channel a `value` expectation names: exact, then by its ending, then containing it. */
export function findChannel(recording: Recording, query: string) {
  const q = query.replace(/^\/+/, "");
  const usable = recording.channels.filter((c) => !c.name.startsWith("NT:") && c.samples.length && ["number", "boolean", "string"].includes(typeof c.samples[0].value));
  return (
    usable.find((c) => c.name === query || c.name === `/${q}`) ??
    usable.find((c) => c.name.endsWith(`/${q}`)) ??
    usable.find((c) => c.name.toLowerCase().endsWith(`/${q.toLowerCase()}`)) ??
    usable.find((c) => c.name.toLowerCase().includes(q.toLowerCase()))
  );
}

function signalOf(recording: Recording, query: string, offset: number): Signal | null {
  const c = findChannel(recording, query);
  if (!c) return null;
  const changes: Signal["changes"] = [];
  for (const s of c.samples) {
    const value = s.value as number | boolean | string;
    if (changes.length && changes[changes.length - 1].value === value) continue;
    changes.push({ time: s.time - offset, value });
  }
  return { channel: c.name, changes };
}

const valueMatches = (v: number | boolean | string, op: "is" | "above" | "below", want: string) => {
  const n = typeof v === "number" ? v : typeof v === "boolean" ? Number(v) : NaN;
  if (op === "above") return n > Number(want);
  if (op === "below") return n < Number(want);
  if (typeof v === "number" && Number.isFinite(Number(want))) return Math.abs(v - Number(want)) <= 1e-6 * Math.max(1, Math.abs(Number(want)));
  return String(v).toLowerCase() === want.toLowerCase();
};
const show = (v: unknown) => (typeof v === "number" ? String(Math.round(v * 1000) / 1000) : String(v));

/** State of a track at a scenario time. */
const stateAt = (t: Track, time: number) => [...t.changes].reverse().find((c) => c.time <= time + 1e-6)?.value;

export interface Check {
  text: string;
  pass: boolean;
  detail: string;
}

export function checkExpectations(s: Scenario, o: Outcome, machines: MachineManifest[]): Check[] {
  const stutter: Check[] = o.tracks.flatMap((t) => {
    const f = flapping(t);
    return f ? [{ text: `${t.name} doesn't flicker`, pass: false, detail: `Flips between ${f.values.join(" and ")} ${f.count} times (${f.from.toFixed(1)}–${f.to.toFixed(1)} s)` }] : [];
  });
  const waits: Check[] = (o.waits ?? []).map((w) => ({
    text: w.text,
    pass: w.met,
    detail: w.met ? `Came true at ${(w.time ?? 0).toFixed(2)} s` : w.topic ? `Never came true (${w.topic} was ${show(w.last)} at the end)` : "No NetworkTables topic matches it",
  }));
  return [...stutter, ...waits, ...s.expect.map((text) => {
    let e: Expectation;
    try {
      e = parseExpectation(text);
    } catch (err) {
      return { text, pass: false, detail: (err as Error).message };
    }
    if (e.kind === "auto-completes")
      return { text, pass: /complet/i.test(o.autoStatus ?? ""), detail: `Auto status: ${o.autoStatus ?? "not logged"}` };
    if (e.kind === "no-tip") return { text, pass: o.physics ? !o.physics.tippedOver : true, detail: o.physics ? (o.physics.tippedOver ? "Tipped over" : "Stayed upright") : "No physics data" };
    if (e.kind === "no-collisions") {
      const hits = o.physics?.hits ?? [];
      return { text, pass: hits.length === 0, detail: hits.length ? hits.slice(0, 3).join("; ") : "No hits" };
    }
    if (e.kind === "value") {
      const sig = o.signals?.[e.channel];
      if (!sig) return { text, pass: false, detail: o.signals ? `No logged channel matches "${e.channel}"` : "Not read from this run's log" };
      const what = `${e.op} ${e.value}`;
      const first = sig.changes.find((c) => valueMatches(c.value, e.op, e.value));
      if (e.never) return { text, pass: !first, detail: first ? `${sig.channel} was ${show(first.value)} at ${first.time.toFixed(2)} s` : `${sig.channel} never ${what}` };
      if (e.at !== undefined) {
        const now = [...sig.changes].reverse().find((c) => c.time <= e.at! + 1e-6);
        return { text, pass: !!now && valueMatches(now.value, e.op, e.value), detail: `${sig.channel} at ${e.at} s: ${now ? show(now.value) : "nothing logged"}` };
      }
      const pass = !!first && (e.by === undefined || first.time <= e.by + 1e-6);
      const range = sig.changes.filter((c) => typeof c.value === "number").map((c) => c.value as number);
      const seen = range.length ? `ranged ${show(Math.min(...range))} to ${show(Math.max(...range))}` : `was ${[...new Set(sig.changes.map((c) => show(c.value)))].slice(0, 5).join(", ")}`;
      return { text, pass, detail: first ? `${sig.channel} ${what} at ${first.time.toFixed(2)} s` : `${sig.channel} never ${what} (${seen})` };
    }
    if (e.kind === "near") {
      const dist = (p: Outcome["poses"][number]) => Math.hypot(p.x - e.x, p.y - e.y);
      if (!o.poses.length) return { text, pass: false, detail: "No robot pose logged" };
      if (e.at !== undefined) {
        const p = [...o.poses].reverse().find((q) => q.time <= e.at! + 1e-6) ?? o.poses[0];
        return { text, pass: dist(p) <= e.radius, detail: `At ${e.at} s: ${dist(p).toFixed(2)} m away (${p.x.toFixed(2)}, ${p.y.toFixed(2)})` };
      }
      const first = o.poses.find((p) => dist(p) <= e.radius);
      const closest = o.poses.reduce((b, p) => (dist(p) < dist(b) ? p : b));
      const pass = !!first && (e.by === undefined || first.time <= e.by + 1e-6);
      return { text, pass, detail: first ? `Within ${e.radius} m at ${first.time.toFixed(2)} s` : `Closest ${dist(closest).toFixed(2)} m, at ${closest.time.toFixed(2)} s (${closest.x.toFixed(2)}, ${closest.y.toFixed(2)})` };
    }
    if (e.kind === "battery") {
      const v = o.physics?.minBatteryVolts;
      return { text, pass: v === undefined || v >= e.volts, detail: v === undefined ? "No battery data" : `Lowest ${v.toFixed(2)} V` };
    }
    const machine = machines.find((m) => m.name.toLowerCase() === e.machine.toLowerCase() || m.id.toLowerCase() === e.machine.toLowerCase());
    const track = o.tracks.find((t) => t.name === machine?.name);
    if (!machine || !track) return { text, pass: false, detail: `No recorded state for "${e.machine}"` };
    const state = machine.states.find((x) => x.id.toLowerCase() === e.state.toLowerCase() || x.name.toLowerCase() === e.state.toLowerCase())?.id ?? e.state;
    const hits = track.changes.filter((c) => c.value === state);
    if (e.never) return { text, pass: hits.length === 0, detail: hits.length ? `Entered ${state} at ${hits[0].time.toFixed(2)} s` : `Never ${state}` };
    if (e.at !== undefined) {
      const now = stateAt(track, e.at);
      return { text, pass: now === state, detail: `At ${e.at} s: ${now ?? "nothing logged"}` };
    }
    const first = hits[0];
    const pass = !!first && (e.by === undefined || first.time <= e.by + 1e-6);
    return { text, pass, detail: first ? `Reached ${state} at ${first.time.toFixed(2)} s` : `Never reached ${state}` };
  })];
}

/** Rapid back-and-forth (a state flipping every few loops), which a driver sees as stutter. */
export function flapping(t: Track): { values: string[]; count: number; from: number; to: number } | undefined {
  let best: { values: string[]; count: number; from: number; to: number } | undefined;
  let start = 0;
  for (let i = 1; i <= t.changes.length; i++) {
    const quick = i < t.changes.length && t.changes[i].time - t.changes[i - 1].time <= 0.1;
    if (quick) continue;
    const run = t.changes.slice(start, i);
    if (run.length >= 6 && (!best || run.length > best.count))
      best = { values: [...new Set(run.map((c) => c.value))], count: run.length, from: run[0].time, to: run[run.length - 1].time };
    start = i;
  }
  return best;
}

/** A track's changes in words, with long flapping runs collapsed. */
export function describeTrack(t: Track, limit = 10): string {
  const parts: string[] = [];
  for (let i = 0; i < t.changes.length; ) {
    let j = i + 1;
    while (j < t.changes.length && t.changes[j].time - t.changes[j - 1].time <= 0.1) j++;
    const run = t.changes.slice(i, j);
    if (run.length >= 6) parts.push(`flips between ${[...new Set(run.map((c) => c.value))].join(" and ")} ${run.length} times (${run[0].time.toFixed(1)}–${run[run.length - 1].time.toFixed(1)} s)`);
    else parts.push(...run.map((c) => `${c.value} (${c.time.toFixed(1)} s)`));
    i = j;
  }
  return parts.length > limit ? [...parts.slice(0, limit - 2), `… ${parts.length - limit + 1} more`, parts[parts.length - 1]].join(" → ") : parts.join(" → ");
}

/** Same steps at different times: "same steps, up to 1.2 s later". */
function shiftText(shifts: number[]) {
  const worst = shifts.reduce((w, d) => (Math.abs(d) > Math.abs(w) ? d : w), 0);
  return `same steps, up to ${Math.abs(worst).toFixed(1)} s ${worst > 0 ? "later" : "earlier"}`;
}

/** Different steps, in a few words: what is new, what is gone, flickering. */
function stepsText(before: Track, after: Track) {
  const was = new Set(before.changes.map((c) => c.value)),
    now = new Set(after.changes.map((c) => c.value));
  const parts: string[] = [];
  const flap = flapping(after);
  if (flap && !flapping(before)) parts.push(`now flickers between ${flap.values.join(" and ")} (${flap.from.toFixed(1)} s)`);
  const added = [...now].filter((v) => !was.has(v)),
    gone = [...was].filter((v) => !now.has(v));
  if (added.length) parts.push(`now also ${added.slice(0, 4).join(", ")}${added.length > 4 ? "…" : ""}`);
  if (gone.length) parts.push(`no longer ${gone.slice(0, 4).join(", ")}${gone.length > 4 ? "…" : ""}`);
  if (!parts.length) parts.push(`different steps (${before.changes.length} before, ${after.changes.length} now)`);
  return parts.join("; ");
}

/**
 * Changes one run logged that the other run's log could not have seen are not steps: the starting
 * state recorded at the scenario's start (Mayhem 0.15 on; older logs began at the first
 * transition), and anything before the other run's log began (states are logged on change, so a
 * log that opened late missed them).
 */
function withoutUnseenStart(a: Track, aStart: number, b: Track, bStart: number, tolerance: number): [Track, Track] {
  const unseen = (t: Track, other: Track, otherStart: number) => {
    const otherFirst = other.changes[0]?.time ?? Infinity;
    let i = 0;
    while (i < t.changes.length && t.changes[i].time < otherFirst - 1e-6 && (t.changes[i].time < otherStart - 1e-6 || (i === 0 && t.changes[i].time <= tolerance))) i++;
    return i;
  };
  const i = unseen(a, b, bStart),
    j = unseen(b, a, aStart);
  // The first record of the other run, when it only repeats the state this run was already in, is not a step either.
  const repeats = (t: Track, n: number, other: Track) => (n && other.changes[0]?.value === t.changes[n - 1].value ? 1 : 0);
  const trim = (t: Track, n: number) => (n ? { ...t, changes: t.changes.slice(n) } : t);
  return [trim(a, i + repeats(b, j, a)), trim(b, j + repeats(a, i, b))];
}

/** Two runs of the same scenario behave the same when every track goes through the same values at about the same times. */
export function compareOutcomes(before: Outcome, after: Outcome, tolerance = 0.15): { same: boolean; differences: string[] } {
  const differences: string[] = [];
  const names = [...new Set([...before.tracks, ...after.tracks].map((t) => t.name))];
  for (const name of names) {
    let a = before.tracks.find((t) => t.name === name),
      b = after.tracks.find((t) => t.name === name);
    const text = (t?: Track) => (t ? describeTrack(t, 6) : "not logged");
    if (!a || !b) {
      differences.push(`${name}: ${text(a)} ⇒ ${text(b)}`);
      continue;
    }
    [a, b] = withoutUnseenStart(a, before.logStart ?? 0, b, after.logStart ?? 0, tolerance);
    const sameValues = a.changes.length === b.changes.length && a.changes.every((c, i) => c.value === b.changes[i].value);
    const shifts = sameValues ? a.changes.map((c, i) => b.changes[i].time - c.time) : [];
    if (sameValues && shifts.every((d) => Math.abs(d) <= tolerance)) continue;
    differences.push(`${name}: ${sameValues ? shiftText(shifts) : stepsText(a, b)}`);
  }
  if ((before.autoStatus ?? "") !== (after.autoStatus ?? "")) differences.push(`Auto result: ${before.autoStatus ?? "—"} ⇒ ${after.autoStatus ?? "—"}`);
  // Where the robot drove: the largest gap between the two paths at the same moment.
  let worst = { gap: 0, time: 0 };
  for (const p of after.poses) {
    const q = before.poses.reduce<(typeof before.poses)[number] | undefined>((best, x) => (!best || Math.abs(x.time - p.time) < Math.abs(best.time - p.time) ? x : best), undefined);
    if (!q || Math.abs(q.time - p.time) > 0.15) continue;
    const gap = Math.hypot(p.x - q.x, p.y - q.y);
    if (gap > worst.gap) worst = { gap, time: p.time };
  }
  if (worst.gap > 0.25) differences.push(`Path: up to ${worst.gap.toFixed(2)} m from the old path (at ${worst.time.toFixed(1)} s)`);
  return { same: differences.length === 0, differences };
}

/**
 * A scenario's steps as what happens when: "Teleop" at 0 s, "Tap X" at 0.5 s, … (waits only move the
 * clock). A `wait until` takes as long as it took in `waits` (a run's), or its whole limit without one.
 */
export function stepTimeline(lines: string[], waits: WaitResult[] = []): { time: number; text: string }[] {
  const out: { time: number; text: string }[] = [];
  let t = 0,
    w = 0;
  for (const raw of lines) {
    let words = raw.trim().split(/\s+/);
    let who = "";
    if (/^operator$/i.test(words[0] ?? "")) {
      who = "Operator: ";
      words = words.slice(1);
    } else if (/^driver$/i.test(words[0] ?? "")) words = words.slice(1);
    else if (/^controller$/i.test(words[0] ?? "")) {
      who = `Controller ${words[1]}: `;
      words = words.slice(2);
    }
    const [verb, ...rest] = words;
    const v = verb?.toLowerCase();
    const at = (text: string) => out.push({ time: Math.round(t * 100) / 100, text: who + text });
    const until = /^wait until (.+)$/i.exec(raw.trim());
    if (until) {
      at(`Wait until ${until[1]}`);
      const run = waits[w++],
        limit = Number(/within ([\d.]+)/i.exec(raw)?.[1]) || 10;
      t = run?.met && run.time !== undefined ? run.time : t + limit;
    }
    else if (v === "wait") t += Number(rest[0]) || 0;
    else if (v === "teleop") at("Teleop");
    else if (v === "auto") at("Auto starts");
    else if (v === "disabled") at("Disabled");
    else if (v === "select") at(`Choose ${rest.slice(1).join(" ")}`);
    else if (v === "press") {
      at(`Tap ${rest[0]}`);
      t += 0.06;
    } else if (v === "hold") {
      at(`Hold ${rest[0]} for ${rest[1]} s`);
      t += Number(rest[1]) || 0;
    } else if (v === "down") at(`Press and keep holding ${rest[0]}`);
    else if (v === "up") at(`Let go of ${rest[0]}`);
    else if (v === "stick") at(`${rest[0] === "left" ? "Left" : "Right"} stick to ${rest[1]}, ${rest[2]}`);
    else if (v === "trigger") at(`${rest[0]?.toUpperCase()} trigger to ${rest[1]}`);
    else if (v === "estop") at(/off|clear/i.test(rest[0] ?? "") ? "E-stop cleared" : "E-stop");
    else if (v === "fms") at(rest[0]?.toLowerCase() === "on" ? "Field (FMS) attached" : "Field (FMS) detached");
    else if (v === "station") at(`Driver station ${rest[0]} ${rest[1]}`);
    else if (v === "set") at(`Sensor ${rest.join(" ")}`);
    else if (raw.trim()) at(who ? words.join(" ") : raw.trim().replace(/^./, (c) => c.toUpperCase()));
  }
  return out;
}

/** Sim proof differences about one machine: "<machine>: …" lines, with the scenario they came from. */
export function machineDifferences(results: { scenario: Scenario; differences: string[] }[], machine: string) {
  return results.flatMap((r) => r.differences.filter((d) => d.startsWith(`${machine}: `)).map((d) => ({ scenario: r.scenario, text: d.slice(machine.length + 2) })));
}
