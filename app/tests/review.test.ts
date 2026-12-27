// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readCpp } from "../src/suite/core/review/cpp";
import { applyEdit, editInfo } from "../src/suite/core/review/edit";
import { duplicateIds, readDevices } from "../src/suite/core/review/hardware";
import { buildReport, isRobotCode, scenarioChanges, settingsOf, type Snapshot } from "../src/suite/core/review/report";
import { readSettings } from "../src/suite/core/review/settings";
import { parseExplainer, robotParts } from "../src/suite/core/review/explainer";
import { sampleProject } from "../src/suite/core/sample";
import { machineFromSpec } from "../src/suite/core/authoring";
import type { Recording } from "../src/suite/core/analysis";
import { checkExpectations, compareOutcomes, compileSteps, machineDifferences, outcomeOf, parseExpectation, scenarioSet, signalQueries, stepTimeline, type Outcome } from "../src/suite/core/review/scenarios";
import { execute } from "../../scripts/mayhem.mjs";
import { reaches, readProofNotes, recordProof } from "../../scripts/review-git.mjs";
import { parseProofNote, proofFor, proofText, withProof } from "../src/suite/core/review/proofs";
import { summarizeProof } from "../src/suite/core/review/simproof";

const SHOOTER = `// Copyright header that is not a doc comment.
#pragma once
#include <units/current.h>
namespace shooter {
/** CAN IDs; shooters[0] is the leader, the rest follow it. */
inline constexpr std::array<int, 2> kMotorIds = {
    44,  // left
    45,  // right
};
inline constexpr std::array<bool, 2> kMotorOpposed = {false, true};
inline constexpr double kIdleSpeed = 10;  // rot/s
inline constexpr double kShootSpeed = kIdleSpeed * 6;
/** Flywheel speed [rot/s] by distance to the hub [m]. */
inline constexpr util::InterpolatingMap<2> kHubLUT{{{
    {1.5, 60.0},
    {4.0, 90.0},
}}};
inline ctre::phoenix6::configs::TalonFXConfiguration MotorConfigs() {
  using namespace ctre::phoenix6;
  return configs::TalonFXConfiguration{}
      .WithSlot0(configs::Slot0Configs{}.WithKP(.1).WithKV(.12))
      .WithMotorOutput(configs::MotorOutputConfigs{}
                           .WithNeutralMode(signals::NeutralModeValue::Coast)
                           .WithInverted(signals::InvertedValue::Clockwise_Positive))
      .WithCurrentLimits(configs::CurrentLimitsConfigs{}
                             .WithStatorCurrentLimitEnable(true)
                             .WithStatorCurrentLimit(80_A)
                             .WithSupplyCurrentLimit(50_A));
}
namespace sim {
inline constexpr double kGearing = 1.5;
}  // namespace sim
}  // namespace shooter
`;
const SLIDE = `#pragma once
namespace linear_slide {
inline constexpr int kRightMotorID = 39;
inline constexpr int kLeftMotorID = 40;
inline ctre::phoenix6::configs::TalonFXConfiguration RightMotorConfigs() {
  return configs::TalonFXConfiguration{}
      .WithMotorOutput(configs::MotorOutputConfigs{}.WithNeutralMode(signals::NeutralModeValue::Brake))
      .WithCurrentLimits(configs::CurrentLimitsConfigs{}.WithStatorCurrentLimit(15_A))
      .WithFeedback(configs::FeedbackConfigs{}.WithSensorToMechanismRatio(30));
}
/** The left motor is mounted opposite the right one. */
inline ctre::phoenix6::configs::TalonFXConfiguration LeftMotorConfigs() {
  auto c = RightMotorConfigs();
  c.WithMotorOutput(configs::MotorOutputConfigs{}.WithInverted(signals::InvertedValue::CounterClockwise_Positive));
  return c;
}
}  // namespace linear_slide
`;
const MACHINES = (shootWhen: string) =>
  JSON.stringify({
    machines: [
      {
        id: "Shooter",
        inputs: { operator: { shootHeld: "A held (shoot)" }, internal: { enabled: "Robot enabled" } },
        states: { OFF: "Off", SHOOTING: "Shooting" },
        transitions: ["* -> OFF: !enabled", `OFF -> SHOOTING: ${shootWhen}`, "SHOOTING -> OFF: !shootHeld"],
      },
    ],
  });
const files = (shooter = SHOOTER, slide = SLIDE, machines = MACHINES("shootHeld && enabled")) => ({
  "src/main/include/subsystems/shooter/ShooterConstants.h": shooter,
  "src/main/include/subsystems/linearslide/LinearSlideConstants.h": slide,
  "tools/mayhem/machines.json": machines,
  "robot.mayhem.json": JSON.stringify(sampleProject),
});
const snap = (f: Record<string, string>, rev = "x"): Snapshot => ({ rev, label: rev, files: f });

describe("robot code reading", () => {
  it("reads constants with scopes, docs, list notes and configuration chains", () => {
    const { constants, configs } = readCpp("a.h", SHOOTER);
    const ids = constants.find((c) => c.short === "kMotorIds")!;
    expect(ids.name).toBe("shooter::kMotorIds");
    expect(ids.elementNotes).toEqual(["left", "right"]);
    expect(ids.doc).toMatch(/leader/);
    expect(constants.find((c) => c.short === "kGearing")!.scope).toEqual(["shooter", "sim"]);
    expect(configs[0].settings).toMatchObject({ "Slot0.KP": ".1", "CurrentLimits.StatorCurrentLimit": "80_A", "MotorOutput.NeutralMode": "signals::NeutralModeValue::Coast" });
  });

  it("evaluates derived values, units and categories, and keeps simulation values apart", () => {
    const settings = readSettings(Object.entries(files()).map(([path, text]) => ({ path, text })));
    const get = (key: string) => settings.find((s) => s.key === key)!;
    expect(get("shooter::kShootSpeed")).toMatchObject({ display: "60", refs: ["shooter::kIdleSpeed"] });
    expect(get("shooter::MotorConfigs.CurrentLimits.StatorCurrentLimit")).toMatchObject({ display: "80 A", category: "current-limit", subsystem: "Shooter" });
    expect(get("shooter::kHubLUT")).toMatchObject({ category: "lookup-table", table: [[1.5, 60], [4, 90]], tableUnits: ["m", "rot/s"] });
    expect(get("shooter::sim::kGearing").category).toBe("simulation");
    expect(get("linear_slide::kRightMotorID").category).toBe("can-id");
    // The left motor inherits the right motor's limit; editing it edits the right motor's configuration.
    expect(get("linear_slide::LeftMotorConfigs.CurrentLimits.StatorCurrentLimit").origin).toMatchObject({ name: "RightMotorConfigs", inheritedFrom: "linear_slide::RightMotorConfigs" });
  });

  it("assembles devices with their settings and finds shared CAN IDs", () => {
    const devices = readDevices(readSettings(Object.entries(files()).map(([path, text]) => ({ path, text }))));
    const left = devices.find((d) => d.key === "Linear slide / Left motor")!;
    expect(left.fields).toMatchObject({ "CAN ID": "40", "Brake / coast when idle": "Brake", "Positive direction": "Counter-clockwise", "Stator current limit": "15 A", "Gear ratio": "30" });
    const shooter2 = devices.find((d) => d.key === "Shooter / Motor 2")!;
    expect(shooter2).toMatchObject({ name: "Motor 2 (right)", canId: 45, fields: { "Opposes leader": "Yes" } });
    expect(duplicateIds(devices)).toEqual([]);
    const clash = readDevices(readSettings(Object.entries(files(SHOOTER.replace("45,", "39,"))).map(([path, text]) => ({ path, text }))));
    expect(duplicateIds(clash)).toEqual([{ kind: "Talon FX", canId: 39, devices: ["Shooter / Motor 2", "Linear slide / Right motor"] }]);
  });
});

describe("C++ shapes that used to be misread", () => {
  const PATH = "src/main/include/subsystems/shooter/ShooterConstants.h";
  const read = (text: string) => readSettings([{ path: PATH, text }]);
  const values = (text: string) => Object.fromEntries(read(text).map((s) => [s.key, s.display]));

  it("reads every constant of a shared declaration and edits only the one asked for", () => {
    const text = "constexpr double kMuStatic = 1.2, kMuKinetic = 1.0,  // sliding\n    kPeak{3.5};\nconstexpr double kNext = 4;\n";
    expect(values(text)).toEqual({ kMuStatic: "1.2", kMuKinetic: "1", kPeak: "3.5", kNext: "4" });
    const get = (key: string) => read(text).find((s) => s.key === key)!;
    expect(applyEdit(text, get("kMuStatic"), "1.3")).toBe(text.replace("1.2", "1.3"));
    expect(applyEdit(text, get("kMuKinetic"), "0.9")).toBe(text.replace("1.0", "0.9"));
    expect(applyEdit(text, get("kPeak"), "3")).toBe(text.replace("3.5", "3"));
  });
  it("edits the second constant on a line", () => {
    const text = "constexpr double kA = 1; constexpr double kB = 1;\n";
    expect(applyEdit(text, read(text).find((s) => s.key === "kB")!, "2")).toBe("constexpr double kA = 1; constexpr double kB = 2;\n");
  });
  it("keeps reading after digit separators, brace-initialized constructors and trailing return types", () => {
    const text = `class Shooter {
 public:
  Shooter() : m_ready{false}, m_count{1} { Reset(); }
  static constexpr double kAfterConstructor = 1;
  auto Speed() const -> units::turns_per_second_t { return m_speed; }
  static constexpr double kAfterFunction = 2;
  static constexpr double kMaxRpm = 6'000;
  static constexpr double kAfterSeparator = 3;
  static constexpr char kLetter = 'x';
  static constexpr double kLast = 4;
};
`;
    expect(values(text)).toEqual({
      "Shooter::kAfterConstructor": "1",
      "Shooter::kAfterFunction": "2",
      "Shooter::kMaxRpm": "6000 rpm",
      "Shooter::kAfterSeparator": "3",
      "Shooter::kLast": "4",
    });
    expect(applyEdit(text, read(text).find((s) => s.key === "Shooter::kAfterSeparator")!, "5")).toBe(text.replace("kAfterSeparator = 3", "kAfterSeparator = 5"));
  });
  it("labels list entries from comments only when every entry has one", () => {
    const ids = (body: string) => readCpp("a.h", `constexpr std::array<int, 3> kIds = {\n${body}};\n`).constants[0].elementNotes;
    expect(ids("  1,  // left\n  2,  // right\n  3,  // top\n")).toEqual(["left", "right", "top"]);
    expect(ids("  1,\n  2,  // right\n  3,  // top\n")).toBeUndefined();
  });
  it("evaluates like C++: whole-number division, helpers as divisors, and no sum of mixed units", () => {
    const text = `constexpr double kShare = 15 / 32;
constexpr int kTeeth = 15;
constexpr double kFromInt = kTeeth / 2;
constexpr double kReal = 15 / 32.0;
constexpr double kCast = static_cast<double>(15) / 32;
constexpr double kPerInch = 1 / Inches(2);
constexpr units::meter_t kMixed = 1_m + 2_in;
constexpr units::meter_t kSame = 1_m + 2_m;
`;
    expect(values(text)).toEqual({ kShare: "0", kTeeth: "15", kFromInt: "7", kReal: "0.4688", kCast: "0.4688", kPerInch: "19.69", kMixed: "1_m + 2_in", kSame: "3 m" });
  });
  it("shows the value of a limit written with its unit type or computed from a constant", () => {
    const text = `namespace hood {
constexpr double kMaxRotations = 27 / 360.0;
constexpr units::degree_t kStart = units::degree_t{45};
inline auto MotorConfigs() {
  return configs::TalonFXConfiguration{}.WithSoftwareLimitSwitch(
      configs::SoftwareLimitSwitchConfigs{}
          .WithForwardSoftLimitThreshold(units::turn_t{kMaxRotations})
          .WithReverseSoftLimitThreshold(units::turn_t{0.01}));
}
}
`;
    expect(values(text)).toMatchObject({
      "hood::kStart": "45°",
      "hood::MotorConfigs.SoftwareLimitSwitch.ForwardSoftLimitThreshold": "0.075 rot",
      "hood::MotorConfigs.SoftwareLimitSwitch.ReverseSoftLimitThreshold": "0.01 rot",
    });
    const forward = read(text).find((s) => s.key.endsWith("ForwardSoftLimitThreshold"))!;
    expect(editInfo(forward)).toEqual({ reason: "Computed from kMaxRotations. Edit that instead." });
  });
  it("refuses a fraction for an int constant", () => {
    const text = "constexpr int kRetries = 3;\nconstexpr double kScale = 3;\n";
    const get = (key: string) => read(text).find((s) => s.key === key)!;
    expect(() => applyEdit(text, get("kRetries"), "2.5")).toThrow(/whole number/);
    expect(applyEdit(text, get("kScale"), "2.5")).toContain("kScale = 2.5");
  });
  it("edits the configuration call that runs, not a commented-out one or another group's", () => {
    const text = `namespace shooter {
inline auto MotorConfigs() {
  return configs::TalonFXConfiguration{}
      // .WithCurrentLimits(configs::CurrentLimitsConfigs{}.WithStatorCurrentLimit(80_A))
      .WithCurrentLimits(configs::CurrentLimitsConfigs{}
                             .WithStatorCurrentLimit(80_A /* tested */)
                             // .WithStatorCurrentLimit(80_A)
                             .WithSupplyCurrentLimit(50_A));
}
/* constexpr double kOld = 1; */ constexpr double kIdle /* was kIdle = 7 */ = 7;
}
`;
    const get = (key: string) => read(text).find((s) => s.key === key)!;
    expect(applyEdit(text, get("shooter::MotorConfigs.CurrentLimits.StatorCurrentLimit"), "60")).toBe(text.replace("80_A /* tested", "60_A /* tested"));
    expect(applyEdit(text, get("shooter::kIdle"), "8")).toBe(text.replace("*/ = 7", "*/ = 8"));
  });
});

describe("editing one value", () => {
  const settings = readSettings(Object.entries(files()).map(([path, text]) => ({ path, text })));
  const get = (key: string) => settings.find((s) => s.key === key)!;
  it("changes only the literal, keeping units, comments and formatting", () => {
    const limit = get("shooter::MotorConfigs.CurrentLimits.StatorCurrentLimit");
    const edited = applyEdit(SHOOTER, limit, "60");
    expect(edited).toBe(SHOOTER.replace("WithStatorCurrentLimit(80_A)", "WithStatorCurrentLimit(60_A)"));
    expect(applyEdit(SHOOTER, get("shooter::kMotorIds"), "46", 1)).toBe(SHOOTER.replace("45,  // right", "46,  // right"));
    expect(applyEdit(SHOOTER, get("shooter::MotorConfigs.MotorOutput.NeutralMode"), "Brake")).toContain("NeutralModeValue::Brake");
    expect(applyEdit(SHOOTER, get("shooter::kMotorOpposed"), "false", 1)).toContain("{false, false}");
  });
  it("edits an inherited value where it is written", () => {
    const left = get("linear_slide::LeftMotorConfigs.CurrentLimits.StatorCurrentLimit");
    expect(applyEdit(SLIDE, left, "20")).toBe(SLIDE.replace("WithStatorCurrentLimit(15_A)", "WithStatorCurrentLimit(20_A)"));
  });
  it("refuses computed values, bad numbers, out-of-range CAN IDs and stale source", () => {
    expect(editInfo(get("shooter::kShootSpeed"))).toEqual({ reason: "Computed from kIdleSpeed. Edit that instead." });
    expect(editInfo(get("shooter::sim::kGearing"))).toMatchObject({ reason: expect.stringMatching(/Simulation/) });
    expect(() => applyEdit(SHOOTER, get("shooter::kMotorIds"), "70", 0)).toThrow(/at most 62/);
    expect(() => applyEdit(SHOOTER, get("shooter::kMotorIds"), "4.5", 0)).toThrow(/whole number/);
    expect(() => applyEdit(SHOOTER.replace("80_A", "75_A"), get("shooter::MotorConfigs.CurrentLimits.StatorCurrentLimit"), "60")).toThrow(/changed since/);
  });
});

describe("behavior review", () => {
  it("finds nothing when nothing changed", () => {
    const report = buildReport(snap(files()), snap(files()));
    expect(report.level).toBe("none");
    expect(report.findings).toEqual([]);
  });
  it("marks hardware and safety changes red and names the device", () => {
    const report = buildReport(snap(files()), snap(files(SHOOTER.replace("80_A", "60_A").replace("NeutralModeValue::Coast", "NeutralModeValue::Brake"))));
    expect(report.level).toBe("red");
    expect(report.devices.find((d) => d.key === "Shooter / Motor 1")!.fields).toEqual([
      { field: "Brake / coast when idle", before: "Coast", after: "Brake" },
      { field: "Stator current limit", before: "80 A", after: "60 A" },
    ]);
    expect(report.findings[0]).toMatchObject({ level: "red", area: "hardware" });
  });
  it("reports a safety value that changed on a device but was overridden there", () => {
    const shooter = (inverted: string, amps: string) => `namespace shooter {
inline constexpr int kLeftMotorID = 5;
inline constexpr bool kLeftMotorInverted = true;
inline auto LeftMotorConfigs() {
  return configs::TalonFXConfiguration{}
      .WithMotorOutput(configs::MotorOutputConfigs{}.WithInverted(signals::InvertedValue::${inverted}))
      .WithCurrentLimits(configs::CurrentLimitsConfigs{}.WithStatorCurrentLimit(${amps}));
}
}
`;
    const texts = buildReport(snap(files(shooter("Clockwise_Positive", "80_A"))), snap(files(shooter("CounterClockwise_Positive", "60_A")))).findings.map((f) => f.text);
    expect(texts).toEqual([expect.stringMatching(/Left motor: Stator current limit 80 A → 60 A/), expect.stringMatching(/Positive direction: Clockwise → Counter-clockwise/)]);
  });
  it("reports derived values with the input that changed them, and lookup table rows", () => {
    const report = buildReport(snap(files()), snap(files(SHOOTER.replace("kIdleSpeed = 10", "kIdleSpeed = 12").replace("{4.0, 90.0}", "{4.0, 95.0}"))));
    expect(report.level).toBe("yellow");
    expect(report.settings.find((c) => c.key === "shooter::kShootSpeed")).toMatchObject({ because: ["shooter::kIdleSpeed"] });
    expect(report.settings.find((c) => c.key === "shooter::kHubLUT")!.rows).toEqual([{ input: 4, before: 90, after: 95 }]);
  });
  it("flags driver-control changes in the state machines", () => {
    const report = buildReport(snap(files()), snap(files(SHOOTER, SLIDE, MACHINES("shootHeld"))));
    const machine = report.machines[0];
    expect(machine.transitions).toEqual([
      expect.objectContaining({ key: "OFF -> SHOOTING", kind: "changed", before: "shootHeld && enabled", after: "shootHeld", driver: true }),
    ]);
    expect(machine.marks.edges["OFF-to-SHOOTING"]).toBe("changed");
    expect(report.findings.filter((f) => f.area === "controls")).toEqual([expect.objectContaining({ level: "yellow" })]);
    // The project file wasn't updated, so the robot still runs the old machine.
    expect(report.findings.filter((f) => f.area === "generated")).toHaveLength(1);
  });
  it("labels path-only changes that still finish green", () => {
    const project = structuredClone(sampleProject);
    const pose = project.routines[0].nodes.find((n) => n.kind === "pose")!;
    pose.goal!.x += 0.3;
    const after = { ...files(), "robot.mayhem.json": JSON.stringify(project) };
    const report = buildReport(snap(files()), snap(after));
    const routine = report.routines.find((r) => r.id === project.routines[0].id)!;
    expect(routine.kind).toBe("changed");
    expect(routine.steps[0].details).toContain("target moved 0.30 m");
    expect(routine.before!.poses.length).toBeGreaterThan(2);
    expect(report.level).toBe(routine.after!.status === "completed" ? "green" : "yellow");
  });
  it("reports event markers, aim points and a different first step of an auto", () => {
    const routineDiff = (edit: (r: (typeof sampleProject)["routines"][0]) => void) => {
      const project = structuredClone(sampleProject);
      const marked = project.routines[0].nodes.find((n) => n.kind === "pose")!;
      marked.goal!.markers = [{ kind: "event", t: 0.5, key: "intake" }];
      const before = { ...files(), "robot.mayhem.json": JSON.stringify(project) };
      edit(project.routines[0]);
      const report = buildReport(snap(before), snap({ ...files(), "robot.mayhem.json": JSON.stringify(project) }));
      return report.routines.find((r) => r.id === project.routines[0].id)!;
    };
    const pose = (r: (typeof sampleProject)["routines"][0]) => r.nodes.find((n) => n.kind === "pose")!.goal!;
    expect(routineDiff(() => {}).kind).toBe("same");
    expect(routineDiff((r) => delete pose(r).markers)).toMatchObject({ kind: "changed", steps: [{ details: ["path markers: intake at 50% → none"] }] });
    expect(routineDiff((r) => Object.assign(pose(r).markers![0], { t: 0.8 }))).toMatchObject({ kind: "changed", steps: [{ details: ["path markers: intake at 50% → intake at 80%"] }] });
    expect(routineDiff((r) => Object.assign(pose(r), { headingOffset: Math.PI })).steps[0].details).toContain("heading aim changed");
    expect(routineDiff((r) => void (r.initial = r.nodes[1].id)).kind).toBe("changed");
  });
  it("reports machine changes that are not in a state or transition row", () => {
    const machine = (extra: object, inputs: object = {}) =>
      JSON.stringify({ machines: [{ ...JSON.parse(MACHINES("shootHeld")).machines[0], ...extra, ...inputs }] });
    const diff = (after: string) => buildReport(snap(files(SHOOTER, SLIDE, machine({}))), snap(files(SHOOTER, SLIDE, after)));
    const texts = (after: string) => diff(after).findings.filter((f) => f.area === "machines" || f.area === "controls").map((f) => f.text);
    expect(texts(machine({}))).toEqual([]);
    expect(texts(machine({ initial: "SHOOTING" }))).toEqual(["Shooter: starts in Shooting (was Off)"]);
    expect(texts(machine({ selection: "priority" }))).toEqual(["Shooter: the first true transition now picks the state every tick, top to bottom"]);
    const pressed = machine({}, { inputs: { operator: { shootHeld: { name: "A held (shoot)", event: true } }, internal: { enabled: "Robot enabled" } } });
    expect(texts(pressed)).toEqual(['Shooter: driver input "A held (shoot)" now counts for one tick per press']);
  });
  it("says which robot code changed that it cannot read, instead of calling the change empty", () => {
    const ids = (extra: Record<string, string> = {}) => ({
      "src/main/cpp/subsystems/Superstructure.cpp": "a1",
      "src/main/cpp/Robot.cpp": "b1",
      "src/main/include/subsystems/shooter/ShooterConstants.h": "c1",
      "src/main/include/subsystems/linearslide/LinearSlideConstants.h": "d1",
      "src/main/include/commands/MayhemProject.h": "e1",
      ...extra,
    });
    const before = { ...snap(files()), code: ids() };
    // Logic changed in a .cpp file: nothing the review reads moved, but it is not "no changes".
    const logic = buildReport(before, { ...snap(files()), code: ids({ "src/main/cpp/subsystems/Superstructure.cpp": "a2", "src/main/cpp/sim/New.cpp": "n1" }) });
    expect(logic.level).toBe("yellow");
    expect(logic.otherCode).toEqual([
      { path: "src/main/cpp/sim/New.cpp", kind: "added" },
      { path: "src/main/cpp/subsystems/Superstructure.cpp", kind: "changed" },
    ]);
    expect(logic.findings).toEqual([expect.objectContaining({ level: "yellow", area: "code", text: expect.stringMatching(/New\.cpp, Superstructure\.cpp.*sim proof/) })]);
    // A constants header whose value changed is already shown; one whose values did not change is not.
    const header = buildReport(before, {
      ...snap(files(SHOOTER.replace("80_A", "60_A"))),
      code: ids({ "src/main/include/subsystems/shooter/ShooterConstants.h": "c2", "src/main/include/subsystems/linearslide/LinearSlideConstants.h": "d2" }),
    });
    expect(header.otherCode).toEqual([{ path: "src/main/include/subsystems/linearslide/LinearSlideConstants.h", kind: "changed" }]);
    expect(header.level).toBe("red");
    // The generated header changes with the project it is generated from; alone, it was hand-edited.
    const project = structuredClone(sampleProject);
    project.routines[0].nodes.find((n) => n.kind === "pose")!.goal!.x += 0.3;
    const regenerated = buildReport(before, { ...snap({ ...files(), "robot.mayhem.json": JSON.stringify(project) }), code: ids({ "src/main/include/commands/MayhemProject.h": "e2" }) });
    expect(regenerated.otherCode).toEqual([]);
    expect(buildReport(before, { ...snap(files()), code: ids({ "src/main/include/commands/MayhemProject.h": "e2" }) }).otherCode).toEqual([
      { path: "src/main/include/commands/MayhemProject.h", kind: "changed" },
    ]);
    // Snapshots from older tools carry no content ids: nothing is claimed either way.
    const old = buildReport(snap(files()), snap(files()));
    expect(old.otherCode).toBeUndefined();
    expect(isRobotCode("src/main/deploy/mayhem-build.json")).toBe(false);
    expect(isRobotCode("src/test/cpp/main.cpp")).toBe(false);
    expect(["src/main/java/frc/robot/Robot.java", "vendordeps/Phoenix6.json", "build.gradle"].every(isRobotCode)).toBe(true);
  });
  it("flags sim proof scenarios that were removed or check less", () => {
    const scenarios = (list: object[]) => JSON.stringify({ scenarios: list });
    const hold = { name: "Hold A shoots", steps: ["teleop", "hold A 2"], expect: ["Shooter is SHOOTING by 1 s", "Shooter is OFF at 3 s"] };
    const stow = { name: "X stows", steps: ["teleop", "press X"], expect: ["Intake is STOWED by 1 s"] };
    expect(scenarioChanges(scenarios([hold, stow]), scenarios([hold, stow]))).toEqual([]);
    expect(scenarioChanges(scenarios([hold, stow]), scenarios([{ ...hold, expect: [hold.expect[0]] }, { name: "New one", steps: ["teleop"], expect: [] }]))).toEqual([
      { name: "Hold A shoots", kind: "changed", weaker: true },
      { name: "X stows", kind: "removed", weaker: true },
      { name: "New one", kind: "added", weaker: false },
    ]);
    // An added check is not a weaker proof.
    expect(scenarioChanges(scenarios([stow]), scenarios([{ ...stow, expect: [...stow.expect, "no collisions"] }]))).toEqual([{ name: "X stows", kind: "changed", weaker: false }]);
    const report = buildReport(snap({ ...files(), "tools/mayhem/scenarios.json": scenarios([hold, stow]) }), snap({ ...files(), "tools/mayhem/scenarios.json": scenarios([hold]) }));
    expect(report.findings).toEqual([expect.objectContaining({ level: "yellow", area: "code", text: expect.stringMatching(/scenarios removed: “X stows”/) })]);
  });
  it("reads every settings source in a snapshot", () => {
    expect(settingsOf(snap(files())).length).toBeGreaterThan(10);
  });
});

describe("behavior_diff agent tool", () => {
  const directory = mkdtemp(join(tmpdir(), "mayhem-review-"));
  afterAll(async () => rm(await directory, { recursive: true, force: true }));
  it("compares git revisions and the working tree", async () => {
    const repo = await directory;
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    for (const [path, text] of Object.entries(files())) {
      await mkdir(join(repo, path, ".."), { recursive: true });
      await writeFile(join(repo, path), text);
    }
    git("add", ".");
    git("commit", "-qm", "first");
    expect(await execute("behavior_diff", { repo })).toMatchObject({ level: "none", findings: [] });
    await writeFile(join(repo, "src/main/include/subsystems/shooter/ShooterConstants.h"), SHOOTER.replace("44,", "41,"));
    const working = await execute("behavior_diff", { repo });
    expect(working.level).toBe("red");
    expect(working.findings[0].text).toMatch(/Motor 1.*CAN ID 44 → 41/);
    git("commit", "-qam", "renumber");
    expect((await execute("behavior_diff", { repo, before: "HEAD~1", after: "HEAD" })).level).toBe("red");
  });
});

describe("sim proof scenarios", () => {
  it("reads plain step lines and expectations", () => {
    expect(compileSteps(["teleop", "hold A 2", "press rt", "stick left 0 1", "select auto Depot Sweep"])).toEqual([
      { kind: "mode", mode: "teleop" },
      { kind: "button", button: "A", down: true },
      { kind: "wait", seconds: 2 },
      { kind: "button", button: "A", down: false },
      { kind: "button", button: "RT", down: true },
      { kind: "wait", seconds: 0.06 },
      { kind: "button", button: "RT", down: false },
      { kind: "axis", axis: "leftX", value: 0 },
      { kind: "axis", axis: "leftY", value: -1 },
      { kind: "auto", name: "Depot Sweep" },
    ]);
    expect(() => compileSteps(["hold Z 1"])).toThrow(/Unknown button/);
    expect(parseExpectation("Shooter mode is SHOOTING by 1.5 s")).toEqual({ kind: "state", machine: "Shooter mode", state: "SHOOTING", by: 1.5 });
    expect(parseExpectation("Intake mode never OUTTAKING")).toMatchObject({ never: true });
    expect(parseExpectation("battery stays above 9 V")).toEqual({ kind: "battery", volts: 9 });
  });
  it("builds every button, every auto and the team's scenarios, reporting bad ones", () => {
    const { scenarios, errors } = scenarioSet(sampleProject, JSON.stringify({ scenarios: [{ name: "Hold A", steps: ["teleop", "hold A 1"], expect: ["Shooter is ON by 1 s"] }, { name: "Bad", steps: ["fly"] }] }));
    expect(scenarios.filter((s) => s.group === "button")).toHaveLength(32);
    expect(scenarios.filter((s) => s.group === "auto")).toHaveLength(sampleProject.routines.length);
    expect(scenarios.find((s) => s.group === "custom")).toMatchObject({ id: "custom-hold-a", expect: ["Shooter is ON by 1 s"] });
    expect(errors).toEqual([expect.stringMatching(/^scenarios\.json #2: Unknown step "fly"\. Steps: /)]);
  });
  it("says what a scenario does and when", () => {
    expect(stepTimeline(["teleop", "wait 0.5", "press X", "wait 1.5", "press X", "hold A 2", "wait 1"])).toEqual([
      { time: 0, text: "Teleop" },
      { time: 0.5, text: "Tap X" },
      { time: 2.06, text: "Tap X" },
      { time: 2.12, text: "Hold A for 2 s" },
    ]);
  });
  it("finds the sim differences about one machine", () => {
    const scenario = (name: string) => ({ id: name, name, group: "button" as const, alliance: "blue" as const, field: true, steps: [], expect: [] });
    const found = machineDifferences(
      [
        { scenario: scenario("Tap X"), differences: ["Intake mode: INTAKING 0.3 s later", "Shooter mode: OFF ⇒ REV"] },
        { scenario: scenario("Hold A"), differences: ["Intake mode extra: x"] },
      ],
      "Intake mode",
    );
    expect(found).toEqual([{ scenario: scenario("Tap X"), text: "INTAKING 0.3 s later" }]);
  });
  it("gives team scenarios with similar names their own ids, so neither replaces the other's run", () => {
    const list = ["Hold A, shoot", "Hold A shoot", "Hold A shoot"].map((name) => ({ name, steps: ["teleop"] }));
    const ids = scenarioSet(undefined, JSON.stringify({ scenarios: list })).scenarios.filter((s) => s.group === "custom").map((s) => s.id);
    expect(ids).toEqual(["custom-hold-a-shoot", "custom-hold-a-shoot-2", "custom-hold-a-shoot-3"]);
  });
  it("runs every scenario on the simulated field unless a team scenario turns it off", () => {
    const { scenarios } = scenarioSet(sampleProject, JSON.stringify({ scenarios: [{ name: "On", steps: ["teleop"] }, { name: "Off", field: false, steps: ["teleop"] }] }));
    expect(scenarios.filter((s) => s.name !== "Off").every((s) => s.field)).toBe(true);
    expect(scenarios.find((s) => s.name === "Off")!.field).toBe(false);
  });
  const machine = machineFromSpec(JSON.parse(MACHINES("shootHeld")).machines[0]);
  const outcome = (changes: [number, string][], extra: Partial<Outcome> = {}): Outcome => ({
    tracks: [{ name: "Shooter", channel: "Mayhem/States/Shooter/state", changes: changes.map(([time, value]) => ({ time, value })) }],
    poses: [],
    offset: 0,
    duration: 4,
    ...extra,
  });
  it("judges expectations and flags flickering states", () => {
    const s = { id: "x", name: "x", group: "custom" as const, alliance: "blue" as const, field: false, steps: [], expect: ["Shooter is SHOOTING by 1.5 s", "Shooter is OFF at 3 s", "Shooter never Off"] };
    expect(checkExpectations(s, outcome([[0, "OFF"], [1.2, "SHOOTING"], [2.8, "OFF"]]), [machine]).map((c) => c.pass)).toEqual([true, true, false]);
    const flicker = Array.from({ length: 20 }, (_, i) => [2 + i * 0.02, i % 2 ? "OFF" : "SHOOTING"] as [number, string]);
    const checks = checkExpectations({ ...s, expect: [] }, outcome([[0, "OFF"], ...flicker]), [machine]);
    expect(checks).toEqual([expect.objectContaining({ pass: false, detail: "Flips between SHOOTING and OFF 20 times (2.0–2.4 s)" })]);
  });
  it("reads operator, trigger, Driver Station, sensor and wait-until steps", () => {
    expect(compileSteps(["operator press A", "controller 2 down B", "operator stick right 0.5 1", "trigger LT 0.4", "operator trigger RT 1"])).toEqual([
      { kind: "button", button: "A", down: true, controller: 1 },
      { kind: "wait", seconds: 0.06 },
      { kind: "button", button: "A", down: false, controller: 1 },
      { kind: "button", button: "B", down: true, controller: 2 },
      { kind: "axis", axis: "rightX", value: 0.5, controller: 1 },
      { kind: "axis", axis: "rightY", value: -1, controller: 1 },
      { kind: "axis", axis: "leftTrigger", value: 0.4 },
      { kind: "axis", axis: "rightTrigger", value: 1, controller: 1 },
    ]);
    expect(compileSteps(["match time 20", "game data B", "fms on", "estop", "estop off", "station red 3"])).toEqual([
      { kind: "matchTime", seconds: 20 },
      { kind: "gameData", text: "B" },
      { kind: "fms", on: true },
      { kind: "estop", on: true },
      { kind: "estop", on: false },
      { kind: "station", alliance: "red", number: 3 },
    ]);
    expect(compileSteps(["set DIO 3 true", "set AI 0 2.5", 'set "Gyro:Pigeon2[1]" yaw 90'])).toEqual([
      { kind: "device", type: "DIO", device: "3", value: "true" },
      { kind: "device", type: "AI", device: "0", value: "2.5" },
      { kind: "device", type: "SimDevice", device: "Gyro:Pigeon2[1]", key: "yaw", value: "90" },
    ]);
    expect(compileSteps(["wait until Shooter mode is SHOOTING within 3 s", "wait until /Shooter/Velocity above 40"])).toEqual([
      { kind: "waitUntil", text: "wait until Shooter mode is SHOOTING within 3 s", topics: ["Mayhem/States/Shooter mode/state", "Mayhem/States/ShooterMode/state", "Shooter mode"], op: "is", value: "SHOOTING", seconds: 3 },
      { kind: "waitUntil", text: "wait until /Shooter/Velocity above 40", topics: ["/Shooter/Velocity"], op: "above", value: "40", seconds: 10 },
    ]);
    expect(() => compileSteps(["operator teleop"])).toThrow(/only press, hold/);
    expect(() => compileSteps(["trigger LT 2"])).toThrow(/0\.\.1/);
    expect(() => compileSteps(["set DIO 1 maybe"])).toThrow(/true or false/);
    expect(stepTimeline(["teleop", "operator press A", "wait 1", "wait until Shooter mode is SHOOTING", "estop"]).map((s) => s.text)).toEqual([
      "Teleop",
      "Operator: Tap A",
      "Wait until Shooter mode is SHOOTING",
      "E-stop",
    ]);
    const lines = ["teleop", "wait until Shooter is SHOOTING within 2 s", "press A", "wait until Shooter is OFF within 1 s", "press B"];
    expect(stepTimeline(lines, [{ text: lines[1], from: 0, met: true, time: 1.24 }, { text: lines[3], from: 1.3, met: false }]).map((s) => s.time)).toEqual([0, 0, 1.24, 1.3, 2.3]);
  });
  it("judges logged values, where the robot is and wait-until steps", () => {
    expect(parseExpectation("value Shooter/VelocityRPS above 50 by 2 s")).toEqual({ kind: "value", channel: "Shooter/VelocityRPS", op: "above", value: "50", by: 2 });
    expect(parseExpectation("value Intake/HasPiece never is true")).toEqual({ kind: "value", channel: "Intake/HasPiece", op: "is", value: "true", never: true });
    expect(parseExpectation("robot within 0.3 m of (3.2, 4.1) by 5 s")).toEqual({ kind: "near", radius: 0.3, x: 3.2, y: 4.1, by: 5 });
    expect(() => parseExpectation("value X above fast")).toThrow(/needs a number/);
    const recording = {
      name: "r",
      duration: 4,
      warnings: [],
      channels: [
        { name: "/RealOutputs/Shooter/VelocityRPS", type: "double", samples: [0, 1, 2, 3].map((t) => ({ time: t, value: t * 20 })) },
        { name: "/RealOutputs/Intake/HasPiece", type: "boolean", samples: [{ time: 0, value: false }] },
      ],
    } as unknown as Recording;
    const s = {
      id: "v",
      name: "v",
      group: "custom" as const,
      alliance: "blue" as const,
      field: false,
      steps: [],
      expect: ["value Shooter/VelocityRPS above 50 by 2 s", "value Shooter/VelocityRPS above 50 by 3 s", "value intake/haspiece never is true", "value Nope is 1", "robot within 0.5 m of 2, 0 by 3 s", "robot within 0.5 m of 9, 9"],
    };
    const o = outcomeOf(recording, [], undefined, 4, { channels: signalQueries(s), waits: [{ text: "wait until Shooter mode is SHOOTING", from: 0, met: false, topic: "/Mayhem/States/ShooterMode/state", last: "OFF" }] });
    o.poses = [0, 1, 2, 3].map((t) => ({ time: t, x: t, y: 0, heading: 0 }));
    const checks = checkExpectations(s, o, []);
    expect(checks.map((c) => c.pass)).toEqual([false, false, true, true, false, true, false]);
    expect(checks[0].detail).toBe("Never came true (/Mayhem/States/ShooterMode/state was OFF at the end)");
    expect(checks[1].detail).toBe("/RealOutputs/Shooter/VelocityRPS above 50 at 3.00 s");
    expect(checks[4].detail).toBe('No logged channel matches "Nope"');
    expect(checks[6].detail).toMatch(/^Closest/);
  });
  it("compares before and after runs: states, timing, auto result and path", () => {
    expect(compareOutcomes(outcome([[0, "OFF"], [1, "SHOOTING"]]), outcome([[0, "OFF"], [1, "REV"]])).differences).toEqual(["Shooter: now also REV; no longer SHOOTING"]);
    const path = (dy: number) => ({ poses: [0, 1, 2].map((t) => ({ time: t, x: t, y: t === 2 ? dy : 0, heading: 0 })) });
    expect(compareOutcomes(outcome([[0, "OFF"], [1, "SHOOTING"]], path(0)), outcome([[0, "OFF"], [1.05, "SHOOTING"]], path(0.1))).same).toBe(true);
    const diff = compareOutcomes(outcome([[0, "OFF"], [1, "SHOOTING"]], { ...path(0), autoStatus: "Completed" }), outcome([[0, "OFF"], [2, "SHOOTING"]], { ...path(0.6), autoStatus: "Failed" }));
    expect(diff.differences).toEqual([
      "Shooter: same steps, up to 1.0 s later",
      "Auto result: Completed ⇒ Failed",
      "Path: up to 0.60 m from the old path (at 2.0 s)",
    ]);
  });
  it("treats a starting state logged at the scenario's start as no change", () => {
    // Newer Mayhem logs each machine's starting state at t = 0; older logs began at the first transition.
    expect(compareOutcomes(outcome([[0.02, "REV"], [1, "SHOOTING"]]), outcome([[0, "OFF"], [0.02, "REV"], [1, "SHOOTING"]])).same).toBe(true);
    expect(compareOutcomes(outcome([[0, "OFF"], [0.02, "REV"]]), outcome([[0.02, "REV"]])).same).toBe(true);
    // The old log's first record repeats the starting state the new log recorded at t = 0.
    expect(compareOutcomes(outcome([[0.02, "OFF"], [1, "REV"]], { logStart: 0.02 }), outcome([[0, "OFF"], [1, "REV"]])).same).toBe(true);
    // A first record later in the run is a real step.
    expect(compareOutcomes(outcome([[1, "REV"]]), outcome([[0.5, "OFF"], [1, "REV"]])).same).toBe(false);
  });
  it("doesn't compare what happened before the other run's log began", () => {
    // The old log opened at 0.06 s and missed OFF → REV at 0.02 s (states are logged on change).
    const late = outcome([[0.52, "SHOOTING"], [2.6, "REV"]], { logStart: 0.06 });
    expect(compareOutcomes(late, outcome([[0, "OFF"], [0.02, "REV"], [0.52, "SHOOTING"], [2.6, "REV"]])).same).toBe(true);
    // A log that began on time did see the robot stay OFF.
    expect(compareOutcomes(outcome([[0.52, "SHOOTING"], [2.6, "REV"]]), outcome([[0, "OFF"], [0.02, "REV"], [0.52, "SHOOTING"], [2.6, "REV"]])).same).toBe(false);
  });
});

describe("generated robot code", () => {
  it("flags machine and auto changes the generated code doesn't carry", () => {
    const project = structuredClone(sampleProject);
    project.routines[0].nodes.find((n) => n.kind === "pose")!.goal!.x += 0.3;
    const header = { "src/main/include/commands/MayhemProject.h": "// generated" };
    const report = buildReport(snap({ ...files(), ...header }), snap({ ...files(SHOOTER, SLIDE, MACHINES("shootHeld")), ...header, "robot.mayhem.json": JSON.stringify(project) }));
    expect(report.findings.filter((f) => f.area === "generated").map((f) => f.text)).toEqual([
      expect.stringMatching(/machines.json changed but the project file's machines did not/),
      expect.stringMatching(/autos changed in robot.mayhem.json but MayhemProject.h did not/),
    ]);
    expect(report.level).toBe("red");
  });
});

describe("sim proofs kept on commits", () => {
  const at = "2026-11-13T19:05:00.000Z";
  it("keeps the newest run per compared version in a commit's note", () => {
    const clean = { before: "base000", at, by: "claude", ran: 41, failed: [], different: [] };
    expect(proofText(clean)).toBe("41 scenarios pass, same behavior");
    expect(proofText({ ...clean, different: ["tap X", "hold A"] })).toBe("41 scenarios pass, 2 behave differently");
    expect(proofText({ ...clean, different: ["tap X"] })).toBe("41 scenarios pass, 1 behaves differently");
    expect(proofText({ ...clean, ran: 1, failed: ["Hold A shoots"] })).toBe("1 of 1 scenario failed");
    expect(summarizeProof({ results: [{ scenario: { name: "tap X" }, failed: false, differences: ["x"] }, { scenario: { name: "Depot" }, failed: true, differences: [] }] as never, passed: false, changed: 1 }, { by: "Maya", before: "base000", partial: true })).toEqual({
      before: "base000",
      by: "Maya",
      ran: 2,
      failed: ["Depot"],
      different: ["tap X"],
      partial: true,
    });

    expect(parseProofNote(undefined)).toEqual([]);
    expect(parseProofNote("not json")).toEqual([]);
    expect(parseProofNote(JSON.stringify({ format: "something-else", proofs: [clean] }))).toEqual([]);
    const note = withProof(null, clean);
    expect(parseProofNote(note)).toEqual([clean]);
    // A later run against the same version replaces it; a run against another version is kept beside it.
    const later = { ...clean, at: "2026-11-13T20:00:00.000Z", by: "Maya", failed: ["Depot Sweep"] };
    const other = { ...clean, before: "main111", at: "2026-11-13T19:30:00.000Z" };
    const both = parseProofNote(withProof(withProof(note, other), later));
    expect(both.map((p) => [p.before, p.by])).toEqual([["base000", "Maya"], ["main111", "claude"]]);
    // Reviewing against a base shows the run against that base, else the newest one there is.
    expect(proofFor(both, "main111")!.by).toBe("claude");
    expect(proofFor(both, "elsewhere")!.by).toBe("Maya");
    expect(proofFor([], "base000")).toBeUndefined();
  });

  it("lists branches as changes, finds them in main however they were merged, and keeps proofs on their commits", async () => {
    const repo = await mkdtemp(join(tmpdir(), "mayhem-branches-"));
    try {
      const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" }).toString().trim();
      git("init", "-q", "-b", "main");
      git("config", "user.email", "test@example.com");
      git("config", "user.name", "Test");
      for (const [path, text] of Object.entries(files())) {
        await mkdir(join(repo, path, ".."), { recursive: true });
        await writeFile(join(repo, path), text);
      }
      git("add", ".");
      git("commit", "-qm", "robot");
      const start = git("rev-parse", "HEAD");
      const commit = async (path: string, text: string, message: string) => {
        await mkdir(join(repo, path, ".."), { recursive: true });
        await writeFile(join(repo, path), text);
        git("add", ".");
        git("commit", "-qm", message);
        return git("rev-parse", "HEAD");
      };
      for (const name of ["agent/merge-me", "agent/squash-me", "agent/open"]) {
        git("checkout", "-q", "-b", name, start);
        await commit(`src/main/cpp/${name.slice(6)}.cpp`, "void A() {}\n", `${name} 1`);
        await commit(`src/main/cpp/${name.slice(6)}.cpp`, "void A() { B(); }\n", `${name} 2`);
      }
      const open = git("rev-parse", "agent/open");
      git("checkout", "-q", "main");
      await commit("NOTES.md", "main moves on\n", "main moves on");
      git("merge", "-q", "--no-ff", "agent/merge-me", "-m", "Merge agent/merge-me");
      git("merge", "-q", "--squash", "agent/squash-me");
      git("commit", "-qm", "squash-me (#2)");

      const { main, branches } = await execute("list_changes", { repo });
      expect(main).toMatchObject({ rev: "main", sha: git("rev-parse", "main") });
      const by = (name: string) => branches.find((b: { name: string }) => b.name === name);
      expect(branches.map((b: { name: string }) => b.name).sort()).toEqual(["agent/merge-me", "agent/open", "agent/squash-me"]);
      for (const name of ["agent/merge-me", "agent/squash-me", "agent/open"]) expect(by(name)).toMatchObject({ base: start, ahead: 2 });
      expect(by("agent/merge-me").merged).toBe(true);
      expect(by("agent/squash-me").merged).toBe(true); // the patch is in main, the commits are not
      expect(by("agent/open")).toMatchObject({ merged: false, sha: open, subject: "agent/open 2", author: "Test" });

      // Made again on another branch along with more, and merged from there: no commit or patch
      // matches, but main has the same code.
      git("checkout", "-q", "-b", "agent/redone", start);
      await commit("src/main/cpp/redone.cpp", "void A() {}\n", "agent/redone 1");
      await commit("src/main/cpp/redone.cpp", "void A() { B(); }\n", "agent/redone 2");
      const redone = git("rev-parse", "HEAD");
      git("checkout", "-q", "main");
      await writeFile(join(repo, "NOTES.md"), "and more\n");
      await commit("src/main/cpp/redone.cpp", "void A() { B(); }\n", "redo it in one go (#3)");
      expect(await reaches(repo, start, redone, "main")).toBe(true);

      // The same question for any commit: what the robot runs, what a log ran.
      expect(await reaches(repo, start, open, "main")).toBe(false);
      expect(await reaches(repo, start, open, open)).toBe(true);
      expect(await reaches(repo, start, open, "0123456789012345678901234567890123456789")).toBeUndefined();

      // `base` compares a branch with where it left main: main's own later commits are not its changes.
      git("checkout", "-q", "agent/open");
      const diff = await execute("behavior_diff", { repo, base: "main", after: "HEAD" });
      expect(diff.before.rev).toBe(start);
      expect(diff.findings).toEqual([expect.objectContaining({ area: "code", text: expect.stringMatching(/open\.cpp/) })]);
      await expect(execute("behavior_diff", { repo, base: "main", before: "HEAD~1" })).rejects.toThrow(/not both/);

      // A proof stays on the commit it ran on; a newer commit has none.
      expect(await readProofNotes(repo, [open])).toEqual([null]);
      const kept = await recordProof(repo, "HEAD", { before: start, at, by: "claude", ran: 40, failed: [], different: ["hold LT"] });
      expect(kept).toEqual([{ before: start, at, by: "claude", ran: 40, failed: [], different: ["hold LT"] }]);
      const newer = await commit("src/main/cpp/open.cpp", "void A() { C(); }\n", "agent/open 3");
      expect(parseProofNote((await readProofNotes(repo, [open]))[0])).toHaveLength(1);
      expect(await readProofNotes(repo, [newer])).toEqual([null]);
      await expect(recordProof(repo, "no-such-branch", kept[0])).rejects.toThrow(/not a commit/);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });
});

describe("robot explainer", () => {
  it("builds parts from devices, machines and the team's words", () => {
    const settings = readSettings(Object.entries(files()).map(([path, text]) => ({ path, text })));
    const machines = [machineFromSpec(JSON.parse(MACHINES("shootHeld")).machines[0])];
    const explainer = parseExplainer(JSON.stringify({ parts: { Shooter: "Launches pieces." } }));
    const parts = robotParts(readDevices(settings), settings, machines, explainer);
    expect(parts.map((p) => p.name)).toEqual(["Shooter", "Linear slide"]);
    expect(parts[0]).toMatchObject({ about: "Launches pieces.", controls: [{ input: "A held (shoot)", machine: "Shooter" }], paths: ["src/main/include/subsystems/shooter", "src/main/cpp/subsystems/shooter"] });
    expect(parseExplainer("not json")).toEqual({ parts: {} });
  });
});
