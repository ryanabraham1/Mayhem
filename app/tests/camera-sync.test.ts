import { describe, expect, it } from "vitest";
import { WPILogWriter } from "../src/studio/core/logwriter.ts";
import { indexWPILog } from "../src/studio/core/wpilog.ts";
import { mergeLogs } from "../src/studio/core/mergeJob.ts";
import { LogData } from "../src/studio/core/source.ts";
import type { CameraFile, CameraRecording } from "../src/studio/video/cameraHost.ts";
import { epochMs, frameIndexOffset, logClock, pairCameras, robotClockOffset } from "../src/studio/video/cameraSync.ts";

const s = (seconds: number) => seconds * 1e6;
const int64 = (n: number) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, BigInt(n), true);
  return b;
};
/** 2026-12-03 14:00:00 UTC, when the robot clock read 0 in these logs. */
const WALL0 = Date.UTC(2026, 11, 3, 14, 0, 0);

/** A robot log from robot time `from` to `to` s, with the robot's system time (unless `wall` is null) and, if
 * given, what Orion published about its recording. */
function robotLog(from: number, to: number, opts: { wall?: number | null; files?: [number, string][]; frames?: [number, number][] } = {}) {
  const w = new WPILogWriter("camera sync test", 1 << 16);
  const volts = w.entry("/Robot/BatteryVoltage", "double");
  for (let t = from; t <= to; t += 1) w.double(volts, s(t), 12 - t * 1e-4, false);
  const wall = opts.wall === undefined ? WALL0 : opts.wall;
  if (wall !== null) {
    const clock = w.entry("systemTime", "int64");
    for (let t = from; t <= to; t += 5) w.bytes(clock, s(t), int64((wall + t * 1000) * 1000), false);
  }
  if (opts.files) {
    const file = w.entry("NT:/orion/front/recording/file", "string");
    for (const [t, name] of opts.files) w.string(file, s(t), name, false);
  }
  if (opts.frames) {
    const index = w.entry("NT:/orion/front/recording/frame_index", "int64");
    for (const [t, n] of opts.frames) w.bytes(index, s(t), int64(n), false);
  }
  const buf = w.finish();
  return new LogData("robot.wpilog", buf, indexWPILog(buf));
}

const file = (camera: string, videoStartS: number | null): CameraFile => ({
  camera,
  video: `20261203-140130_${camera}.mkv`,
  mp4: `20261203-140130_${camera}.mp4`,
  index: `20261203-140130_${camera}.frames.csv`,
  frames: 3000,
  width: 1600,
  height: 1200,
  videoStartServerUs: videoStartS === null ? null : videoStartS * 1e6,
});
const recording = (files: CameraFile[], opts: Partial<CameraRecording> = {}): CameraRecording => ({
  id: "20261203-140130",
  label: "",
  match: "2026casj_qm42",
  startedAt: new Date(WALL0 + 90_000).toISOString(),
  durationS: 150,
  sizeBytes: 1e8,
  timeSynced: true,
  files,
  host: "orion.local",
  downloadedAt: 0,
  ...opts,
});

describe("Orion cameras with robot logs", () => {
  it("pairs a recording made while the log was written and places it by the robot clock", () => {
    const log = robotLog(60, 300);
    const rec = recording([file("front", 90), file("back", 90.02)]);
    const pairs = pairCameras(logClock(log), [rec]);
    expect(pairs.map((p) => p.file.camera)).toEqual(["back", "front"]);
    expect(pairs[1].overlap).toBeCloseTo(150, 6);
    // Studio's offset is the video time at the log's first timestamp: the video starts 30 s into the log.
    expect(robotClockOffset(logClock(log), rec.files[0])).toBeCloseTo(-30, 9);
    expect(robotClockOffset(logClock(log), rec.files[1])).toBeCloseTo(-30.02, 9);
  });

  it("leaves out recordings from another time the robot clock read the same (a roboRIO reboot)", () => {
    const log = robotLog(60, 300);
    const otherDay = recording([file("front", 90)], { startedAt: new Date(WALL0 + 86_400_000).toISOString() });
    expect(pairCameras(logClock(log), [otherDay])).toEqual([]);
    // Without a wall clock on either side, the robot clock is all there is.
    expect(pairCameras(logClock(robotLog(60, 300, { wall: null })), [otherDay])).toHaveLength(1);
    expect(pairCameras(logClock(log), [recording([file("front", 400)])])).toEqual([]);
  });

  it("places a camera at the same moment once another log is added and times move to make room for it", () => {
    const enabledFrom = (from: number, to: number, enable: number, orion?: string) => {
      const w = new WPILogWriter("merge test", 1 << 16);
      const enabled = w.entry("DS:enabled", "boolean");
      for (let t = from; t <= to; t += 1) w.bytes(enabled, s(t), new Uint8Array([t >= enable && t < enable + 30 ? 1 : 0]), false);
      if (orion) w.string(w.entry("NT:/orion/front/recording/file", "string"), s(from), orion, false);
      return w.finish();
    };
    const front = file("front", 90);
    const video = (log: LogData, t: number) => t - log.start + robotClockOffset(logClock(log), front)!;
    const merged = (base: ArrayBuffer, added: ArrayBuffer) => {
      const r = mergeLogs({ base: { name: "a", buffer: base.slice(0), sources: [], shift: 0 }, logs: [[{ name: "b.wpilog", bytes: new Uint8Array(added) }]] });
      const log = new LogData("both", r.buffer, r.index);
      log.merge = { sources: r.sources, shift: r.shift };
      return log;
    };
    // The robot was enabled at 100 s of its clock, 10 s into the video; the other log had been running for 150 s.
    const robot = enabledFrom(60, 300, 100, front.video);
    const other = enabledFrom(0, 300, 150);
    const enable = (log: LogData, key: string) => {
      const e = log.numbers(key)!;
      return e.t[e.v.indexOf(1)];
    };
    const onto = merged(robot, other);
    expect(onto.merge!.shift).toBeCloseTo(50, 6);
    expect(video(onto, enable(onto, "DS:enabled"))).toBeCloseTo(10, 6);
    expect(pairCameras(logClock(onto), [recording([front])])[0].overlap).toBeCloseTo(150, 6);
    // And the other way around: the robot log added to the other one.
    const under = merged(other, robot);
    expect(video(under, enable(under, "/Log1/DS:enabled"))).toBeCloseTo(10, 6);
  });

  it("pairs a recording the log names, and places an unsynced one by the frame indices the log captured", () => {
    const front = file("front", null);
    const log = robotLog(10, 120, {
      files: [
        [10, "20261203-133000_front.mkv"],
        [20, front.video],
        [100, ""],
      ],
      // Frames of the earlier recording, then ours: frame n was captured at 21 + n·0.02 s of robot time.
      frames: [
        [15, 400],
        ...Array.from({ length: 50 }, (_, n) => [21 + n * 0.02, n] as [number, number]),
      ],
    });
    const clock = logClock(log);
    expect(clock.files.map((f) => f.file)).toEqual(["20261203-133000_front.mkv", front.video, ""]);
    const pairs = pairCameras(clock, [recording([front], { startedAt: null })]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].named).toBe(true);
    expect(robotClockOffset(clock, front)).toBeNull();
    // The recording's own frame times: 20 ms apart from video time 0.
    const frameTimes = Array.from({ length: 500 }, (_, n) => n * 20_000);
    // Video time 0 was robot time 21 s, 11 s after the log's first timestamp.
    expect(frameIndexOffset(clock, front, frameTimes)).toBeCloseTo(-11, 6);
    expect(frameIndexOffset(clock, file("back", null), frameTimes)).toBeNull();
  });

  it("skips cameras Orion hasn't converted to MP4", () => {
    const log = robotLog(60, 300);
    const unconverted = { ...file("front", 90), mp4: null };
    expect(pairCameras(logClock(log), [recording([unconverted])])).toEqual([]);
  });

  it("reads logged clocks in seconds, milliseconds or microseconds", () => {
    expect(epochMs(WALL0 / 1000)).toBe(WALL0);
    expect(epochMs(WALL0)).toBe(WALL0);
    expect(epochMs(WALL0 * 1000)).toBe(WALL0);
    expect(epochMs(0)).toBeNull();
    expect(epochMs(12.5)).toBeNull();
  });
});
