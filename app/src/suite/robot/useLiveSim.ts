import { useCallback, useEffect, useRef, useState } from "react";
import type { MachineManifest } from "../core/machines.ts";
import { WORKTREE } from "../core/review/report.ts";
import { compileSteps, type Button, type ProbeStep } from "../core/review/scenarios.ts";
import { DRIVE_KEYS, idlePad, liveScene, loopsFor, mergePads, padFromGamepad, padFromKeys, padSteps, planToState, SCENE_TOPICS, withButtons, type LiveScene, type LiveState, type Pad } from "../core/review/livesim.ts";
import probe from "../core/review/probe.cpp?raw";
import { invoke } from "../native";
import { refreshSimRunning } from "../simRunning";

export type LiveStatus = "idle" | "building" | "starting" | "running" | "stopping" | "error";
export interface LiveEvent {
  time: number;
  text: string;
  tone?: "good" | "bad" | "warn";
}
export interface LiveOptions {
  alliance: "blue" | "red";
  field: boolean;
}

/** About 20 requests a second: each runs the robot loops that wall time says have passed. */
const TICK_MS = 50;
const TRAIL = 2000;

/** Where a keypress came from: typing in a box is not driving. */
const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/**
 * The robot code on this computer running in its own simulation, live: built with the probe,
 * started once, then stepped in real time while the keyboard, game controllers, typed steps and
 * "go to state" drive it (desktop only; probe.cpp MAYHEM_SESSION). The keyboard drives only while
 * `driving` (the live view is showing).
 */
export function useLiveSim(repo: string, driving = true) {
  const [status, setStatus] = useState<LiveStatus>("idle");
  // Other windows' Studio learns that this sim started or stopped (and so can connect to it) without waiting.
  useEffect(() => {
    if (status === "running" || status === "idle" || status === "error") refreshSimRunning();
  }, [status]);
  const [error, setError] = useState<string>();
  const [state, setState] = useState<LiveState>();
  const [trail, setTrail] = useState<{ x: number; y: number }[]>([]);
  const [events, setEvents] = useState<LiveEvent[]>([]);
  const [pads, setPads] = useState<{ driver: Pad; operator: Pad }>({ driver: idlePad(), operator: idlePad() });
  const [gamepads, setGamepads] = useState<string[]>([]);
  const [held, setHeld] = useState<{ button: Button; machine: string; port: number }[]>([]);
  const [paused, setPaused] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [log, setLog] = useState<string>();

  const session = useRef<string>(undefined);
  const run = useRef(0);
  const statusRef = useRef(status);
  statusRef.current = status;
  /** How the program was last started, to start it again on another robot's code. */
  const lastOptions = useRef<LiveOptions>(undefined);
  const keys = useRef(new Set<string>());
  const queue = useRef<{ label: string; steps: ProbeStep[] }[]>([]);
  const latest = useRef<LiveState>(undefined);
  const heldRef = useRef(held);
  heldRef.current = held;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const note = useCallback((text: string, tone?: LiveEvent["tone"]) => {
    setEvents((all) => [...all.slice(-199), { time: latest.current?.time ?? 0, text, tone }]);
  }, []);

  /** The 3D view's picture of the robot and pieces, updated every tick while it is showing. */
  const scene = useRef<LiveScene>(liveScene(undefined));
  const want3d = useRef(false);
  /** Simulated devices (WPILib SimDevices) and their values, read when asked for. */
  const [devices, setDevices] = useState<Record<string, Record<string, unknown>>>();
  const wantDevices = useRef(false);

  const send = async (id: string, steps: ProbeStep[]) => {
    const request = {
      steps,
      ...(want3d.current ? { read: SCENE_TOPICS } : {}),
      ...(wantDevices.current ? { devices: true } : {}),
    };
    wantDevices.current = false;
    return JSON.parse(await invoke<string>("sim_session_send", { id, request: JSON.stringify(request) })) as LiveState;
  };

  /** Applies a reply: the robot's state, its path, and what each `wait until` found. */
  const take = useCallback(
    (next: LiveState) => {
      if (next.error) note(next.error, "bad");
      if (typeof next.time !== "number") return;
      latest.current = next;
      setState(next);
      if (next.values) scene.current = liveScene(next.values, scene.current);
      if (next.devices) setDevices(next.devices);
      if (next.pose) {
        const p = next.pose;
        setTrail((t) => {
          const last = t[t.length - 1];
          return last && Math.hypot(last.x - p.x, last.y - p.y) < 0.02 ? t : [...t.slice(-TRAIL), { x: p.x, y: p.y }];
        });
      }
      for (const w of next.waits ?? []) {
        const what = w.text.replace(/^wait until /i, "").replace(/ within .*$/i, "");
        if (w.met) note(`${what}: yes, at ${w.time?.toFixed(2)} s`, "good");
        else note(`${what}: didn't happen${w.last !== undefined ? ` (still ${JSON.stringify(w.last)})` : ""}`, "bad");
      }
    },
    [note],
  );

  const loop = async (id: string, token: number) => {
    let sent = { driver: idlePad(), operator: idlePad() };
    let carry = 0;
    let last = performance.now();
    const window: { wall: number; sim: number }[] = [];
    while (run.current === token) {
      const began = performance.now();
      // Inputs: the keyboard and the first controller drive the driver's controller (port 0); a
      // second controller is the operator's (port 1). Buttons "go to state" holds stay down.
      const connected = typeof navigator !== "undefined" && navigator.getGamepads ? navigator.getGamepads().filter((g): g is Gamepad => !!g) : [];
      const names = connected.map((g) => g.id);
      setGamepads((old) => (old.join("\n") === names.join("\n") ? old : names));
      let driver = padFromKeys(keys.current);
      if (connected[0]) driver = mergePads(driver, padFromGamepad(connected[0]));
      driver = withButtons(driver, heldRef.current.filter((h) => h.port === 0).map((h) => h.button));
      const operator = withButtons(connected[1] ? padFromGamepad(connected[1]) : idlePad(), heldRef.current.filter((h) => h.port === 1).map((h) => h.button));
      const steps = [...padSteps(sent.driver, driver, 0), ...padSteps(sent.operator, operator, 1)];
      if (steps.length) setPads({ driver, operator });
      sent = { driver, operator };
      const actions = queue.current.splice(0);
      for (const a of actions) steps.push(...a.steps);
      const now = performance.now();
      const pausedTick = pausedRef.current;
      const loops = pausedTick ? { seconds: 0, carry: 0 } : loopsFor((now - last) / 1000, carry);
      last = now;
      carry = loops.carry;
      if (loops.seconds > 0) steps.push({ kind: "wait", seconds: loops.seconds });
      try {
        const next = await send(id, steps);
        if (run.current !== token) return;
        take(next);
        // Paused time is intentional, not a signal to lower 3D quality.
        if (pausedTick || pausedRef.current) {
          window.length = 0;
        } else {
          const wall = performance.now();
          window.push({ wall, sim: next.time });
          while (window.length > 2 && window[0].wall <= wall - 2000) window.shift();
          const elapsed = (wall - window[0].wall) / 1000;
          if (elapsed > 0.5) setSpeed((next.time - window[0].sim) / elapsed);
        }
      } catch (e) {
        if (run.current !== token) return;
        run.current++;
        session.current = undefined;
        // The program may still be running (a reply it could not read): end it.
        invoke("sim_session_stop", { id }).catch(() => undefined);
        setError(String(e));
        setStatus("error");
        return;
      }
      const spent = performance.now() - began;
      if (spent < TICK_MS) await new Promise((done) => setTimeout(done, TICK_MS - spent));
    }
  };

  /**
   * Builds the robot code on this computer with the probe and starts it, disabled, on the field.
   * `why` is noted first (a restart on another robot's code says so).
   */
  const start = async (options: LiveOptions, why?: string) => {
    if (!repo || (!why && status !== "idle" && status !== "error")) return;
    const token = ++run.current;
    lastOptions.current = options;
    setError(undefined);
    setLog(undefined);
    setTrail([]);
    setEvents(why ? [{ time: 0, text: why, tone: "warn" }] : []);
    setHeld([]);
    setPaused(false);
    setSpeed(1);
    queue.current = [];
    latest.current = undefined;
    setState(undefined);
    try {
      setStatus("building");
      const { dir } = await invoke<{ dir: string; cached: boolean }>("review_sim_prepare", { repo, rev: WORKTREE, probe });
      if (run.current !== token) return;
      setStatus("starting");
      const started = await invoke<{ id: string; folder: string; state: string }>("sim_session_start", { dir, alliance: options.alliance, field: options.field });
      if (run.current !== token) {
        void invoke("sim_session_stop", { id: started.id });
        return;
      }
      session.current = started.id;
      take(JSON.parse(started.state));
      note(`Started on the ${options.alliance} alliance${options.field ? ", on the field" : ""}. The robot is disabled.`);
      setStatus("running");
      void loop(started.id, token);
    } catch (e) {
      if (run.current !== token) return;
      setError(String(e));
      setStatus("error");
    }
  };

  /** Ends the program; its log is kept. */
  const stop = useCallback(async () => {
    const id = session.current;
    run.current++;
    session.current = undefined;
    if (!id) {
      setStatus("idle");
      return;
    }
    setStatus("stopping");
    try {
      const done = await invoke<{ log: string | null }>("sim_session_stop", { id });
      setLog(done.log ?? undefined);
    } catch (e) {
      setError(String(e));
    }
    setStatus("idle");
  }, []);

  // Leaving the page ends the program (and a build or start in progress). Coming back shows it
  // stopped, ready to start again, instead of a program that no longer runs.
  useEffect(
    () => () => {
      const id = session.current;
      const busy = statusRef.current === "building" || statusRef.current === "starting" || statusRef.current === "running";
      run.current++;
      session.current = undefined;
      if (id) void invoke("sim_session_stop", { id });
      if (busy) setStatus("idle");
    },
    [],
  );

  // Another robot's code (the open project switched): the program running is the last robot's, so
  // it ends, and starts again on this one when it was running.
  const startRef = useRef(start);
  startRef.current = start;
  const ranFor = useRef(repo);
  /** Start again once the new robot's code is known (a switch passes through "none" while it's looked up). */
  const resume = useRef<LiveOptions>(undefined);
  useEffect(() => {
    if (ranFor.current === repo) return;
    ranFor.current = repo;
    const id = session.current;
    if (lastOptions.current && (statusRef.current === "building" || statusRef.current === "starting" || statusRef.current === "running")) resume.current = lastOptions.current;
    run.current++;
    session.current = undefined;
    if (id) void invoke("sim_session_stop", { id });
    latest.current = undefined;
    queue.current = [];
    setState(undefined);
    setTrail([]);
    setHeld([]);
    setDevices(undefined);
    scene.current = liveScene(undefined);
    setStatus("idle");
    setEvents([]);
    const again = resume.current;
    if (!again || !repo) return;
    resume.current = undefined;
    void startRef.current(again, `Restarted on ${repo.replace(/[\\/]+$/, "").split(/[\\/]/).pop()}: the open project's robot code.`);
  }, [repo]);

  /** Runs step lines (scenarios.ts) at the next tick, in order. Says so when it can't read one, and runs none. */
  const steps = (lines: string[], label = lines.join(", ")) => {
    let compiled: ProbeStep[];
    try {
      compiled = compileSteps(lines);
    } catch (e) {
      return note(e instanceof Error ? e.message : String(e), "bad");
    }
    queue.current.push({ label, steps: compiled });
    note(label);
  };

  /** Presses and holds what takes `machine` to `target`, then waits for it. */
  const goTo = (machine: MachineManifest, target: string) => {
    const now = latest.current;
    const from = now?.states[machine.id] ?? machine.initial;
    const plan = planToState(machine, from, target);
    if (!plan) return note(`Nothing in ${machine.name} leads to ${target}.`, "bad");
    if (!plan.steps.length) return note(`${machine.name} is already ${target}.`);
    if (plan.needs.length) note(`${machine.name} → ${target} also needs ${plan.needs.join(", ")}, which no button gives.`, "warn");
    // This machine's earlier holds give way to the new route's.
    setHeld((h) => [
      ...h.filter((x) => x.machine !== machine.id || plan.holds.includes(x.button)),
      ...plan.holds.filter((b) => !h.some((x) => x.button === b && x.port === 0)).map((button) => ({ button, machine: machine.id, port: 0 })),
    ]);
    const lines = plan.enable && now?.mode === "disabled" ? ["teleop", ...plan.steps] : plan.steps;
    steps(lines, `Go to ${machine.name} ${target}: ${plan.route.join(" → ")}${plan.holds.length ? ` (holding ${plan.holds.join(", ")})` : ""}`);
  };

  const release = (button?: Button, port = 0) => setHeld((h) => (button ? h.filter((x) => x.button !== button || x.port !== port) : []));

  // Keyboard driving while the program runs and its view is showing.
  const live = status === "running" && driving;
  useEffect(() => {
    if (!live) return;
    const down = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (typing(e.target) || e.ctrlKey || e.metaKey || e.altKey || !DRIVE_KEYS.has(key)) return;
      e.preventDefault();
      keys.current.add(key);
    };
    const up = (e: KeyboardEvent) => {
      keys.current.delete(e.key.toLowerCase());
      if (e.key === "Shift") keys.current.delete("shift");
    };
    const blur = () => keys.current.clear();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
      keys.current.clear();
    };
  }, [live]);

  /** Holds a button on controller `port` down until released; holding it again releases it. */
  const hold = (button: Button, port = 0) =>
    setHeld((h) => (h.some((x) => x.button === button && x.port === port) ? h.filter((x) => x.button !== button || x.port !== port) : [...h, { button, machine: "", port }]));

  /** Turns the 3D data on or off (it is a few kB a tick, so only while the 3D view shows). */
  const show3d = useCallback((on: boolean) => void (want3d.current = on), []);

  return {
    status,
    error,
    state,
    trail,
    events,
    pads,
    gamepads,
    held,
    paused,
    setPaused,
    speed,
    log,
    scene,
    devices,
    start,
    stop,
    steps,
    goTo,
    hold,
    release,
    show3d,
    /** Reads the simulated devices at the next tick. */
    readDevices: () => void (wantDevices.current = true),
    clearTrail: () => setTrail([]),
    /** Adds a line to the events list. */
    note,
  };
}
export type LiveSim = ReturnType<typeof useLiveSim>;
