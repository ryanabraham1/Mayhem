import { describe, expect, it } from "vitest";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";
import { isFormulaEntry, unitKeyForLabel } from "../src/studio/core/computed.ts";
import { signalUnit } from "../src/studio/core/graphData.ts";

const us = (s: number) => Math.round(s * 1e6);
const FORMULA = (extra: Record<string, unknown> = {}) => JSON.stringify({ "doglog.formula": 1, source: "DogLog", ...extra });

/** A DogLog-style log: entries under /Robot, formulas logged as strings marked in their metadata. */
function doglogLog() {
  const log = new LiveLog("doglog.wpilog");
  const setpoint = log.entry("/Robot/Shooter/Setpoint", "double", JSON.stringify({ unit: "rpm" }));
  const measured = log.entry("/Robot/Shooter/Measured", "double", JSON.stringify({ unit: "rpm" }));
  const x = log.entry("/Robot/Drive/X", "double", JSON.stringify({ unit: "meters" }));
  const heading = log.entry("/Robot/Drive/HeadingDegrees", "double");
  const state = log.entry("/Robot/Shooter/State", "string");
  const error = log.entry("/Robot/Shooter/Error", "string", FORMULA());
  const ready = log.entry("/Robot/Shooter/Ready", "string", FORMULA());
  const pose = log.entry("/Robot/Drive/Pose", "string", FORMULA());
  const broken = log.entry("/Robot/Broken", "string", FORMULA());
  const missing = log.entry("/Robot/Missing", "string", FORMULA());
  const accel = log.entry("/Robot/Drive/Accel", "string", FORMULA());
  const loopA = log.entry("/Robot/A", "string", FORMULA());
  const loopB = log.entry("/Robot/B", "string", FORMULA());
  log.append(error, 0, encodeValue("string", "abs(Shooter.Setpoint - Shooter.Measured)")!);
  log.append(ready, 0, encodeValue("string", 'Shooter.State == "Shoot" and abs(Shooter.Setpoint - Shooter.Measured) < 5')!);
  log.append(pose, 0, encodeValue("string", "Pose2d(Drive.X, 1[m], Drive.HeadingDegrees)")!);
  log.append(broken, 0, encodeValue("string", "abs(Shooter.Setpoint - ")!);
  log.append(missing, 0, encodeValue("string", "Nope.Here * 2")!);
  log.append(accel, 0, encodeValue("string", "derivative(Drive.X)")!);
  log.append(loopA, 0, encodeValue("string", "`B` * 2")!);
  log.append(loopB, 0, encodeValue("string", "`A` + 1")!);
  for (let i = 0; i <= 100; i++) {
    const t = i * 0.02;
    log.append(setpoint, us(t), encodeValue("double", 3000)!);
    log.append(measured, us(t), encodeValue("double", 3000 - 100 + i)!);
    log.append(x, us(t), encodeValue("double", 2 * t)!);
    log.append(heading, us(t), encodeValue("double", 90)!);
    if (i % 25 === 0) log.append(state, us(t), encodeValue("string", i >= 50 ? "Shoot" : "Idle")!);
  }
  return log.snapshot();
}

describe("computed entries", () => {
  it("recognizes DogLog's formula entries by their metadata", () => {
    expect(isFormulaEntry({ type: "string", metadata: FORMULA() })).toBe(true);
    expect(isFormulaEntry({ type: "string", metadata: JSON.stringify({ "doglog.formula": "1" }) })).toBe(true);
    expect(isFormulaEntry({ type: "string", metadata: "" })).toBe(false);
    expect(isFormulaEntry({ type: "double", metadata: FORMULA() })).toBe(false);
  });

  it("evaluates a logged formula into a numeric series with its unit, reading paths relative to /Robot", () => {
    const log = doglogLog();
    const e = log.entry("/Robot/Shooter/Error")!;
    expect(e.type).toBe("double");
    const s = log.numbers("/Robot/Shooter/Error")!;
    expect(s.v.length).toBe(101);
    expect(s.v[0]).toBeCloseTo(100);
    expect(s.v[100]).toBeCloseTo(0);
    expect(log.valueAt("/Robot/Shooter/Error", 1)).toBeCloseTo(50);
    expect(signalUnit(log, "/Robot/Shooter/Error")).toBe("rotationsPerMinute");
    expect(log.computed.get("/Robot/Shooter/Error")!.inputs).toEqual(["/Robot/Shooter/Setpoint", "/Robot/Shooter/Measured"]);
    // The derivative of x = 2 m/s · t is 2 m/s.
    const accel = log.numbers("/Robot/Drive/Accel")!;
    expect(accel.v[50]).toBeCloseTo(2);
    expect(unitKeyForLabel(log.computed.get("/Robot/Drive/Accel")!.resultUnit)).toBe("metersPerSecond");
  });

  it("makes booleans from conditions (strings compared too) and structs the field views can read", () => {
    const log = doglogLog();
    expect(log.entry("/Robot/Shooter/Ready")!.type).toBe("boolean");
    expect(log.valueAt("/Robot/Shooter/Ready", 0.5)).toBe(false);
    expect(log.valueAt("/Robot/Shooter/Ready", 1.99)).toBe(true);
    expect(log.entry("/Robot/Drive/Pose")!.type).toBe("struct:Pose2d");
    expect(log.children("/Robot/Drive/Pose").map((c) => c.name)).toEqual(["translation/x", "translation/y", "rotation/value"]);
    const pose = log.valueAt("/Robot/Drive/Pose", 1) as { translation: { x: number; y: number }; rotation: { value: number } };
    expect(pose.translation.x).toBeCloseTo(2);
    expect(pose.translation.y).toBe(1);
    expect(pose.rotation.value).toBeCloseTo(Math.PI / 2);
    expect(log.numbers("/Robot/Drive/Pose#translation/x")!.v[50]).toBeCloseTo(2);
    expect(log.valueAt("/Robot/Drive/Pose#rotation/value", 1)).toBeCloseTo(Math.PI / 2);
  });

  it("reports syntax errors, missing inputs and cycles, and leaves those entries without values", () => {
    const log = doglogLog();
    expect(log.computed.get("/Robot/Broken")!.problem).toBe("The formula ends too early.");
    expect(log.computed.get("/Robot/Broken")!.problemAt).toEqual({ from: 23, to: 23 });
    expect(log.computed.get("/Robot/Missing")!.problem).toBe("`/Nope/Here` isn't in this log.");
    expect(log.computed.get("/Robot/A")!.problem).toBe("It depends on itself.");
    expect(log.computed.get("/Robot/B")!.problem).toBe("It depends on itself.");
    expect(log.entry("/Robot/Broken")!.count).toBe(0);
    expect(log.numbers("/Robot/Missing")!.v.length).toBe(0);
    expect(JSON.parse(log.entry("/Robot/Broken")!.metadata).problem).toBe("The formula ends too early.");
  });

  it("adds dashboard-defined entries, which can use computed ones, and keeps decoded series when they change", () => {
    const log = doglogLog();
    const setpoint = log.numbers("/Robot/Shooter/Setpoint");
    const next = log.withDefinitions([
      { name: "/Mine/ErrorPct", formula: "Robot.Shooter.Error / Robot.Shooter.Setpoint * 100" },
      { name: "/Mine/ErrorRps", formula: "Robot.Shooter.Error", unit: "rot/s" },
      // A logged entry's name wins over a definition.
      { name: "/Robot/Shooter/Setpoint", formula: "1" },
    ]);
    expect(next.numbers("/Robot/Shooter/Setpoint")).toBe(setpoint);
    expect(next.valueAt("/Mine/ErrorPct", 0)).toBeCloseTo(100 / 30);
    expect(next.valueAt("/Mine/ErrorRps", 0)).toBeCloseTo(100 / 60);
    expect(next.computed.get("/Mine/ErrorPct")!.defined).toBe(true);
    expect(next.computed.has("/Robot/Shooter/Setpoint")).toBe(false);
    const again = next.withDefinitions([]);
    expect(again.entry("/Mine/ErrorPct")).toBeUndefined();
    expect(again.entries.some((e) => e.name === "/Mine/ErrorRps")).toBe(false);
  });
});
