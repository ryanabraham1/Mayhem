import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { analyze, modeChannels } from "../src/suite/core/analysis";
import { phasesOf } from "../src/suite/core/logdiagnose";
import { meaningful } from "../src/suite/core/logquery";
import { parseWPILog } from "../src/suite/core/wpilog";
import { autoDashboard } from "../src/studio/core/layout";
import { matchPeriods } from "../src/studio/core/match";
import { mergeOffset } from "../src/studio/core/merge";
import { mergeLogs } from "../src/studio/core/mergeJob";
import { WPILogWriter } from "../src/studio/core/logwriter";
import { LogData } from "../src/studio/core/source";
import { redAllianceAt } from "../src/studio/views/Field2D";
import { indexWPILog } from "../src/studio/core/wpilog";

/** As WPILib 2027's DataLogManager writes it: one packed control word, no DS:enabled/autonomous/test. */
const SCHEMA = "uint64 opModeHash:56;enum{unknown=0,autonomous=1,teleoperated=2,utility=3} uint64 robotMode:2;bool enabled:1;bool eStop:1;bool fmsAttached:1;bool dsAttached:1;";
const HASH = (BigInt(0xabcdef) << BigInt(32)) | BigInt(0x12345678);
function controlWord(mode: number, enabled: boolean) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, HASH | (BigInt(mode) << BigInt(56)) | (BigInt(enabled ? 1 : 0) << BigInt(58)) | (BigInt(1) << BigInt(61)), true);
  return bytes;
}
/** Disabled 2 s, auto to 17 s, teleop from 18 s to 40 s, utility (test) 45-50 s. */
const STATES: [number, number, boolean][] = [[0, 1, false], [2, 1, true], [17, 1, false], [18, 2, true], [40, 2, false], [45, 3, true], [50, 3, false]];
function matchLog(clock: number, opts: { name?: string; schema?: boolean } = {}) {
  const w = new WPILogWriter("");
  const us = (s: number) => (clock + s) * 1e6;
  if (opts.schema !== false) w.bytes(w.entry("/.schema/struct:ControlWord", "structschema"), us(0), new TextEncoder().encode(SCHEMA));
  const word = w.entry(opts.name ?? "DS:controlWord", "struct:ControlWord");
  const volts = w.entry("/SystemStats/BatteryVoltage", "double");
  let next = 0;
  for (let i = 0; i <= 600; i++) {
    const t = i / 10;
    while (next < STATES.length && STATES[next][0] <= t) {
      w.bytes(word, us(STATES[next][0]), controlWord(STATES[next][1], STATES[next][2]));
      next++;
    }
    const v = new Uint8Array(8);
    new DataView(v.buffer).setFloat64(0, 11.9 - (t >= 2 ? 0.5 : 0) + (i % 2) * 0.01, true);
    w.bytes(volts, us(t), v);
  }
  return w.finish();
}
const open = (buffer: ArrayBuffer) => new LogData("m.wpilog", buffer, indexWPILog(buffer));
const periods = (buffer: ArrayBuffer, clock = 0) => matchPeriods(open(buffer)).map((p) => [p.mode, p.start - clock, p.end - clock]);
const PERIODS = [["auto", 2, 17], ["teleop", 18, 40], ["test", 45, 50]];

describe("Studio reads WPILib 2027's packed match state", () => {
  it("finds auto, teleop and test in DS:controlWord", () => {
    expect(periods(matchLog(0))).toEqual(PERIODS);
  });
  it("finds them on live NetworkTables and in logged NetworkTables, with or without the schema", () => {
    expect(periods(matchLog(0, { name: "/DriverStation/ControlWord" }))).toEqual(PERIODS);
    expect(periods(matchLog(0, { name: "NT:/DriverStation/ControlWord", schema: false }))).toEqual(PERIODS);
  });
  it("lines two logs up by it, and still finds it once merged", () => {
    const a = matchLog(100),
      b = matchLog(0);
    expect(mergeOffset(open(a), open(b))).toBeCloseTo(100, 3);
    const merged = mergeLogs({ logs: [[{ name: "a.wpilog", bytes: new Uint8Array(a) }], [{ name: "b.wpilog", bytes: new Uint8Array(b) }]] });
    expect(matchPeriods(new LogData("m", merged.buffer, merged.index)).map((p) => p.mode)).toEqual(["auto", "teleop", "test"]);
  });
  it("puts the enabled flag on the first dashboard's graph", () => {
    const log = open(matchLog(0));
    const d = autoDashboard(log.entries.map((e) => ({ id: e.key, name: e.name, type: e.type })));
    const signal = Object.values(d.panes).flatMap((p) => p.signals).find((s) => s.axis === "discrete");
    expect(signal?.id).toBe("DS:controlWord#enabled");
    expect(log.valueAt(signal!.id, 10)).toBe(true);
  });
});

describe("Logs reads WPILib 2027's packed match state", () => {
  it("splits the log into phases", () => {
    const recording = parseWPILog(matchLog(0), "m.wpilog");
    expect(phasesOf(recording).map((p) => [p.mode, p.start, p.end])).toEqual([["disabled", 0, 2], ["auto", 2, 17], ["disabled", 17, 18], ["teleop", 18, 40], ["disabled", 40, 45], ["test", 45, 50], ["disabled", 50, 60]]);
  });
  it("reads the mode by number too, and the match state from NetworkTables", () => {
    const at = (value: number | boolean, time: number) => ({ time, value });
    const { enabled, auto, test } = modeChannels({
      name: "m", duration: 10, warnings: [], channels: [
        { name: "NT:/DriverStation/ControlWord/enabled", type: "boolean", samples: [at(true, 0)] },
        { name: "NT:/DriverStation/ControlWord/robotMode", type: "double", samples: [at(1, 0), at(3, 5)] },
      ],
    });
    expect(enabled?.samples[0].value).toBe(true);
    expect(auto?.samples.map((s) => s.value)).toEqual([true, false]);
    expect(test?.samples.map((s) => s.value)).toEqual([false, true]);
  });
  it("reads resting battery voltage from before the first enable", () => {
    const { findings } = analyze(parseWPILog(matchLog(0), "m.wpilog"));
    expect(findings.find((f) => f.id === "battery-resting")?.detail).toContain("Resting voltage 11.9");
  });
  it("leaves the op mode hash and the NetworkTables copy out of the signals worth searching", () => {
    const names = meaningful(parseWPILog(matchLog(0), "m.wpilog")).map((c) => c.name);
    expect(names).toContain("DS:controlWord/enabled");
    expect(names.filter((n) => /opModeHash/.test(n))).toEqual([]);
    expect(meaningful(parseWPILog(matchLog(0, { name: "NT:/DriverStation/ControlWord" }), "m.wpilog")).filter((c) => c.name.startsWith("NT:"))).toEqual([]);
  });
});

describe("a log WPILib 2027.1-1.0-beta wrote itself", () => {
  const file = readFileSync("tests/fixtures/wpilib-2027-beta1.wpilog");
  const buffer = new Uint8Array(file).buffer;
  it("has its auto and teleop in Studio and Logs", () => {
    const log = open(buffer);
    expect(matchPeriods(log).map((p) => [p.mode, Math.round((p.end - p.start) * 100) / 100])).toEqual([["auto", 1], ["teleop", 0.5]]);
    expect(phasesOf(parseWPILog(buffer, "m")).map((p) => [p.mode, p.start, p.end])).toEqual([["auto", 0, 1], ["teleop", 1, 1.5], ["disabled", 1.5, 1.54]]);
    expect(redAllianceAt(log, log.start)).toBe(true);
  });
});
