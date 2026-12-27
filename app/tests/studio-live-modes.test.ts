// @vitest-environment node
import { describe, expect, it } from "vitest";
import { LiveLog, encodeValue, sameLiveEpoch } from "../src/studio/core/live.ts";
import { NT4Recorder } from "../src/studio/core/nt4.ts";
// @ts-expect-error: a plain .mjs test helper
import { startFakeNT4 } from "../../scripts/fake-nt4.mjs";

const until = async (test: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

const count = (log: LiveLog, name: RegExp) => {
  const e = log.snapshot(undefined, { keepEmpty: true }).entries.find((x) => name.test(x.name));
  return e ? e.count : 0;
};

describe("discarding old live data", () => {
  const filled = () => {
    const log = new LiveLog("Live");
    const speed = log.entry("/Speed", "double");
    const mode = log.entry("/Mode", "string");
    for (let i = 0; i <= 100; i++) log.append(speed, i * 1e6, encodeValue("double", i)!);
    log.append(mode, 10e6, encodeValue("string", "Auto")!);
    log.append(mode, 80e6, encodeValue("string", "Teleop")!);
    return { log, speed, mode };
  };

  it("keeps each signal's last value before the cutoff, moved to the cutoff, and everything after", () => {
    const { log } = filled();
    const before = log.snapshot();
    expect(log.discardBefore(50.5)).toBe(true);
    const after = log.snapshot();
    expect(after.start).toBe(50.5);
    const speed = after.numbers(after.entries.find((e) => e.name === "/Speed")!.key)!;
    expect(speed.t[0]).toBe(50.5);
    expect(speed.v[0]).toBe(50);
    expect(speed.t[1]).toBe(51);
    expect(speed.t.length).toBe(51);
    // The string signal had no change after the cutoff: its last value stands at the cutoff.
    const mode = after.entries.find((e) => e.name === "/Mode")!.key;
    expect(String(after.valueAt(mode, 60))).toBe("Auto");
    expect(String(after.valueAt(mode, 90))).toBe("Teleop");
    // Snapshots from before the discard can't lend their cached series to later ones.
    expect(sameLiveEpoch(before, after)).toBe(false);
    expect(sameLiveEpoch(after, log.snapshot())).toBe(true);
  });

  it("goes on recording into the same entries, and its byte stream only grows", () => {
    const { log, speed } = filled();
    const streamBefore = log.sizeBytes;
    const memoryBefore = log.memoryBytes;
    log.discardBefore(90);
    expect(log.memoryBytes).toBeLessThan(memoryBefore);
    expect(log.sizeBytes).toBe(streamBefore);
    log.append(speed, 101e6, encodeValue("double", 101)!);
    // Bytes from the stream offset before the discard are only what came after it: the new value's record.
    const tail = log.bytesFrom(streamBefore);
    expect(tail.length).toBe(17 + 8);
    expect(log.sizeBytes).toBe(streamBefore + 25);
    const s = log.snapshot();
    const series = s.numbers(s.entries.find((e) => e.name === "/Speed")!.key)!;
    expect(series.v[series.v.length - 1]).toBe(101);
  });

  it("does nothing when nothing would be freed", () => {
    const { log } = filled();
    expect(log.discardBefore(0)).toBe(false);
    expect(log.discardBefore(0.5)).toBe(false);
  });
});

describe("live modes and tuning", () => {
  it("low bandwidth lists every topic but receives values only for wanted ones", async () => {
    const robot = await startFakeNT4({ port: 0 });
    const log = new LiveLog("Live");
    const recorder = new NT4Recorder({ address: `127.0.0.1:${robot.port}`, log, onState: () => {}, mode: "lowBandwidth" });
    try {
      // Every topic is announced (so the sidebar lists it) with no values yet.
      await until(() => log.snapshot(undefined, { keepEmpty: true }).entries.some((e) => /Flywheel\/Velocity$/.test(e.name)));
      expect(log.snapshot().entries.some((e) => /Flywheel\/Velocity$/.test(e.name))).toBe(false);
      await until(() => count(log, /DriverStation\/Enabled$/) > 5);
      expect(count(log, /Flywheel\/Velocity$/)).toBe(0);
      expect(robot.receivers("/AdvantageKit/Flywheel/Velocity")).toBe(0);

      recorder.setWanted(["/AdvantageKit/Flywheel/Velocity"]);
      await until(() => count(log, /Flywheel\/Velocity$/) > 5);
      expect(count(log, /BatteryVoltage$/)).toBe(0);

      // Switching to logging mode receives everything.
      recorder.setMode("logging");
      await until(() => count(log, /BatteryVoltage$/) > 5);
    } finally {
      recorder.close();
      await robot.close();
    }
  }, 20000);

  it("publishes tuned values to the robot, records them, and stops on unpublish", async () => {
    const robot = await startFakeNT4({ port: 0, tunables: true });
    const log = new LiveLog("Live");
    const recorder = new NT4Recorder({ address: `127.0.0.1:${robot.port}`, log, onState: () => {} });
    try {
      await until(() => count(log, /\/Tuning\/Kp$/) > 0 && recorder.serverNow() !== null);
      expect(recorder.topicType("/Tuning/Kp")).toBe("double");
      recorder.publish("/Tuning/Kp", "double", 0.75);
      recorder.publish("/Tuning/Enabled", "boolean", false);
      recorder.publish("/Tuning/Mode", "string", "Manual control with a longer name than thirty-one bytes");
      await until(() => robot.value("/Tuning/Kp") === 0.75);
      await until(() => robot.value("/Tuning/Enabled") === false);
      await until(() => robot.value("/Tuning/Mode") === "Manual control with a longer name than thirty-one bytes");
      const s = log.snapshot();
      const kp = s.numbers(s.entries.find((e) => e.name === "/Tuning/Kp")!.key)!;
      expect(kp.v[kp.v.length - 1]).toBe(0.75);
      expect([...recorder.tuned().keys()].sort()).toEqual(["/Tuning/Enabled", "/Tuning/Kp", "/Tuning/Mode"]);
      recorder.unpublish("/Tuning/Kp");
      expect(recorder.tuned().has("/Tuning/Kp")).toBe(false);
    } finally {
      recorder.close();
      await robot.close();
    }
  }, 20000);

  it("sends tuned values again after a reconnect so the robot takes them over its own", async () => {
    let robot = await startFakeNT4({ port: 0, tunables: true });
    const port = robot.port;
    const log = new LiveLog("Live");
    const states: string[] = [];
    const recorder = new NT4Recorder({ address: `127.0.0.1:${port}`, log, onState: (s) => states.push(s) });
    try {
      await until(() => count(log, /\/Tuning\/Kp$/) > 0 && recorder.serverNow() !== null);
      recorder.publish("/Tuning/Kp", "double", 0.75);
      await until(() => robot.value("/Tuning/Kp") === 0.75);
      // The robot's program restarts with its own value again.
      await robot.close();
      await until(() => states.at(-1) === "disconnected");
      robot = await startFakeNT4({ port, tunables: true });
      expect(robot.value("/Tuning/Kp")).toBe(0.5);
      await until(() => robot.value("/Tuning/Kp") === 0.75, 10000);
    } finally {
      recorder.close();
      await robot.close();
    }
  }, 20000);

  it("notices a robot that went silent without closing the connection (power or Wi-Fi lost)", async () => {
    const robot = await startFakeNT4({ port: 0 });
    const log = new LiveLog("Live");
    const states: string[] = [];
    const recorder = new NT4Recorder({ address: `127.0.0.1:${robot.port}`, log, onState: (s) => states.push(s) });
    try {
      await until(() => recorder.serverNow() !== null);
      robot.silence(true);
      await until(() => states.includes("disconnected"), 8000);
      robot.silence(false);
      await until(() => states.at(-1) === "connected", 8000);
      const before = count(log, /BatteryVoltage$/);
      await until(() => count(log, /BatteryVoltage$/) > before + 5);
    } finally {
      recorder.close();
      await robot.close();
    }
  }, 30000);
});
