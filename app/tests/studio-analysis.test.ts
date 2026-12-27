import { describe, expect, it } from "vitest";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";
import { affine, convert, evalFactor, filteredUnit, unitForMetadata, unitForName, unitSymbol } from "../src/studio/core/units.ts";
import { Decimated, alertRows, alertSpans, axisUnits, differentiate, fieldSeries, fieldTransform, integrate, signalUnit } from "../src/studio/core/graphData.ts";
import { formatTime } from "../src/studio/views/canvas";
import { autoBins, histogram, measures, quantileSorted, sampleTimes, sortedSamples } from "../src/studio/core/statistics.ts";
import { parseAnsi, stripAnsi } from "../src/studio/core/ansi.ts";
import { consoleLines, filterLines } from "../src/studio/views/ConsoleView.tsx";
import { changeTimes } from "../src/studio/views/TableView.tsx";
import { moveSignal } from "../src/studio/views/SignalChips.tsx";
import { withAxis, axisSettings } from "../src/studio/views/graphAxis.ts";
import type { Pane } from "../src/studio/core/layout.ts";

const us = (s: number) => Math.round(s * 1e6);

function testLog() {
  const log = new LiveLog("t.wpilog");
  const pos = log.entry("/Arm/PositionDegrees", "double");
  const vel = log.entry("/Drive/VelocityRadPerSec", "double");
  const battery = log.entry("/Battery", "double", JSON.stringify({ unit: "volts" }));
  const speeds = log.entry("/Drive/Speeds", "struct:ChassisSpeeds");
  const pose = log.entry("/Odometry/Robot", "struct:Pose2d");
  const plain = log.entry("/Shooter/Measured", "double");
  const state = log.entry("/State", "string");
  const errors = log.entry("/Alerts/errors", "string[]");
  const warnings = log.entry("/Alerts/warnings", "string[]");
  const msgs = log.entry("messages", "string");
  for (let i = 0; i <= 100; i++) {
    const t = us(i * 0.1);
    log.append(pos, t, encodeValue("double", 9 * i * 0.1)!);
    log.append(vel, t, encodeValue("double", 2)!);
    log.append(battery, t, encodeValue("double", 12)!);
    log.append(speeds, t, encodeValue("double[]", [1, 0, 0.5])!);
    log.append(pose, t, encodeValue("double[]", [1, 2, 0.5])!);
    log.append(plain, t, encodeValue("double", i % 10 < 5 ? 1 : 3)!);
    if (i % 10 === 0) {
      log.append(state, t, encodeValue("string", i < 50 ? "A" : "B")!);
      log.append(errors, t, encodeValue("string[]", i >= 20 && i < 60 ? ["Motor"] : [])!);
      log.append(warnings, t, encodeValue("string[]", i >= 30 ? ["Low", "Low"] : i >= 10 ? ["Low"] : [])!);
    }
  }
  log.append(msgs, us(1), encodeValue("string", "\u001b[1;31mERROR\u001b[0m stalled\nsecond line")!);
  log.append(msgs, us(2), encodeValue("string", "loop ok")!);
  return log.snapshot();
}

describe("units (AdvantageScope's rules)", () => {
  it("reads units from name suffixes, metadata and struct fields", () => {
    expect(unitForName("/Drive/VelocityRadPerSec")).toBe("radiansPerSecond");
    expect(unitForName("/Arm/PositionMeters")).toBe("meters");
    expect(unitForName("velocity_rad_per_sec")).toBe("radiansPerSecond");
    expect(unitForName("/Shooter/SpeedRPM")).toBe("rotationsPerMinute");
    expect(unitForName("/Battery/Volts")).toBeNull(); // a whole path segment is not a suffix
    expect(unitForName("/Motor/SupplyCurrentAmps")).toBe("amps");
    expect(unitForName("/Shooter/Measured")).toBeNull();
    expect(unitForMetadata('{"unit":"volts"}')).toBe("volts");
    expect(unitForMetadata('{"properties":{"units":"meters per second"}}')).toBe("metersPerSecond");
    const log = testLog();
    expect(signalUnit(log, "/Battery")).toBe("volts");
    expect(signalUnit(log, "/Drive/Speeds#omega")).toBe("radiansPerSecond");
    expect(signalUnit(log, "/Odometry/Robot#rotation/value")).toBe("radians");
    expect(signalUnit(log, "/Odometry/Robot#translation/x")).toBe("meters");
  });

  it("converts, derives units for derivatives and integrals, and labels them", () => {
    expect(convert(Math.PI, "radians", "degrees")).toBeCloseTo(180);
    expect(convert(100, "celsius", "fahrenheit")).toBeCloseTo(212);
    expect(affine("celsius", "kelvin")).toEqual({ scale: 1, offset: 273.15 });
    expect(filteredUnit("meters", "differentiate")).toBe("metersPerSecond");
    expect(filteredUnit("metersPerSecond", "differentiate")).toBe("metersPerSecondSquared");
    expect(filteredUnit("metersPerSecondSquared", "differentiate")).toBe("metersPerSecondCubed");
    expect(filteredUnit("metersPerSecond", "integrate")).toBe("meters");
    expect(filteredUnit("amps", "integrate")).toBe("ampsSeconds");
    expect(unitSymbol("degreesPerSecond")).toBe("°/s");
    expect(unitSymbol("voltsPerSecond")).toBe("V/s");
    expect(unitSymbol("ampsSeconds")).toBe("A·s");
    expect(unitSymbol("metersPerSecondCubed")).toBe("m/s³");
    expect(evalFactor("1.5*pi")).toBeCloseTo(1.5 * Math.PI);
    expect(evalFactor("60/(2*pi)")).toBeCloseTo(60 / (2 * Math.PI));
    expect(evalFactor("2^3-1")).toBe(7);
    expect(() => evalFactor("2*")).toThrow();
  });

  it("converts every field on an axis to one unit, or none when units disagree", () => {
    const log = testLog();
    const one = axisUnits(log, ["/Arm/PositionDegrees", "/Odometry/Robot#rotation/value"], {});
    expect(one).toEqual({ status: "auto", unit: "degrees", group: "angle" });
    const t = fieldTransform(log, "/Odometry/Robot#rotation/value", one, {});
    expect(t.scale).toBeCloseTo(180 / Math.PI);
    expect(axisUnits(log, ["/Arm/PositionDegrees"], { unit: "rotations" }).unit).toBe("rotations");
    expect(axisUnits(log, ["/Arm/PositionDegrees", "/Battery"], {}).status).toBe("inconsistent");
    // A manual conversion with a gear ratio.
    const manual = axisUnits(log, ["/Shooter/Measured"], { conversion: { group: "angularVelocity", from: "rotationsPerSecond", to: "rotationsPerMinute", factor: 0.5 } });
    const m = fieldTransform(log, "/Shooter/Measured", manual, { conversion: { group: "angularVelocity", from: "rotationsPerSecond", to: "rotationsPerMinute", factor: 0.5 } });
    expect(m.scale).toBeCloseTo(30);
    expect(m.unit).toBe("rotationsPerMinute");
    // A derivative's unit follows the axis unit.
    expect(fieldTransform(log, "/Arm/PositionDegrees", one, {}, "differentiate").unit).toBe("degreesPerSecond");
  });
});

describe("derivatives and integrals", () => {
  it("differentiates by finite differences and integrates by trapezoids", () => {
    const s = { t: Float64Array.from([0, 1, 2, 3]), v: Float64Array.from([0, 1, 4, 9]) };
    const d = differentiate(s);
    expect([...d.t]).toEqual([1, 2, 3]);
    expect([...d.v]).toEqual([2, 4, 5]);
    const i = integrate({ t: Float64Array.from([0, 1, 2]), v: Float64Array.from([2, 2, 4]) });
    expect([...i.v]).toEqual([0, 2, 5]);
    const log = testLog();
    const rate = fieldSeries(log, "/Arm/PositionDegrees", "differentiate")!;
    expect(rate.v[10]).toBeCloseTo(9);
    // Cached: the same series object every frame.
    expect(fieldSeries(log, "/Arm/PositionDegrees", "differentiate")).toBe(rate);
  });

  it("decimates into reusable buffers", () => {
    const log = testLog();
    const b = new Decimated().fill(log.numbers("/Arm/PositionDegrees")!, log.start + 2, log.start + 4, 5);
    expect(b.n).toBeGreaterThan(0);
    expect(b.before).toBeCloseTo(9 * 1.9);
    expect(b.min[0]).toBeCloseTo(18);
  });

  it("a NaN doesn't hide the other samples that share its pixel", () => {
    const s = { t: Float64Array.from([0, 0.1, 0.2, 1, 1.1, 2]), v: Float64Array.from([NaN, 5, 7, 3, NaN, NaN]) };
    const b = new Decimated().fill(s, 0, 3, 3);
    expect(b.n).toBe(3);
    expect([b.first[0], b.min[0], b.max[0], b.last[0]]).toEqual([5, 5, 7, 7]);
    expect([b.first[1], b.last[1]]).toEqual([3, 3]);
    // Only a pixel with nothing but NaN is a gap in the line.
    expect(b.first[2]).toBeNaN();
  });

  it("shows a time just under a minute as the next minute, not 60 seconds", () => {
    expect(formatTime(119.996)).toBe("2:00.00");
    expect(formatTime(59.999)).toBe("1:00.00");
    expect(formatTime(-59.999)).toBe("-1:00.00");
    expect(formatTime(59.99)).toBe("59.99s");
    expect(formatTime(61.5, 0)).toBe("1:02");
  });
});

describe("WPILib alerts", () => {
  it("finds when each alert was raised and cleared, counting duplicates", () => {
    const log = testLog();
    const spans = alertSpans(log, "/Alerts");
    const motor = spans.filter((a) => a.text === "Motor");
    expect(motor).toHaveLength(1);
    expect(motor[0].level).toBe("error");
    expect(motor[0].start - log.start).toBeCloseTo(2);
    expect(motor[0].end - log.start).toBeCloseTo(6);
    const low = spans.filter((a) => a.text === "Low");
    expect(low).toHaveLength(2);
    expect(low.every((a) => !Number.isFinite(a.end))).toBe(true);
    expect(alertRows(spans, log.end).length).toBe(3);
  });
});

describe("statistics (AdvantageScope's measures)", () => {
  it("matches simple-statistics", () => {
    const sorted = Float64Array.from([1, 2, 2, 3, 4, 7, 9]);
    const m = measures(sorted);
    expect(m.count).toBe(7);
    expect(m.mean).toBeCloseTo(4);
    expect(m.median).toBe(3);
    expect(m.mode).toBe(2);
    expect(m.quadraticMean).toBeCloseTo(Math.sqrt(164 / 7));
    expect(m.standardDeviation).toBeCloseTo(Math.sqrt(52 / 6));
    expect(m.harmonicMean).toBeCloseTo(7 / (1 + 0.5 + 0.5 + 1 / 3 + 0.25 + 1 / 7 + 1 / 9));
    expect(m.geometricMean).toBeCloseTo(Math.exp((Math.log(1) + 2 * Math.log(2) + Math.log(3) + Math.log(4) + Math.log(7) + Math.log(9)) / 7));
    expect(m.medianAbsoluteDeviation).toBe(1);
    expect(m.interquartileRange).toBe(quantileSorted(sorted, 0.75) - quantileSorted(sorted, 0.25));
    expect(m.skewness).toBeGreaterThan(0);
    expect(quantileSorted([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantileSorted([1, 2, 3, 4, 5], 0.1)).toBe(1);
  });

  it("samples per cycle in a range and measures error against a reference", () => {
    const log = testLog();
    const times = sampleTimes(log, "full", [log.start, log.end], null);
    expect(times.length).toBe(500);
    const measured = log.numbers("/Shooter/Measured")!;
    const reference = log.numbers("/Battery")!;
    const err = measures(sortedSamples(measured, times, reference, "relativeError"));
    expect(err.min).toBe(-11);
    expect(err.max).toBe(-9);
    const abs = measures(sortedSamples(measured, times, reference, "absoluteError"));
    expect(abs.min).toBe(9);
    const half = sampleTimes(log, "selection", [log.start, log.end], [log.start, log.start + 1]);
    expect(half.length).toBe(51);
    const counts = histogram(sortedSamples(measured, times), 0, 4, 1);
    expect([...counts]).toEqual([0, counts[1], 0, counts[3]]);
    expect(counts[1] + counts[3]).toBe(500);
    expect(autoBins(0, 10).step).toBe(0.25);
  });
});

describe("console", () => {
  it("renders ANSI styles and colors and filters with ! to exclude", () => {
    const { spans, end } = parseAnsi("\u001b[1;31mERROR\u001b[0m ok \u001b[38;5;196mred\u001b[38;2;1;2;3mrgb\u001b[22m");
    expect(spans[0]).toEqual({ text: "ERROR", style: { bold: true, fg: 1 } });
    expect(spans[1]).toEqual({ text: " ok ", style: {} });
    expect(spans[2].style.fg).toBe("rgb(255,0,0)");
    expect(spans[3].style.fg).toBe("rgb(1,2,3)");
    expect(end.fg).toBe("rgb(1,2,3)");
    expect(stripAnsi("\u001b[33mWarn\u001b[0m")).toBe("Warn");
    const log = testLog();
    const lines = consoleLines(log, ["messages", "/Alerts"]);
    expect(lines.map((l) => l.text)).toContain("ERROR stalled");
    expect(lines.find((l) => l.text === "ERROR stalled")!.level).toBe("error");
    expect(lines.some((l) => l.text === "Error: Motor")).toBe(true);
    expect(lines.some((l) => l.text === "Cleared: Motor")).toBe(true);
    expect(filterLines(lines, "!motor", false).some((l) => /motor/i.test(l.text))).toBe(false);
    expect(filterLines(lines, "motor", false).every((l) => /motor/i.test(l.text))).toBe(true);
  });
});

describe("table and layout helpers", () => {
  it("lists only changes, reorders signals, and keeps axis settings in options", () => {
    const log = testLog();
    expect(changeTimes(log, "/Shooter/Measured").length).toBe(21);
    expect(changeTimes(log, "/State").length).toBe(2);
    const sigs = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(moveSignal(sigs, 0, 2).map((s) => s.id)).toEqual(["b", "c", "a"]);
    expect(moveSignal(sigs, 2, 0).map((s) => s.id)).toEqual(["c", "a", "b"]);
    const pane: Pane = { id: "p", kind: "graph", signals: [], options: withAxis({}, "left", { locked: [0, 5], unit: "degrees", conversion: { group: null, factor: 2 } }) };
    expect(axisSettings(pane, "left")).toEqual({ locked: [0, 5], unit: "degrees", conversion: { group: null, factor: 2 } });
    expect(axisSettings({ ...pane, options: withAxis(pane.options, "left", { locked: null }) }, "left").locked).toBeNull();
  });
});
