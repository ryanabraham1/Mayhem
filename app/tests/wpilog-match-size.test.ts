// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseWPILog, DEFAULT_MAX_SAMPLES } from "../src/suite/core/wpilog.ts";
import { analyze, type Channel } from "../src/suite/core/analysis.ts";
import { matchLog } from "./matchLog.ts";

const channel = (channels: Channel[], name: string) => channels.find((c) => c.name === name)!;
const total = (channels: Channel[]) => channels.reduce((n, c) => n + c.samples.length, 0);

describe("full match logs", () => {
  it("analyzes a 152 s, 481-signal, 50 Hz match (about 3.9M samples) instead of refusing it", () => {
    const log = matchLog(152, 481);
    expect(log.signals).toBe(481);
    // This is what used to fail with "exceeds the current 2 million sample limit".
    expect(log.fullSamples).toBeGreaterThan(DEFAULT_MAX_SAMPLES);
    const recording = parseWPILog(log.buffer, "match.wpilog");
    expect(recording.duration).toBeCloseTo(151.98, 2);
    expect(total(recording.channels)).toBeLessThanOrEqual(DEFAULT_MAX_SAMPLES * 1.25);
    expect(recording.warnings.join(" ")).toMatch(/Large recording/);
    expect(recording.warnings.join(" ")).not.toMatch(/Partial analysis/);
    // Battery voltage and total current feed the power findings and stay whole.
    expect(channel(recording.channels, "/SystemStats/BatteryVoltage").samples).toHaveLength(7600);
    expect(channel(recording.channels, "/PowerDistribution/TotalCurrent").samples).toHaveLength(7600);
    // Thinned motor currents keep their peaks.
    const motor = channel(recording.channels, "/RealOutputs/Mech0/SupplyCurrentAmps");
    expect(motor.sourceSamples).toBe(7600);
    const end = recording.channels.map((c) => c.samples.at(-1)?.time ?? 0);
    expect(Math.max(...end)).toBeCloseTo(151.98, 2);

    const analysis = analyze(recording);
    expect(analysis.power.minVoltage).toBeCloseTo(6.8, 6);
    expect(analysis.power.peakCurrent).toBeCloseTo(180, 6);
    expect(analysis.findings.length).toBeGreaterThan(0);
  }, 60_000);

});
