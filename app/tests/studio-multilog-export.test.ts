import { describe, expect, it } from "vitest";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";
import { indexWPILog } from "../src/studio/core/wpilog.ts";
import { LogData } from "../src/studio/core/source.ts";
import { applyPrefix, groupLogFiles, mergeOffset, removeMergePrefix } from "../src/studio/core/merge.ts";
import { mergeLogs } from "../src/studio/core/mergeJob.ts";
import { exportLog, matchesPrefixes, DEFAULT_EXPORT } from "../src/studio/core/export.ts";
import { convertCSV } from "../src/studio/core/csvlog.ts";
import { matchPeriods } from "../src/studio/core/match.ts";
import { photonLog, protobufLog } from "./decoderFixtures.ts";

const us = (s: number) => Math.round(s * 1e6);

/** A match log whose clock starts at `clock` s: enabled (auto 15 s, then teleop) from `enableAt` s for 30 s. */
function matchLog(clock: number, enableAt: number, opts: { speedScale?: number; name?: string } = {}) {
  const log = new LiveLog(opts.name ?? "m.wpilog");
  const enabled = log.entry("DS:enabled", "boolean");
  const auto = log.entry("DS:autonomous", "boolean");
  const speed = log.entry("/Drive/Speed", "double");
  const pose = log.entry("/.schema/struct:Translation2d", "structschema");
  log.append(pose, us(clock), new TextEncoder().encode("double x;double y"));
  const at = log.entry("/Drive/Position", "struct:Translation2d");
  for (let i = 0; i <= 600; i++) {
    const s = i * 0.1;
    const t = us(clock + s);
    if (i % 5 === 0) {
      log.append(enabled, t, encodeValue("boolean", s >= enableAt && s < enableAt + 30)!);
      log.append(auto, t, encodeValue("boolean", s >= enableAt && s < enableAt + 15)!);
    }
    log.append(speed, t, encodeValue("double", s * (opts.speedScale ?? 1))!);
    log.append(at, t, encodeValue("double[]", [s, -s])!);
  }
  return log.bytes().buffer as ArrayBuffer;
}

const logOf = (buffer: ArrayBuffer) => new LogData("x", buffer, indexWPILog(buffer));

describe("adding logs (AdvantageScope's Add New Log)", () => {
  it("names merged fields as AdvantageScope does", () => {
    expect(applyPrefix("/Log1", "/Drive/Speed")).toBe("/Log1/Drive/Speed");
    expect(applyPrefix("/Log1", "DS:enabled")).toBe("/Log1/DS:enabled");
    expect(removeMergePrefix("/Log1/DS:enabled")).toBe("DS:enabled");
    expect(removeMergePrefix("/Log12/Drive/Speed")).toBe("/Drive/Speed");
    expect(removeMergePrefix("/Logger/x")).toBe("/Logger/x");
  });

  it("lines a second log up by its enabled periods", () => {
    // The robot log's clock starts at 100 s, enabled 12 s in; the DS log's clock starts at 0, enabled 7.5 s in.
    const robot = logOf(matchLog(100, 12));
    const ds = logOf(matchLog(0, 7.5));
    // The DS log's enable (7.5 s) must land on the robot's (112 s).
    expect(mergeOffset(robot, ds)).toBeCloseTo(112 - 7.5, 3);
  });

  it("falls back to the first timestamps when a log has no enabled data", () => {
    const robot = logOf(matchLog(100, 12));
    const plain = new LiveLog("p");
    const e = plain.entry("/X", "double");
    plain.append(e, us(3), encodeValue("double", 1)!);
    plain.append(e, us(4), encodeValue("double", 2)!);
    expect(mergeOffset(robot, logOf(plain.bytes().buffer as ArrayBuffer))).toBeCloseTo(100 - 3, 6);
  });

  it("merges into the open log under /Log1, keeps structs readable, and records the offsets", () => {
    const base = matchLog(100, 12, { name: "robot.wpilog" });
    const added = new Uint8Array(matchLog(0, 7.5, { speedScale: 2 }));
    const result = mergeLogs({ base: { name: "robot.wpilog", buffer: base, sources: [], shift: 0 }, logs: [[{ name: "ds.wpilog", bytes: added }]] });
    const log = new LogData("merged", result.buffer, result.index);
    expect(result.sources.map((s) => [s.name, s.prefix])).toEqual([
      ["robot.wpilog", ""],
      ["ds.wpilog", "/Log1"],
    ]);
    expect(result.sources[1].offset).toBeCloseTo(104.5, 3);
    expect(log.entry("/Drive/Speed")).toBeTruthy();
    expect(log.entry("/Log1/Drive/Speed")).toBeTruthy();
    expect(log.entry("/Log1/DS:enabled")).toBeTruthy();
    // At the robot's enable, the added log is also at its enable (7.5 s in, speed 2 × 7.5).
    expect(log.valueAt("/Log1/Drive/Speed", 112)).toBeCloseTo(15, 6);
    expect(log.valueAt("/Drive/Speed", 112)).toBeCloseTo(12, 6);
    expect(log.valueAt("/Log1/Drive/Position#x", 112)).toBeCloseTo(7.5, 6);
  });

  it("opens several logs together under /Log0, /Log1, and the first answers to its own names", () => {
    const result = mergeLogs({
      logs: [
        [{ name: "a.wpilog", bytes: new Uint8Array(matchLog(100, 12)) }],
        [{ name: "b.wpilog", bytes: new Uint8Array(matchLog(0, 7.5)) }],
      ],
    });
    const log = new LogData("m", result.buffer, result.index);
    expect(result.sources.map((s) => s.prefix)).toEqual(["/Log0", "/Log1"]);
    expect(log.entries.some((e) => e.name === "/Log0/Drive/Speed")).toBe(true);
    // A dashboard made for one log still finds its signals.
    expect(log.valueAt("/Drive/Speed", 112)).toBeCloseTo(12, 6);
    expect(log.entry("DS:enabled")?.key).toBe("/Log0/DS:enabled");
  });

  it("still knows when the robot was enabled once logs are under /Log0, /Log1, and lines a third log up by it", () => {
    const two = mergeLogs({
      logs: [
        [{ name: "a.wpilog", bytes: new Uint8Array(matchLog(100, 12)) }],
        [{ name: "b.wpilog", bytes: new Uint8Array(matchLog(0, 7.5)) }],
      ],
    });
    const log = new LogData("m", two.buffer, two.index);
    expect(matchPeriods(log).map((p) => [p.mode, p.start, p.end])).toEqual([
      ["auto", 112, 127],
      ["teleop", 127, 142],
    ]);
    expect(mergeOffset(log, logOf(matchLog(0, 20)))).toBeCloseTo(92, 3);
  });

  it("moves every log later rather than writing negative timestamps", () => {
    // The added log's enable is later in its own clock than the base's: it would start before zero.
    const result = mergeLogs({
      base: { name: "a", buffer: matchLog(0, 2), sources: [], shift: 0 },
      logs: [[{ name: "b", bytes: new Uint8Array(matchLog(0, 20)) }]],
    });
    expect(result.shift).toBeCloseTo(18, 3);
    const log = new LogData("m", result.buffer, result.index);
    expect(log.valueAt("/Drive/Speed", 2 + 18)).toBeCloseTo(2, 6);
    expect(log.valueAt("/Log1/Drive/Speed", 2 + 18)).toBeCloseTo(20, 6);
  });

  it("groups a Driver Station pair as one log and other files as their own", () => {
    expect(groupLogFiles(["a.wpilog", "x.dslog", "b.wpilog", "x.dsevents"])).toEqual([[0], [1, 3], [2]]);
  });
});

describe("export (AdvantageScope's Export Data)", () => {
  const log = () => logOf(matchLog(100, 12));

  it("filters by prefix part by part, as AdvantageScope does", () => {
    expect(matchesPrefixes("/Drive/Speed", "Drive")).toBe(true);
    expect(matchesPrefixes("/Drive/Speed", "/drive/speed")).toBe(true);
    expect(matchesPrefixes("/Drive/SpeedX", "Drive/Speed")).toBe(false);
    expect(matchesPrefixes("DS:enabled", "Flywheels,DS:enabled")).toBe(true);
    expect(matchesPrefixes("/Anything", "")).toBe(true);
  });

  it("writes a CSV table AdvantageScope's format (and Studio) reads back", () => {
    const text = exportLog(log(), { ...DEFAULT_EXPORT, prefixes: "Drive,DS:enabled" }) as string;
    const lines = text.split("\n");
    expect(lines[0]).toBe("Timestamp,/Drive/Position,/Drive/Position/x,/Drive/Position/y,/Drive/Speed,DS:enabled");
    expect(lines[1]).toMatch(/^100,(00-){15}(00|80),0,0,0,false$/);
    const back = logOf(convertCSV(new TextEncoder().encode(text)));
    expect(back.valueAt("/Drive/Speed", 105)).toBeCloseTo(5, 6);
    expect(back.valueAt("DS:enabled", 113)).toBe(true);
  });

  it("writes a CSV list, original fields only, sampled at a fixed period within a range", () => {
    const text = exportLog(log(), { ...DEFAULT_EXPORT, format: "csv-list", includeGenerated: false, prefixes: "Drive/Speed", sampling: "fixed", periodMs: 1000, range: [110, 113] }) as string;
    expect(text.split("\n")).toEqual(["Timestamp,Key,Value", "110,/Drive/Speed,10", "111,/Drive/Speed,11", "112,/Drive/Speed,12", "113,/Drive/Speed,13"]);
  });

  it("writes a WPILOG with the schemas its structs need, starting the range with the value then in effect", () => {
    const bytes = exportLog(log(), { ...DEFAULT_EXPORT, format: "wpilog", includeGenerated: false, prefixes: "Drive/Position", range: [110.05, 111] }) as Uint8Array;
    const back = logOf(bytes.slice().buffer as ArrayBuffer);
    expect(back.entries.map((e) => e.name)).toEqual(["/Drive/Position"]);
    expect(back.start).toBeCloseTo(110.05, 6);
    expect(back.valueAt("/Drive/Position#x", 110.05)).toBeCloseTo(10, 6);
    expect(back.valueAt("/Drive/Position#y", 111)).toBeCloseTo(-11, 6);
    expect(JSON.parse(back.entry("/Drive/Position")!.metadata).exporter).toBe("Mayhem Studio");
  });

  it("writes a WPILOG whose protobuf and PhotonVision values can still be read", () => {
    const wpilog = { ...DEFAULT_EXPORT, format: "wpilog", includeGenerated: false } as const;
    const proto = logOf((exportLog(logOf(protobufLog()), { ...wpilog, prefixes: "Robot/Pose" }) as Uint8Array).slice().buffer as ArrayBuffer);
    expect(proto.entries.map((e) => e.name)).toEqual(["/Robot/Pose"]);
    expect(proto.valueAt("/Robot/Pose", 2)).toEqual({ translation: { x: 3, y: 4 }, rotation: { value: -1 } });
    const photon = logOf((exportLog(logOf(photonLog()), { ...wpilog, prefixes: "photonvision" }) as Uint8Array).slice().buffer as ArrayBuffer);
    expect(photon.typeWarning("/photonvision/cam/rawBytes")).toBeNull();
    expect(photon.valueAt("/photonvision/cam/rawBytes", 1)).toEqual(logOf(photonLog()).valueAt("/photonvision/cam/rawBytes", 1));
  });

  it("writes an MCAP file with JSON channels in time order", () => {
    const bytes = exportLog(log(), { ...DEFAULT_EXPORT, format: "mcap", prefixes: "Drive/Speed,DS:enabled", range: [100, 101] }) as Uint8Array;
    const magic = [0x89, 0x4d, 0x43, 0x41, 0x50, 0x30, 0x0d, 0x0a];
    expect([...bytes.subarray(0, 8)]).toEqual(magic);
    expect([...bytes.subarray(bytes.length - 8)]).toEqual(magic);
    // Walk the records: opcode, u64 length.
    const v = new DataView(bytes.buffer, bytes.byteOffset);
    const ops: number[] = [];
    const times: bigint[] = [];
    const topics: string[] = [];
    for (let p = 8; p < bytes.length - 8; ) {
      const op = bytes[p];
      const len = Number(v.getBigUint64(p + 1, true));
      ops.push(op);
      if (op === 0x05) times.push(v.getBigUint64(p + 9 + 6, true));
      if (op === 0x04) {
        const n = v.getUint32(p + 9 + 4, true);
        topics.push(new TextDecoder().decode(bytes.subarray(p + 9 + 8, p + 9 + 8 + n)));
      }
      p += 9 + len;
    }
    expect(ops[0]).toBe(0x01);
    expect(ops.slice(-2)).toEqual([0x0f, 0x02]);
    expect(topics).toEqual(["/Drive/Speed", "DS:enabled"]);
    expect(times.length).toBe(11 + 3);
    expect(times.every((t, i) => i === 0 || t >= times[i - 1])).toBe(true);
  });

  it("exports AdvantageKit cycles, and says why when a log has none", () => {
    const ak = new LiveLog("ak");
    const ts = ak.entry("/Timestamp", "int64");
    const x = ak.entry("/X", "double");
    for (let i = 0; i < 5; i++) {
      ak.append(ts, us(i * 0.02), encodeValue("int64", i * 20000)!);
      if (i % 2 === 0) ak.append(x, us(i * 0.02), encodeValue("double", i)!);
    }
    const text = exportLog(logOf(ak.bytes().buffer as ArrayBuffer), { ...DEFAULT_EXPORT, prefixes: "X", sampling: "akit" }) as string;
    expect(text.split("\n")).toEqual(["Timestamp,/X", "0,0", "0.02,0", "0.04,2", "0.06,2", "0.08,4"]);
    expect(() => exportLog(log(), { ...DEFAULT_EXPORT, sampling: "akit" })).toThrow(/AdvantageKit/);
  });
});
