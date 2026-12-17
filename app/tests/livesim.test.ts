import { describe, expect, it } from "vitest";
import { parseMachineSpecs } from "../src/suite/core/review/machines.ts";
import { buttonOfInput, buttonPurposes, idlePad, liveScene, loopsFor, mergePads, padFromGamepad, padFromKeys, padSteps, planToState, withButtons } from "../src/suite/core/review/livesim.ts";
import { compileSteps } from "../src/suite/core/review/scenarios.ts";

const { machines } = parseMachineSpecs(
  JSON.stringify({
    machines: [
      {
        id: "ShooterMode",
        inputs: {
          operator: { shootHeld: "A held (shoot)", outtakeHeld: "Left trigger held (outtake)" },
          internal: { autoShooting: "Auto is shooting", enabled: "Robot enabled" },
          sensor: { inAllianceZone: "In alliance zone (pose)" },
        },
        states: { OFF: "Off", REV: "Rev", SHOOTING: "Shooting" },
        transitions: [
          "* -> OFF: !enabled",
          "OFF -> SHOOTING: (shootHeld || autoShooting) && !outtakeHeld",
          "SHOOTING -> OFF: outtakeHeld || !shootHeld && !autoShooting",
          "OFF -> REV: enabled && inAllianceZone",
        ],
      },
      {
        id: "IntakeMode",
        inputs: { operator: { xPressed: "X pressed (intake on / off)" } },
        states: { IDLE: "Idle", INTAKING: "Intaking" },
        transitions: ["IDLE -> INTAKING: xPressed", "INTAKING -> IDLE: xPressed"],
      },
      {
        // A press starts it and the release ends it (REEFSCAPE's ground coral intake, left bumper).
        id: "Superstructure",
        inputs: {
          operator: { groundPressed: "Left bumper pressed (ground coral intake)", groundReleased: "Left bumper released", l4Pressed: "Y pressed (L4)" },
          sensor: { hasCoral: "Has a coral" },
        },
        states: { STOW: "Stowed", INTAKE_GROUND: "Ground coral", PREP_L4: "L4" },
        transitions: ["* -> INTAKE_GROUND: groundPressed && !hasCoral", "INTAKE_GROUND -> STOW: hasCoral || groundReleased", "* -> PREP_L4: l4Pressed"],
      },
    ],
  }),
);
const [shooter, intake, superstructure] = machines;

describe("keyboard and controller", () => {
  it("drives with WASD, turns with Q/E and presses buttons from the right hand", () => {
    const pad = padFromKeys(["w", "d", "e", "k", "n", "arrowup"]);
    expect(pad.axes).toMatchObject({ leftY: -1, leftX: 1, rightX: 1, leftTrigger: 1 });
    expect(pad.buttons).toEqual(["A", "Up"]);
    expect(padFromKeys(["w", "shift"]).axes.leftY).toBe(-0.5);
    expect(padFromKeys(["w", "s"]).axes.leftY).toBe(0);
  });

  it("reads a standard-mapping game controller with a deadband", () => {
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }));
    buttons[0] = { pressed: true, value: 1 };
    buttons[7] = { pressed: true, value: 0.6 };
    buttons[14] = { pressed: true, value: 1 };
    const pad = padFromGamepad({ axes: [0.05, -0.8, 0.3, 0], buttons });
    expect(pad.axes).toMatchObject({ leftX: 0, leftY: -0.8, rightX: 0.3, rightTrigger: 0.6 });
    expect(pad.buttons).toEqual(["A", "Left"]);
  });

  it("merges sources and holds buttons for go-to-state", () => {
    const merged = mergePads(padFromKeys(["w"]), withButtons(idlePad(), ["B", "RT"]));
    expect(merged.buttons).toEqual(["B"]);
    expect(merged.axes).toMatchObject({ leftY: -1, rightTrigger: 1 });
  });
});

describe("pad changes become probe steps", () => {
  it("sends only what changed, on the controller's port", () => {
    const a = padFromKeys(["w", "k"]);
    const b = padFromKeys(["w", "l"]);
    expect(padSteps(idlePad(), a)).toEqual([
      { kind: "axis", axis: "leftY", value: -1 },
      { kind: "button", button: "A", down: true },
    ]);
    expect(padSteps(a, b, 1)).toEqual([
      { kind: "button", button: "A", down: false, controller: 1 },
      { kind: "button", button: "B", down: true, controller: 1 },
    ]);
    expect(padSteps(b, b)).toEqual([]);
  });

  it("moves the D-pad from one direction to another without centering it in between", () => {
    expect(padSteps(padFromKeys(["arrowup"]), padFromKeys(["arrowleft"]))).toEqual([{ kind: "button", button: "Left", down: true }]);
    expect(padSteps(padFromKeys(["arrowup"]), idlePad())).toEqual([{ kind: "button", button: "Up", down: false }]);
  });

  it("turns wall time into whole robot loops and carries the rest", () => {
    expect(loopsFor(0.05, 0)).toEqual({ seconds: 0.04, carry: expect.closeTo(0.01, 6) });
    expect(loopsFor(0.01, 0.01).seconds).toBe(0.02);
    const stall = loopsFor(0.5, 0);
    const next = loopsFor(0.05, stall.carry);
    const caughtUp = loopsFor(0.05, next.carry);
    expect(stall.seconds).toBe(0.24);
    expect(stall.seconds + next.seconds + caughtUp.seconds).toBeCloseTo(0.6);
    expect(caughtUp.carry).toBeCloseTo(0);
    // A stalled tab doesn't fast-forward the robot by minutes.
    expect(loopsFor(30, 0).seconds).toBe(0.24);
  });
});

describe("go to state", () => {
  it("names the button an input starts with", () => {
    expect(buttonOfInput("A held (shoot)")).toBe("A");
    expect(buttonOfInput("Left trigger held (outtake)")).toBe("LT");
    expect(buttonOfInput("Auto is shooting")).toBeUndefined();
  });

  it("holds A and waits for SHOOTING, enabling the robot first", () => {
    const plan = planToState(shooter, "OFF", "SHOOTING")!;
    expect(plan).toMatchObject({ route: ["OFF", "SHOOTING"], holds: ["A"], needs: [], enable: true });
    expect(plan.steps).toEqual(["down A", "wait until ShooterMode is SHOOTING within 3 s"]);
    expect(() => compileSteps(plan.steps)).not.toThrow();
  });

  it("taps a toggle button", () => {
    expect(planToState(intake, "IDLE", "INTAKING")!.steps).toEqual(["press X", "wait until IntakeMode is INTAKING within 3 s"]);
    expect(planToState(intake, "INTAKING", "IDLE")!.steps).toEqual(["press X", "wait until IntakeMode is IDLE within 3 s"]);
  });

  it("holds a button whose release leaves the state, instead of tapping it (ground intake)", () => {
    const plan = planToState(superstructure, "STOW", "INTAKE_GROUND")!;
    expect(plan).toMatchObject({ route: ["STOW", "INTAKE_GROUND"], holds: ["LB"], enable: true });
    expect(plan.steps).toEqual(["down LB", "wait until Superstructure is INTAKE_GROUND within 3 s"]);
    // A state its button's release doesn't leave is still a tap.
    expect(planToState(superstructure, "STOW", "PREP_L4")!).toMatchObject({ holds: [], steps: ["press Y", "wait until Superstructure is PREP_L4 within 3 s"] });
  });

  it("says what no button can do", () => {
    const plan = planToState(shooter, "OFF", "REV")!;
    expect(plan.needs).toEqual(["In alliance zone (pose)"]);
  });

  it("goes nowhere for an unknown state and nothing for the current one", () => {
    expect(planToState(intake, "IDLE", "NOPE")).toBeUndefined();
    expect(planToState(intake, "IDLE", "IDLE")!.steps).toEqual([]);
  });
});

describe("live 3D scene", () => {
  it("reads the robot, its parts and the pieces from the probe's struct values", () => {
    const scene = liveScene({
      "/AdvantageKit/RealOutputs/Sim/RobotPose": { doubles: [1, 2, 0, 1, 0, 0, 0] },
      "/AdvantageKit/RealOutputs/Sim/Components": { doubles: [0, 0, 0.3, 0.7, 0, 0.7, 0, 0.1, 0, 0.2, 1, 0, 0, 0] },
      "/AdvantageKit/RealOutputs/Sim/Fuel": { doubles: [5, 5, 0.125, 6, 6, 0.125] },
      "/AdvantageKit/RealOutputs/Sim/FlyingFuel": { doubles: [3, 3, 2, 9] },
      "/AdvantageKit/RealOutputs/Other": 4,
    });
    expect(scene.robot).toEqual({ p: [1, 2, 0], q: [0, 0, 0, 1] });
    expect(scene.components).toEqual([
      { p: [0, 0, 0.3], q: [0, 0.7, 0, 0.7] },
      { p: [0.1, 0, 0.2], q: [0, 0, 0, 1] },
    ]);
    expect([...scene.points!]).toEqual([5, 5, 0.125, 6, 6, 0.125, 3, 3, 2]);
    expect(scene.coral).toBeUndefined();
    expect(liveScene(undefined)).toEqual({ robot: undefined, components: [], points: undefined });
  });

  it("reads 2025's coral poses and algae, so held and scored coral are drawn turned as the sim has them", () => {
    const scene = liveScene({
      "/AdvantageKit/RealOutputs/Sim/Coral": { doubles: [1.2, 5.85, 0.15, 0.7071, 0, -0.7071, 0, 4, 4, 1.2, 1, 0, 0, 0, 9] },
      "/AdvantageKit/RealOutputs/Sim/Algae": { doubles: [1.2, 5.85, 0.51] },
      "/AdvantageKit/RealOutputs/Sim/Fuel": { doubles: [1.2, 5.85, 0.15, 4, 4, 1.2] },
    });
    // Whole poses only (x, y, z, qw, qx, qy, qz), in WPILib's order.
    expect([...scene.coral!].map((v) => +v.toFixed(4))).toEqual([1.2, 5.85, 0.15, 0.7071, 0, -0.7071, 0, 4, 4, 1.2, 1, 0, 0, 0]);
    expect([...scene.algae!].map((v) => +v.toFixed(2))).toEqual([1.2, 5.85, 0.51]);
    // A robot that logs no algae has none, rather than an empty list that would hide the field's own.
    expect(liveScene({ "/AdvantageKit/RealOutputs/Sim/Coral": { doubles: [] } }).algae).toBeUndefined();
    expect(liveScene({ "/AdvantageKit/RealOutputs/Sim/Coral": { doubles: [] } }).coral).toEqual(new Float32Array());
  });
});

describe("button purposes", () => {
  it("names what each button does from the machines' driver inputs", () => {
    expect(Object.fromEntries(buttonPurposes(machines))).toEqual({ A: ["shoot"], LB: ["ground coral intake"], LT: ["outtake"], X: ["intake on / off"], Y: ["L4"] });
  });
});

it("reuses unchanged 3D snapshots, including stationary pieces while the robot moves", () => {
  const values = (x: number, joint: number, flying: number) => ({
    "RealOutputs/Sim/RobotPose": { doubles: [x, 2, 3, 1, 0, 0, 0] },
    "RealOutputs/Sim/Components": { doubles: [0, 0, joint, 1, 0, 0, 0] },
    "RealOutputs/Sim/Fuel": { doubles: [0.1, 2, 3, 99] },
    "RealOutputs/Sim/FlyingFuel": { doubles: [4, 5, flying, 99] },
  });
  const a = liveScene(values(1, 2, 6));
  expect(a.points).toEqual(new Float32Array([0.1, 2, 3, 4, 5, 6]));
  expect(liveScene(values(1, 2, 6), a)).toBe(a);
  const b = liveScene(values(2, 2, 6), a);
  expect(b).not.toBe(a);
  expect(b.points).toBe(a.points);
  expect(liveScene(values(1, 3, 6), a)).not.toBe(a);
  expect(liveScene(values(1, 2, 7), a).points).not.toBe(a.points);
  expect(liveScene({}, a).points).toBeUndefined();
});
