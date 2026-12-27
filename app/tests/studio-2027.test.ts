import { describe, expect, it } from "vitest";
import { LogData } from "../src/studio/core/source.ts";
import { indexWPILog } from "../src/studio/core/wpilog.ts";
import { writeMerged } from "../src/studio/core/merge.ts";
import { WPILogWriter } from "../src/studio/core/logwriter.ts";
import { joystickSource, joystickState, povAngle } from "../src/studio/core/joysticks.ts";
import { dashboardFor, isDriverStationLog } from "../src/studio/core/dsDashboard.ts";
import { alertGroup, alertGroups, alertSpans } from "../src/studio/core/graphData.ts";
import { metadataRows } from "../src/studio/core/metadata.ts";
import { matchPeriods } from "../src/studio/core/match.ts";
import { canonicalName, relatedSignals } from "../src/studio/core/related.ts";
import { loggedTimes, measures, sampleTimes, sortedSamples } from "../src/studio/core/statistics.ts";
import { replaceSignal, type Pane } from "../src/studio/core/layout.ts";
import { consoleLines, defaultConsoleSources } from "../src/studio/views/ConsoleView.tsx";
import { mechanismOf, rootPosition } from "../src/studio/views/MechanismView.tsx";
import { guessLayout, JOYSTICK_LAYOUTS, sdlPart } from "../src/studio/fieldAssets.ts";
import { akit2027Log, driverStation2027Log, wpilib2027Log } from "./logs2027.ts";

const open = (buffer: ArrayBuffer, name = "t.wpilog") => new LogData(name, buffer, indexWPILog(buffer));

describe("2027 joysticks", () => {
  it("reads WPILib 2027's: buttons from 0 and POVs as direction bits", () => {
    const log = open(wpilib2027Log());
    const src = joystickSource(log, 0)!;
    expect(src).toMatchObject({ kind: "wpilib", mapping: "sdl" });
    expect(joystickState(log, src, 1.5)).toMatchObject({ firstButton: 0, povs: [-1] });
    const st = joystickState(log, src, 3);
    expect(st.buttons.flatMap((on, i) => (on ? [i] : []))).toEqual([0, 11, 14]);
    expect(st.povs).toEqual([45]);
    expect(st.axes[5]).toBe(1);
    expect(joystickSource(log, 1)).toBeNull();
  });

  it("reads AdvantageKit 2027's, with only the buttons the pad has and its touchpad", () => {
    const log = open(akit2027Log());
    const st = joystickState(log, joystickSource(log, 0)!, 1);
    expect(st.buttons.length).toBe(21);
    expect(st.buttons.slice(0, 4)).toEqual([false, true, false, undefined]);
    expect(st.buttons[20]).toBe(false);
    expect(st.povs).toEqual([225]);
    expect(st.touchpads).toEqual([[{ x: 0.25, y: 0.75, down: true }]]);
  });

  it("reads the FIRST Driver Station's own", () => {
    const log = open(driverStation2027Log());
    const src = joystickSource(log, 0)!;
    expect(src.kind).toBe("ds");
    const st = joystickState(log, src, 6);
    expect(st.buttons).toEqual([true, false, false, false, false, false, false]);
    expect(st.axes[0]).toBe(0.5);
    expect(st.povs).toEqual([90]);
    expect(st.touchpads[0][0]).toMatchObject({ down: true, y: expect.closeTo(0.25, 3) });
    expect(joystickState(log, joystickSource(log, 3)!, 6)).toMatchObject({ buttons: [], axes: [], povs: [] });
  });

  it("still reads joysticks up to 2026 from button 1 with POV angles", () => {
    const w = new WPILogWriter("old");
    const j = "/DriverStation/Joystick0";
    const int = (n: number) => new Uint8Array(BigInt64Array.of(BigInt(n)).buffer);
    w.bytes(w.entry(`${j}/ButtonCount`, "int64"), 0, int(10));
    w.bytes(w.entry(`${j}/ButtonValues`, "int64"), 0, int(0b101));
    w.bytes(w.entry(`${j}/POVs`, "int64[]"), 0, int(270));
    w.doubles(w.entry(`${j}/AxisValues`, "double[]"), 0, [0.1, 0.2]);
    const log = open(w.finish());
    const st = joystickState(log, joystickSource(log, 0)!, 1);
    expect(st).toMatchObject({ mapping: "ni", firstButton: 1, povs: [270], axes: [0.1, 0.2] });
    expect(st.buttons).toEqual([true, false, true, ...Array(7).fill(false)]);
  });

  it("turns every POV direction into its angle", () => {
    expect([0, 1, 3, 2, 6, 4, 12, 8, 9].map(povAngle)).toEqual([-1, 0, 45, 90, 135, 180, 225, 270, 315]);
  });

  it("numbers every controller picture's inputs for 2027", () => {
    for (const layout of JOYSTICK_LAYOUTS)
      for (const part of layout.parts) {
        const p = sdlPart(part);
        if (p.type !== "axis") expect(p.button, `${layout.id} ${p.name}`).toBeTypeOf("number");
      }
    const ps = JOYSTICK_LAYOUTS.find((l) => l.id === "ps")!;
    expect(sdlPart(ps.parts.find((p) => p.name === "Right stick")!)).toMatchObject({ x: 2, y: 3, button: 8 });
    expect(guessLayout(undefined, 21, 6, { touchpad: true })).toBe("ps");
    expect(guessLayout(undefined, 15, 6, { touchpad: false })).toBe("xbox");
    expect(guessLayout(undefined, 12, 4, { touchpad: false })).toBe("generic");
  });
});

it("finds and places a Mechanism2d logged by WPILib 2027", () => {
  const log = open(wpilib2027Log());
  const m = mechanismOf(log, "/Telemetry/Arm")!;
  expect(m.roots).toEqual([{ path: "pivot", ligaments: [{ path: "pivot/arm", children: [] }] }]);
  expect(rootPosition(log, "/Telemetry/Arm/pivot", 1)).toEqual([1.5, 0.25]);
  expect(rootPosition(log, "/Telemetry/Arm/pivot", 6)).toEqual([1, 0.5]);
  expect(metadataRows(log).map((r) => [r.key, r.generic])).toEqual([["GitSHA", "abc1234"]]);
});

describe("the FIRST Driver Station's log", () => {
  const log = open(driverStation2027Log());

  it("says when the robot was enabled and in which mode", () => {
    expect(matchPeriods(log)).toEqual([
      { mode: "auto", start: 1, end: 4 },
      { mode: "teleop", start: 5, end: 9 },
    ]);
    expect(matchPeriods(open(akit2027Log())).map((p) => [p.mode, p.start])).toEqual([["auto", 0], ["teleop", 3], ["test", 6]]);
  });

  it("has its alerts, all together or by group, with text that came late", () => {
    const root = "DS:/Dscomm/Alerts";
    expect(alertGroups(log)).toEqual([root]);
    expect(alertGroup(log, `${root}/Robot`)).toBe(`${root}/Robot`);
    expect(alertGroup(log, "DS:/Dscomm/Status")).toBeNull();
    expect(alertSpans(log, `${root}/Robot`)).toEqual([
      { level: "error", text: "Battery voltage low", start: 6, end: 7 },
      { level: "error", text: "Battery voltage low", start: 8, end: Infinity },
    ]);
    expect(alertSpans(log, root).filter((a) => a.level === "warning")).toEqual([{ level: "warning", text: "Joystick 1 is not connected", start: 0, end: 2 }]);
  });

  it("reads its console, errors with where they came from", () => {
    const lines = consoleLines(log, defaultConsoleSources(log).filter((id) => /Console/.test(id)));
    expect(lines.map((l) => [l.t, l.text, l.level])).toEqual([
      [0.5, "Robot program starting", "info"],
      [6, "Loop overrun", "error"],
      [6, "Robot.cpp:42", "error"],
    ]);
  });

  it("builds a dashboard of what the log has", () => {
    expect(isDriverStationLog(log)).toBe(true);
    expect(isDriverStationLog(open(wpilib2027Log()))).toBe(false);
    const d = dashboardFor(log);
    const panes = Object.values(d.panes);
    expect(panes.map((p) => p.title ?? p.kind).sort()).toEqual(["CPU, memory and CAN", "Communication", "Overview", "Power", "console"]);
    const overview = panes.find((p) => p.title === "Overview")!;
    expect(overview.signals.map((s) => s.id)).toContain("DS:/Dscomm/Control/Robot/ControlData#ControlWord/eStop");
    expect(overview.signals.at(-1)).toMatchObject({ id: "DS:/Dscomm/Alerts", discrete: "alerts" });
    for (const s of panes.flatMap((p) => p.signals)) expect(!!log.signal(s.id) || !!alertGroup(log, s.id), s.id).toBe(true);
  });
});

describe("related signals", () => {
  it("names real, replayed, NetworkTables and merged copies alike", () => {
    const same = ["/RealOutputs/Drive/Pose", "/ReplayOutputs/Drive/Pose", "NT:/AdvantageKit/RealOutputs/Drive/Pose", "/Log1/RealOutputs/Drive/Pose", "/hoot_replay/RealOutputs/Drive/Pose"];
    expect(new Set(same.map(canonicalName))).toEqual(new Set(["Outputs/Drive/Pose"]));
    expect(canonicalName("/Log2/DS:enabled")).toBe("DS:enabled");
    expect(canonicalName("/RealOutputsCount")).toBe("RealOutputsCount");
  });

  it("lists the same log's first, and fields only where the type matches", () => {
    const part = (w: WPILogWriter, name: string, type = "double") => w.double(w.entry(name, type), 0, 1);
    const one = new WPILogWriter("a");
    part(one, "/RealOutputs/Speed");
    part(one, "/ReplayOutputs/Speed");
    part(one, "/Other");
    const two = new WPILogWriter("b");
    part(two, "/RealOutputs/Speed");
    const parts = [one.finish(), two.finish()].map((buffer, i) => ({ name: `log${i}`, prefix: `/Log${i}`, index: indexWPILog(buffer), buffer, offset: 0 }));
    const log = open(writeMerged(parts).buffer);
    expect(relatedSignals(log, "/Log0/RealOutputs/Speed")).toEqual(["/Log0/ReplayOutputs/Speed", "/Log1/RealOutputs/Speed"]);
    expect(relatedSignals(log, "/Log0/Other")).toEqual([]);
    expect(relatedSignals(log, "/Nope")).toEqual([]);
    // A field in a struct has its twin only in an entry of the same type.
    const poses = new WPILogWriter("c");
    poses.bytes(poses.entry("/RealOutputs/Pose", "struct:Pose2d"), 0, new Uint8Array(24));
    poses.bytes(poses.entry("/ReplayOutputs/Pose", "struct:Pose2d"), 0, new Uint8Array(24));
    poses.double(poses.entry("NT:/AdvantageKit/RealOutputs/Pose", "double"), 0, 1);
    expect(relatedSignals(open(poses.finish()), "/RealOutputs/Pose#rotation/value")).toEqual(["/ReplayOutputs/Pose#rotation/value"]);
  });

  it("swaps a signal in a view, keeping its look, options and the errors measured against it", () => {
    const pane = {
      id: "p",
      kind: "graph",
      options: { "field2d:/A|robot": "{\"alliance\":true}", leftMin: 0 },
      signals: [{ id: "/A", color: "#111", role: "robot" }, { id: "/E", stat: "absoluteError", ref: "/A" }],
    } as Pane;
    const next = replaceSignal(pane, { id: "/A", role: "robot" }, "/B");
    expect(next.signals).toEqual([{ id: "/B", color: "#111", role: "robot" }, { id: "/E", stat: "absoluteError", ref: "/B" }]);
    expect(next.options).toEqual({ "field2d:/B|robot": "{\"alliance\":true}", leftMin: 0 });
  });
});

it("statistics weigh values by time, or count each logged value once", () => {
  const w = new WPILogWriter("s");
  const e = w.entry("/Shot", "double");
  // 10 for nine seconds, then 20 and 30 a moment each.
  for (const [t, v] of [[0, 10], [9, 20], [9.5, 30], [10, 30]]) w.double(e, t * 1e6, v, false);
  const log = open(w.finish());
  const series = log.numbers("/Shot")!;
  const timed = measures(sortedSamples(series, sampleTimes(log, "full", [0, 10], null)));
  expect(timed.count).toBe(500);
  expect(timed.mean).toBeCloseTo(11.5, 1);
  const logged = measures(sortedSamples(series, loggedTimes(series, [[0, 9.6]])));
  expect(logged).toMatchObject({ count: 3, mean: 20 });
});
