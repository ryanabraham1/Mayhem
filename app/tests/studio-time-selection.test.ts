import { describe, expect, it } from "vitest";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";
import { cycleTimes, renderTime, selectedTime, snapToEdges, stepCycle, viewTime } from "../src/studio/timeSelection.ts";

const us = (s: number) => Math.round(s * 1e6);
const state = (o: Partial<Parameters<typeof renderTime>[0]> = {}) => ({ time: 5, idle: false, hover: null, playing: false, live: null, ...o });

describe("AdvantageScope's time model", () => {
  it("previews the hovered time unless playing or following live", () => {
    expect(renderTime(state())).toBe(5);
    expect(renderTime(state({ hover: 7 }))).toBe(7);
    expect(renderTime(state({ hover: 7, playing: true }))).toBe(5);
    expect(renderTime(state({ hover: 7, live: { following: true } }))).toBe(5);
    expect(renderTime(state({ hover: 7, live: { following: false } }))).toBe(7);
  });

  it("deselected: no selected time, views follow the pointer and otherwise hold the last time", () => {
    expect(selectedTime(state({ idle: true }))).toBeNull();
    expect(renderTime(state({ idle: true }))).toBeNull();
    expect(renderTime(state({ idle: true, hover: 2 }))).toBe(2);
    expect(viewTime(state({ idle: true }))).toBe(5);
    // Playing always has a time.
    expect(selectedTime(state({ idle: true, playing: true }))).toBe(5);
  });

  it("steps by AdvantageKit cycle, else 20 ms", () => {
    const log = new LiveLog("cycles");
    const ts = log.entry("/Timestamp", "int64");
    const v = log.entry("/RealOutputs/V", "double");
    log.append(v, 0, encodeValue("double", 0)!);
    for (const s of [1, 1.13, 1.5]) log.append(ts, us(s), encodeValue("int64", us(s))!);
    const data = log.snapshot();
    expect(Array.from(cycleTimes(data)!)).toEqual([1, 1.13, 1.5]);
    expect(stepCycle(data, 0, true)).toBe(1);
    expect(stepCycle(data, 1, true)).toBe(1.13);
    expect(stepCycle(data, 1.2, true)).toBe(1.5);
    expect(stepCycle(data, 1.5, true)).toBe(1.5);
    expect(stepCycle(data, 1.5, false)).toBe(1.13);
    expect(stepCycle(data, 1, false)).toBe(1);

    const plain = new LiveLog("plain");
    plain.append(plain.entry("/V", "double"), 0, encodeValue("double", 0)!);
    expect(cycleTimes(plain.snapshot())).toBeNull();
    expect(stepCycle(plain.snapshot(), 1, true)).toBeCloseTo(1.02);
    expect(stepCycle(plain.snapshot(), 1, false)).toBeCloseTo(0.98);
  });

  it("snaps to a match-period edge within 5 px", () => {
    // 0.1 s per pixel: 18.3 is 3 px from 18, 18.6 is 6 px away.
    expect(snapToEdges(18.3, [3, 18, 21], 0.1)).toBe(18);
    expect(snapToEdges(18.6, [3, 18, 21], 0.1)).toBe(18.6);
    expect(snapToEdges(20.8, [3, 18, 21], 0.1)).toBe(21);
  });
});
