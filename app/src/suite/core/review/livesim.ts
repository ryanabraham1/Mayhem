/**
 * Live sim: the robot's own simulation kept running (probe.cpp, MAYHEM_SESSION) and driven as it
 * runs, from the keyboard, a game controller, typed steps and "go to state". This file turns those
 * inputs into probe steps; the page runs the loop.
 */
import { conditionSignals, type MachineManifest } from "../machines.ts";
import type { Condition, Transition } from "../model.ts";
import { BUTTONS, type Button, type ProbeStep } from "./scenarios.ts";

export const AXES = ["leftX", "leftY", "rightX", "rightY", "leftTrigger", "rightTrigger"] as const;
export type Axis = (typeof AXES)[number];

/**
 * One Xbox controller's state, in the controller's own units: a stick pushed forward reads
 * negative Y, triggers are 0..1. LT and RT are the trigger axes, never in `buttons`.
 */
export interface Pad {
  buttons: Button[];
  axes: Record<Axis, number>;
}

export const idlePad = (): Pad => ({ buttons: [], axes: { leftX: 0, leftY: 0, rightX: 0, rightY: 0, leftTrigger: 0, rightTrigger: 0 } });

/** Keyboard driving, as [key, what it does] rows: the page's legend and `padFromKeys` read the same table. */
export const KEYS: { keys: string[]; label: string; does: string }[] = [
  { keys: ["w", "a", "s", "d"], label: "W A S D", does: "Drive (left stick)" },
  { keys: ["q", "e"], label: "Q E", does: "Turn (right stick)" },
  { keys: ["shift"], label: "Shift", does: "Half speed" },
  { keys: ["k"], label: "K", does: "A" },
  { keys: ["l"], label: "L", does: "B" },
  { keys: ["j"], label: "J", does: "X" },
  { keys: ["i"], label: "I", does: "Y" },
  { keys: ["u"], label: "U", does: "LB" },
  { keys: ["o"], label: "O", does: "RB" },
  { keys: ["n"], label: "N", does: "LT" },
  { keys: ["m"], label: "M", does: "RT" },
  { keys: ["arrowup", "arrowdown", "arrowleft", "arrowright"], label: "Arrows", does: "D-pad" },
  { keys: ["backspace"], label: "Backspace", does: "Back" },
  { keys: ["enter"], label: "Enter", does: "Start" },
];
const KEY_BUTTON: Record<string, Button> = {
  k: "A", l: "B", j: "X", i: "Y", u: "LB", o: "RB", n: "LT", m: "RT",
  arrowup: "Up", arrowdown: "Down", arrowleft: "Left", arrowright: "Right", backspace: "Back", enter: "Start",
};

/** Every key the keyboard map uses (lower case, as `KeyboardEvent.key.toLowerCase()`). */
export const DRIVE_KEYS = new Set(KEYS.flatMap((k) => k.keys));

/** The driver's controller from the keys held down (lower-case `KeyboardEvent.key`). */
export function padFromKeys(keys: Iterable<string>): Pad {
  const down = new Set([...keys].map((k) => k.toLowerCase()));
  const pad = idlePad();
  const scale = down.has("shift") ? 0.5 : 1;
  const axis = (minus: string, plus: string) => ((down.has(plus) ? 1 : 0) - (down.has(minus) ? 1 : 0)) * scale;
  pad.axes.leftY = axis("w", "s");
  pad.axes.leftX = axis("a", "d");
  pad.axes.rightX = axis("q", "e");
  return withButtons(pad, Object.entries(KEY_BUTTON).filter(([k]) => down.has(k)).map(([, b]) => b));
}

/** The browser Gamepad API's standard mapping (W3C "standard" layout, Xbox-style controllers). */
const STANDARD: (Button | undefined)[] = ["A", "B", "X", "Y", "LB", "RB", "LT", "RT", "Back", "Start", "LS", "RS", "Up", "Down", "Left", "Right"];
const DEADBAND = 0.08;
const dead = (v: number | undefined) => (v === undefined || Math.abs(v) < DEADBAND ? 0 : Math.max(-1, Math.min(1, v)));

/** A controller's state from the Gamepad API (`navigator.getGamepads()`), standard mapping. */
export function padFromGamepad(gp: { axes: readonly number[]; buttons: readonly { pressed: boolean; value: number }[] }): Pad {
  const pad = idlePad();
  pad.axes.leftX = dead(gp.axes[0]);
  pad.axes.leftY = dead(gp.axes[1]);
  pad.axes.rightX = dead(gp.axes[2]);
  pad.axes.rightY = dead(gp.axes[3]);
  pad.axes.leftTrigger = dead(gp.buttons[6]?.value);
  pad.axes.rightTrigger = dead(gp.buttons[7]?.value);
  const pressed = STANDARD.flatMap((b, i) => (b && b !== "LT" && b !== "RT" && gp.buttons[i]?.pressed ? [b] : []));
  return withButtons(pad, pressed);
}

/** `pad` with `buttons` also held (LT/RT become full triggers). */
export function withButtons(pad: Pad, buttons: Iterable<Button>): Pad {
  const out: Pad = { buttons: [...pad.buttons], axes: { ...pad.axes } };
  for (const b of buttons) {
    if (b === "LT") out.axes.leftTrigger = 1;
    else if (b === "RT") out.axes.rightTrigger = 1;
    else if (!out.buttons.includes(b)) out.buttons.push(b);
  }
  out.buttons.sort((a, b) => BUTTONS.indexOf(a) - BUTTONS.indexOf(b));
  return out;
}

/** Two sources on one controller (the keyboard and a game controller): any button, the larger push. */
export function mergePads(a: Pad, b: Pad): Pad {
  const out = withButtons(a, b.buttons);
  for (const axis of AXES) if (Math.abs(b.axes[axis]) > Math.abs(out.axes[axis])) out.axes[axis] = b.axes[axis];
  return out;
}

const DPAD: Button[] = ["Up", "Right", "Down", "Left"];

/** The probe steps that take controller `port` from `before` to `after`. */
export function padSteps(before: Pad, after: Pad, port = 0): ProbeStep[] {
  const controller = port ? { controller: port } : {};
  const steps: ProbeStep[] = [];
  for (const axis of AXES)
    if (Math.abs(after.axes[axis] - before.axes[axis]) > 1e-3) steps.push({ kind: "axis", axis, value: Math.round(after.axes[axis] * 1000) / 1000, ...controller });
  // The D-pad is one POV angle: releasing one direction while another is held would center it.
  const pov = (p: Pad) => DPAD.find((b) => p.buttons.includes(b));
  const [was, now] = [pov(before), pov(after)];
  for (const b of after.buttons.length || before.buttons.length ? BUTTONS : []) {
    if (b === "LT" || b === "RT" || DPAD.includes(b)) continue;
    const [x, y] = [before.buttons.includes(b), after.buttons.includes(b)];
    if (x !== y) steps.push({ kind: "button", button: b, down: y, ...controller });
  }
  if (was !== now) steps.push(now ? { kind: "button", button: now, down: true, ...controller } : { kind: "button", button: was!, down: false, ...controller });
  return steps;
}

/** Turns wall-clock time into whole 20 ms robot loops, carrying the remainder to the next tick. */
export function loopsFor(elapsed: number, carry: number): { seconds: number; carry: number } {
  // Recover short rendering stalls over several requests without sending a huge
  // batch of steps. After suspension discard the backlog instead of fast-forwarding.
  const total = elapsed > 1 ? 0.25 : Math.min(1, carry + Math.max(0, elapsed));
  const loops = Math.min(12, Math.floor(total / 0.02 + 1e-9));
  return { seconds: Math.round(loops * 2) / 100, carry: total - loops * 0.02 };
}

/** What a live session answers after each request (probe.cpp, Runner::Snapshot). */
export interface LiveState {
  time: number;
  mode: "disabled" | "teleop" | "auto";
  matchTime: number;
  estop: boolean;
  /** Each machine's state, by machine id. */
  states: Record<string, string>;
  pose?: { x: number; y: number; heading: number };
  physics?: { tippedOver?: boolean; brownedOut?: boolean; hits?: number; minBatteryVolts?: number; shotsFired?: number; intaked?: number; scoredOwnHub?: number } | null;
  values?: Record<string, unknown>;
  waits?: { text: string; met: boolean; time?: number; from: number; last?: unknown; topic?: string }[];
  /** WPILib simulated devices by name, then value (`>name` the robot reads, `<name` it writes). */
  devices?: Record<string, Record<string, unknown>>;
  error?: string;
}

// "Go to state": a route through a machine's transitions, and the buttons that take each one.

/** Driver input names start with the button: "A held (shoot)", "Left trigger held (outtake)". */
const SPOKEN: [RegExp, string][] = [
  [/^left trigger/i, "LT"],
  [/^right trigger/i, "RT"],
  [/^left bumper/i, "LB"],
  [/^right bumper/i, "RB"],
  [/^(d-?pad|pov) up/i, "Up"],
  [/^(d-?pad|pov) down/i, "Down"],
  [/^(d-?pad|pov) left/i, "Left"],
  [/^(d-?pad|pov) right/i, "Right"],
  [/^back\b/i, "Back"],
  [/^start\b/i, "Start"],
  [/^([ABXY])\b/, "$1"],
];

/** The controller button a driver input's name starts with ("A held (shoot)" is A), if any. */
export function buttonOfInput(name: string): Button | undefined {
  for (const [re, button] of SPOKEN) {
    const hit = re.exec(name);
    if (hit) return button.replace("$1", hit[1] ?? "") as Button;
  }
  return undefined;
}

/** An input that fires when its button comes up ("Left bumper released"). */
const isRelease = (name: string) => /\breleased?\b/i.test(name);

/** What each controller button does, from the machines' driver inputs: A → ["shoot"]. */

export function buttonPurposes(machines: MachineManifest[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of machines)
    for (const i of m.inputs) {
      const key = i.category === "operator" ? buttonOfInput(i.name) : undefined;
      // A bare "Left bumper released" is the end of the press's job, not another job.
      if (!key || (isRelease(i.name) && !i.name.includes("("))) continue;
      const what = /\(([^)]+)\)/.exec(i.name)?.[1] ?? i.name;
      out.set(key, [...new Set([...(out.get(key) ?? []), what])]);
    }
  return out;
}

/** How an input is used: held down for as long as it counts, or tapped (a toggle or an event). */
export const isHeld = (name: string) => /\bheld\b|\bwhile\b|\bhold/i.test(name);

export interface StatePlan {
  /** The states passed through, starting where the machine is now. */
  route: string[];
  /** Step lines (scenarios.ts) to run: taps, holds and a wait for each state on the route. */
  steps: string[];
  /** Buttons left held down: the state lasts only while they are. */
  holds: Button[];
  /** What the route needs that no button gives (a sensor, the auto, …), by input name. */
  needs: string[];
  /** The route presses buttons or needs "Robot enabled": switch to teleop first if it's disabled (a disabled robot ignores the controller). */
  enable: boolean;
}

/** Inputs a condition needs true, choosing among `any` alternatives the one buttons can do. */
function needed(c: Condition, pressable: (key: string) => boolean): string[] {
  if (c.kind === "signal") return (c.op === "eq" && c.value === true) || (c.op === "gt" && Number(c.value) >= 0) ? [c.key] : [];
  if (c.kind === "not" || c.kind === "always") return [];
  const parts = c.conditions.map((x) => needed(x, pressable));
  if (c.kind === "all") return [...new Set(parts.flat())];
  return parts.find((p) => p.every(pressable)) ?? parts.find((p) => p.length) ?? [];
}

const leaves = (t: Transition, state: string, states: string[]) =>
  t.from === state || (t.from === "*" && t.to !== state && !(t as { except?: string[] }).except?.includes(state) && states.includes(state));

/**
 * How to take `machine` from `from` to `target` with the controller: the route with the fewest
 * transitions that need something no button gives, then the fewest transitions. Undefined when no
 * transition reaches it. "Robot enabled" is satisfied by switching to teleop first.
 */
export function planToState(machine: MachineManifest, from: string, target: string): StatePlan | undefined {
  if (from === target) return { route: [from], steps: [], holds: [], needs: [], enable: false };
  const states = machine.states.map((s) => s.id);
  const inputs = new Map(machine.inputs.map((i) => [i.key, i]));
  const button = (key: string) => {
    const input = inputs.get(key);
    return input && (input.category === "operator" || input.category === undefined) ? buttonOfInput(input.name) : undefined;
  };
  const enabled = (key: string) => /enabled/i.test(key) || /enabled/i.test(inputs.get(key)?.name ?? "");
  const pressable = (key: string) => !!button(key) || enabled(key);
  // Dijkstra on (needs no button: 100, else 1) per transition.
  const best = new Map<string, { cost: number; path: { t: Transition; keys: string[] }[] }>([[from, { cost: 0, path: [] }]]);
  const open = [from];
  while (open.length) {
    open.sort((a, b) => best.get(a)!.cost - best.get(b)!.cost);
    const state = open.shift()!;
    const here = best.get(state)!;
    for (const t of machine.transitions) {
      if (!leaves(t, state, states) || t.to === state) continue;
      const keys = needed(t.condition, pressable);
      const cost = here.cost + (keys.every(pressable) ? 1 : 100);
      if (cost < (best.get(t.to)?.cost ?? Infinity)) {
        best.set(t.to, { cost, path: [...here.path, { t, keys }] });
        if (!open.includes(t.to)) open.push(t.to);
      }
    }
  }
  const found = best.get(target);
  if (!found) return undefined;
  // Buttons whose release takes the machine out of `state` ("INTAKE -> STOW: Left bumper
  // released"): that state lasts only while the button is down, so a tap would leave it at once.
  const releasedOut = (state: string) =>
    machine.transitions
      .filter((t) => leaves(t, state, states) && t.to !== state)
      .flatMap((t) => conditionSignals(t.condition))
      .filter((key) => isRelease(inputs.get(key)?.name ?? key))
      .map(button);
  const steps: string[] = [];
  const holds: Button[] = [];
  const needs: string[] = [];
  let enable = false;
  for (const [i, { t, keys }] of found.path.entries()) {
    // The states this press must keep the machine in: this one and the rest of the route.
    const ahead = found.path.slice(i).map((p) => p.t.to);
    for (const key of keys) {
      const b = button(key);
      const name = inputs.get(key)?.name ?? key;
      if (b) {
        enable = true;
        if (!isHeld(name) && !ahead.some((s) => releasedOut(s).includes(b))) steps.push(`press ${b}`);
        else if (!holds.includes(b)) {
          holds.push(b);
          steps.push(`down ${b}`);
        }
      } else if (enabled(key)) enable = true;
      else if (!needs.includes(name)) needs.push(name);
    }
    steps.push(`wait until ${machine.id} is ${t.to} within 3 s`);
  }
  return { route: [from, ...found.path.map((p) => p.t.to)], steps, holds, needs, enable };
}

// The 3D view: the same channels the 3D replay reads from a log (changes/sim3d.ts), read live.

/** Topics the live 3D view asks the probe for each tick (substring of the NT topic name). */
export const SCENE_TOPICS = ["RealOutputs/Sim/"];

/** A pose in three.js order: position, then quaternion x, y, z, w. */
export interface LivePose3 {
  p: [number, number, number];
  q: [number, number, number, number];
}
export interface LiveScene {
  /** The simulated robot's true pose (Sim/RobotPose). */
  robot?: LivePose3;
  /** Its articulated parts, relative to the robot (Sim/Components). */
  components: LivePose3[];
  /** Pieces on the field and in the air, as x, y, z triples (Sim/Fuel, Sim/FlyingFuel); absent when the robot logs neither. */
  points?: Float32Array;
  /** 2025: every coral's pose, x, y, z, qw, qx, qy, qz each (Sim/Coral; the tube's axis is the pose's x); absent when not logged. */
  coral?: Float32Array;
  /** 2025: every algae, x, y, z each (Sim/Algae); absent when not logged. */
  algae?: Float32Array;
}

/** WPILib Pose3d structs (x, y, z, qw, qx, qy, qz each), as three.js poses. */
const poses = (v: number[]): LivePose3[] => {
  const out: LivePose3[] = [];
  for (let i = 0; i + 7 <= v.length; i += 7) out.push({ p: [v[i], v[i + 1], v[i + 2]], q: [v[i + 4], v[i + 5], v[i + 6], v[i + 3]] });
  return out;
};

/** The scene from a live reply's `values` (probe.cpp sends structs as `{ doubles }`). */
export function liveScene(values: Record<string, unknown> | undefined, previous?: LiveScene): LiveScene {
  const keys = Object.keys(values ?? {});
  /** A topic's doubles, or undefined when the robot does not publish it. */
  const read = (name: string) => {
    const key = keys.find((k) => k.endsWith(`RealOutputs/Sim/${name}`));
    const v = key ? (values![key] as { doubles?: unknown }) : undefined;
    return Array.isArray(v?.doubles) ? (v.doubles as number[]) : undefined;
  };
  // Keep complete tuples from each topic. Compare at GPU precision before allocating a new
  // buffer so a stationary field needs neither new instance matrices nor a redraw.
  function pieces(old: Float32Array | undefined, stride: number, a?: number[], b?: number[]) {
    if (!a && !b) return undefined;
    const n = a ? a.length - a.length % stride : 0;
    const m = b ? b.length - b.length % stride : 0;
    const value = (i: number) => i < n ? a![i] : b![i - n];
    if (old?.length === n + m) {
      let i = 0;
      while (i < old.length && old[i] === Math.fround(value(i))) i++;
      if (i === old.length) return old;
    }
    const out = new Float32Array(n + m);
    for (let i = 0; i < out.length; i++) out[i] = value(i);
    return out;
  }
  const points = pieces(previous?.points, 3, read("Fuel"), read("FlyingFuel"));
  const coral = pieces(previous?.coral, 7, read("Coral"));
  const algae = pieces(previous?.algae, 3, read("Algae"));
  const robot = poses(read("RobotPose") ?? [])[0];
  const components = poses(read("Components") ?? []);
  const same = (a?: LivePose3, b?: LivePose3) => a === b || (!!a && !!b &&
    a.p.every((v, i) => v === b.p[i]) && a.q.every((v, i) => v === b.q[i]));
  if (previous && previous.points === points && previous.coral === coral && previous.algae === algae &&
      same(previous.robot, robot) && previous.components.length === components.length &&
      components.every((c, i) => same(c, previous.components[i]))) return previous;
  return { robot, components, points, coral, algae };
}
