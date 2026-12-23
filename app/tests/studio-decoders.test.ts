// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { indexWPILog } from "../src/studio/core/wpilog.ts";
import { isExpandableType, LogData, structuredType, viewType } from "../src/studio/core/source.ts";
import { ProtoRegistry } from "../src/studio/core/protobuf.ts";
import { structCompiler } from "../src/studio/core/struct.ts";
import { decodeMsgpack } from "../src/studio/core/msgpack.ts";
import { expandEmbedded, hootChildNote } from "../src/studio/core/embedded.ts";
import { convertRoadRunner } from "../src/studio/core/roadrunner.ts";
import { detectFormat, toWPILog } from "../src/studio/core/convert.ts";
import { unpackLog } from "../src/studio/core/unpack.ts";
import { mergeLogs } from "../src/studio/core/mergeJob.ts";
import { poses2, poses3, yawOf } from "../src/studio/core/geometry.ts";
import { exportFields } from "../src/studio/core/export.ts";
import { WPILogWriter } from "../src/studio/core/logwriter.ts";
import { convertREVLOG } from "../src/studio/core/revlog.ts";
import { CONTROL_DATA, embeddingLog, GEOMETRY2D, innerLog, msgpack, PB, photonLog, pose2d, protobufLog, roadRunnerLog, SAMPLE, urclLog } from "./decoderFixtures.ts";
import { revlogV2 } from "./logFormatFixtures.ts";

const open = (buffer: ArrayBuffer, name = "test") => new LogData(name, buffer, indexWPILog(buffer));
const expanded = (buffer: ArrayBuffer) => {
  const r = expandEmbedded(buffer, indexWPILog(buffer));
  return { log: new LogData("test", r.buffer, r.index), ...r };
};
const childNames = (log: LogData, key: string) => log.children(key).map((c) => c.name);

describe("protobuf entries", () => {
  const log = open(protobufLog());

  it("decodes WPILib geometry from the log's descriptors into the struct shape", () => {
    expect(log.valueAt("/Robot/Pose", 1.5)).toEqual({ translation: { x: 1, y: 2 }, rotation: { value: 0.5 } });
    expect(childNames(log, "/Robot/Pose")).toEqual(["translation/x", "translation/y", "rotation/value"]);
    expect(Array.from(log.numbers("/Robot/Pose#translation/x")!.v)).toEqual([1, 3]);
    expect(log.valueAt("/Robot/Pose#rotation/value", 2)).toBe(-1);
    // Views see it as a Pose2d, so it goes on a field and draws as a robot.
    expect(log.signal("/Robot/Pose")?.type).toBe("struct:Pose2d");
    expect(poses2(log.valueAt("/Robot/Pose", 2))).toEqual([{ x: 3, y: 4, rot: -1 }]);
  });

  it("decodes a WPILib Trajectory and draws its states' poses", () => {
    const traj = log.valueAt("/Auto/Trajectory", 1) as { states: { time: number; velocity: number; acceleration: number; curvature: number; pose: unknown }[] };
    expect(traj.states).toHaveLength(3);
    expect(traj.states[1]).toEqual({ time: 1, velocity: 1.5, acceleration: 0, pose: { translation: { x: 1, y: 0.5 }, rotation: { value: 0.25 } }, curvature: 0 });
    expect(poses2(traj).map((p) => [p.x, p.y, p.rot])).toEqual([
      [0, 0, 0],
      [1, 0.5, 0.25],
      [2, 1, 0.5],
    ]);
    expect(poses3(traj)).toHaveLength(3);
    expect(log.signal("/Auto/Trajectory")?.type).toBe("struct:Trajectory");
    expect(childNames(log, "/Auto/Trajectory")).toContain("states/2/pose/translation/y");
    expect(childNames(log, "/Auto/Trajectory")).toContain("states/length");
    expect(log.valueAt("/Auto/Trajectory#states/length", 1)).toBe(3);
  });

  it("graphs a field under another name of its signal, as a dashboard made live asks for it", () => {
    const id = "NT:/Robot/Pose#translation/x";
    expect(log.signal(id)).toMatchObject({ id, name: "translation/x", kind: "number" });
    expect(Array.from(log.numbers(id)!.v)).toEqual([1, 3]);
    expect(log.signal("/Robot/Pose#translation/x")?.id).toBe("/Robot/Pose#translation/x");
  });

  it("fills defaults like protobufjs's toObject: scalars, empty repeats and maps, null messages, oneofs left out", () => {
    expect(log.valueAt("/Test/Sample", 1)).toEqual({
      id: -5,
      mode: 1,
      values: [1.5, 2.5],
      label: "hello",
      inner: null,
      tags: { a: 7 },
      blob: Uint8Array.of(1, 2, 3),
      ok: true,
      zig: -3,
      flags: [4, 9],
    });
    expect(log.valueAt("/Test/Sample", 2)).toEqual({ id: 0, mode: 0, values: [], label: "", inner: null, tags: {}, blob: new Uint8Array(0), choice: 42, ok: false, zig: 0, flags: [] });
    // Child fields cover every record: `choice` is only in the second.
    const kids = log.children("/Test/Sample");
    expect(kids.find((k) => k.name === "values")).toMatchObject({ kind: "numberArray", type: "double[]" });
    expect(kids.find((k) => k.name === "choice")).toMatchObject({ kind: "number" });
    expect(kids.find((k) => k.name === "tags/a")).toMatchObject({ kind: "number" });
    expect(kids.find((k) => k.name === "label")).toMatchObject({ kind: "string" });
    // `values` is empty in the second record: still one array field, no `values/length`.
    expect(kids.map((k) => k.name)).not.toContain("values/length");
    expect(Array.from(log.numbers("/Test/Sample#choice")!.v)).toEqual([NaN, 42]);
    expect(log.texts("/Test/Sample#label")!.v).toEqual(["hello", ""]);
  });

  it("expands mrc.proto.ProtobufControlData's control word as AdvantageScope does", () => {
    expect(log.valueAt("/DS/Control", 1)).toEqual({
      ControlWord: { enabled: true, robotMode: "Teleoperated", eStop: false, fmsConnected: false, dsConnected: true, allianceStation: "Blue 2", timedMatch: false },
    });
  });

  it("keeps a value raw and warns when its descriptor is missing", () => {
    expect(log.valueAt("/Missing/Thing", 1)).toEqual(Uint8Array.of(8, 1));
    expect(log.typeWarning("/Missing/Thing")).toMatch(/no protobuf descriptor/);
    expect(log.typeWarning("/Robot/Pose")).toBeNull();
  });

  it("reads descriptors registered in any order and nested types by relative name", () => {
    const reg = new ProtoRegistry();
    reg.addDescriptor(SAMPLE);
    reg.addDescriptor(CONTROL_DATA);
    reg.addDescriptor(GEOMETRY2D);
    reg.addDescriptor(GEOMETRY2D); // the same file twice is ignored
    expect(reg.decode("wpi.proto.ProtobufPose2d", pose2d(-1, 0, 3).done())).toEqual({ translation: { x: -1, y: 0 }, rotation: { value: 3 } });
    expect(reg.decode("mayhem.test.Sample", new PB().message(5, new PB().double(1, 9)).done()).inner).toEqual({ x: 9 });
    expect(() => reg.decode("nope.Nothing", new Uint8Array())).toThrow(/No protobuf descriptor/);
    expect(() => reg.decode("wpi.proto.ProtobufPose2d", Uint8Array.of(0x0a, 0x10, 1))).toThrow(RangeError);
  });

  it("names and exports protobuf entries like AdvantageScope", () => {
    expect(structuredType("proto:wpi.proto.ProtobufPose2d")).toBe("Pose2d");
    expect(viewType("proto:FileDescriptorProto")).toBe("proto:FileDescriptorProto");
    expect(isExpandableType("proto:wpi.proto.ProtobufPose2d")).toBe(true);
    expect(isExpandableType("proto:FileDescriptorProto")).toBe(false);
    const fields = exportFields(log, { prefixes: "/Robot", includeGenerated: true }).map((f) => f.name);
    expect(fields).toEqual(["/Robot/Pose", "/Robot/Pose/translation/x", "/Robot/Pose/translation/y", "/Robot/Pose/rotation/value"]);
  });
});

describe("struct schemas", () => {
  const read = (schema: string, bytes: number[]) => {
    const layout = structCompiler({ S: schema })("S");
    const b = Uint8Array.from(bytes);
    return layout && { size: layout.size, value: layout.read(new DataView(b.buffer), b, 0) };
  };

  it("reads an enum written without the optional enum keyword", () => {
    expect(read("{idle=0, run=1} int8 mode;uint8 n", [1, 7])).toEqual({ size: 2, value: { mode: "run", n: 7 } });
  });

  it("packs a bool bit-field into the unit before it, or a byte of its own when that is full", () => {
    // struct.adoc's examples, then a full int16 followed by a bool (WPILib starts a uint8 for it).
    expect(read("int16 a:4;uint16 b:5;bool c:1;int16 d:7", [0x53, 0x03, 0x05, 0])).toEqual({ size: 4, value: { a: 3, b: 21, c: true, d: 5 } });
    expect(read("uint16 a:16;bool b:1;uint8 c", [0x34, 0x12, 1, 9])).toEqual({ size: 4, value: { a: 0x1234, b: true, c: 9 } });
  });

  it("finds the schemas a WPILib DataLog captured from NetworkTables", () => {
    for (const prefix of ["NT:/.schema/", "/AdvantageKit/.schema/"]) {
      const w = new WPILogWriter("nt", 1 << 12);
      w.string(w.entry(`${prefix}struct:Shot`, "structschema"), 0, "double speed;int32 count", false);
      const payload = new Uint8Array(12);
      new DataView(payload.buffer).setFloat64(0, 12.5, true);
      new DataView(payload.buffer).setInt32(8, 3, true);
      w.bytes(w.entry("NT:/Shooter/Shot", "struct:Shot"), 1e6, payload, false);
      const log = open(w.finish());
      expect(log.valueAt("NT:/Shooter/Shot", 1)).toEqual({ speed: 12.5, count: 3 });
      expect(log.typeWarning("NT:/Shooter/Shot")).toBeNull();
    }
  });
});

describe("PhotonVision packed structs", () => {
  const log = open(photonLog());
  const key = "/photonvision/cam/rawBytes";

  it("decodes variable-length arrays, optionals and nested WPILib structs", () => {
    const result = log.valueAt(key, 1) as Record<string, unknown>;
    expect(result.metadata).toEqual({ sequenceID: 7, captureTimestampMicros: 1000, publishTimestampMicros: 1200, timeSinceLastPong: 5 });
    expect(result["targets/length"]).toBe(2);
    expect(result.targets).toEqual([
      { yaw: 10, pitch: -2, fiducialId: 4, minAreaRectCorners: [{ x: 0.5, y: 0.25 }], "minAreaRectCorners/length": 1 },
      { yaw: -3, pitch: 1, fiducialId: 8, minAreaRectCorners: [], "minAreaRectCorners/length": 0 },
    ]);
    expect(result.multitagResult).toEqual({
      estimatedPose: { translation: { x: 1, y: 2, z: 0 }, rotation: { q: { w: 1, x: 0, y: 0, z: 0 } } },
      fiducialIDsUsed: [4, 8],
      "fiducialIDsUsed/length": 2,
    });
    expect(log.valueAt(key, 2)).toMatchObject({ targets: [], "targets/length": 0, multitagResult: null });
  });

  it("lists every target field as a child and graphs them", () => {
    const names = childNames(log, key);
    expect(names).toEqual(expect.arrayContaining(["metadata/sequenceID", "targets/length", "targets/0/yaw", "targets/1/fiducialId", "targets/0/minAreaRectCorners/0/x", "multitagResult/fiducialIDsUsed", "multitagResult/estimatedPose/translation/x"]));
    expect(Array.from(log.numbers(`${key}#targets/length`)!.v)).toEqual([2, 0]);
    expect(Array.from(log.numbers(`${key}#targets/0/yaw`)!.v)).toEqual([10, NaN]);
    expect(log.signal(key)?.type).toBe("struct:PhotonPipelineResult:789");
    expect(log.typeWarning(key)).toBeNull();
  });
});

describe("MessagePack and JSON entries", () => {
  const w = new WPILogWriter("mp", 4096);
  const mp = w.entry("/AdvantageKit/Thing", "msgpack");
  w.bytes(mp, 1e6, Uint8Array.from(msgpack({ speed: 1.5, on: true, name: "x", list: [1, 2, 3], mixed: [1, "a"], nested: { deep: -4 } })), false);
  w.bytes(mp, 2e6, Uint8Array.from(msgpack({ speed: 2, extra: null })), false);
  const js = w.entry("/Config", "json");
  w.string(js, 1e6, JSON.stringify({ kP: 0.5, modes: ["a", "b"], gains: { kI: 0 } }), false);
  w.string(js, 2e6, "not json", false);
  const log = open(w.finish());

  it("decodes MessagePack into child fields the way putUnknownStruct does", () => {
    expect(log.valueAt("/AdvantageKit/Thing", 1)).toEqual({ speed: 1.5, on: true, name: "x", list: [1, 2, 3], mixed: [1, "a"], nested: { deep: -4 } });
    const kids = log.children("/AdvantageKit/Thing");
    expect(kids.map((k) => [k.name, k.kind])).toEqual([
      ["speed", "number"],
      ["on", "boolean"],
      ["name", "string"],
      ["list", "numberArray"],
      ["mixed/length", "number"],
      ["mixed/0", "number"],
      ["mixed/1", "string"],
      ["nested/deep", "number"],
    ]);
    expect(Array.from(log.numbers("/AdvantageKit/Thing#speed")!.v)).toEqual([1.5, 2]);
    expect(Array.from(log.numbers("/AdvantageKit/Thing#on")!.v)).toEqual([1, NaN]);
    expect(structuredType("msgpack")).toBe("MessagePack");
  });

  it("decodes every MessagePack form", () => {
    const b = (...x: number[]) => Uint8Array.from(x);
    expect(decodeMsgpack(b(0xcf, 0, 0, 0, 1, 0, 0, 0, 0))).toBe(2 ** 32);
    expect(decodeMsgpack(b(0xd3, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfe))).toBe(-2);
    expect(decodeMsgpack(b(0xca, 0x3f, 0xc0, 0, 0))).toBe(1.5);
    expect(decodeMsgpack(b(0xd6, 0xff, 0, 0, 0, 10))).toBe(10); // timestamp 32
    expect(decodeMsgpack(b(0xc4, 2, 9, 8))).toEqual(b(9, 8));
    expect(decodeMsgpack(b(0xdc, 0, 2, 0xc0, 0xe0))).toEqual([null, -32]);
    expect(decodeMsgpack(b(0x81, 0x01, 0xa1, 0x7a))).toEqual({ 1: "z" });
    expect(() => decodeMsgpack(b(0xdd, 0xff, 0xff, 0xff, 0xff))).toThrow(RangeError);
    expect(() => decodeMsgpack(b(0xc1))).toThrow(/unknown byte/);
  });

  it("keeps JSON as text and expands it into child fields", () => {
    expect(log.signal("/Config")?.kind).toBe("string");
    expect(log.valueAt("/Config", 1)).toBe('{"kP":0.5,"modes":["a","b"],"gains":{"kI":0}}');
    expect(childNames(log, "/Config")).toEqual(["kP", "modes", "gains/kI"]);
    expect(log.signal("/Config#modes")?.kind).toBe("stringArray");
    expect(log.valueAt("/Config#modes", 1)).toEqual(["a", "b"]);
    expect(Array.from(log.numbers("/Config#kP")!.v)).toEqual([0.5, NaN]);
    expect(isExpandableType("json")).toBe(true);
  });
});

describe("type warnings", () => {
  it("flags a name logged with two types, and structs with no schema", () => {
    const w = new WPILogWriter("conflict", 4096);
    w.double(w.entry("/Value", "double"), 1e6, 1, false);
    w.string(w.entry("/Value", "string"), 2e6, "x", false);
    w.bytes(w.entry("/Unknown", "struct:Gizmo"), 1e6, Uint8Array.of(1, 2), false);
    w.double(w.entry("/Fine", "double"), 1e6, 1, false);
    const log = open(w.finish());
    expect(log.typeWarning("/Value")).toMatch(/conflicting types.*Types: double, string/);
    expect(log.typeWarning("/Value\u0000string")).toMatch(/conflicting types/);
    expect(log.typeWarning("/Unknown")).toMatch(/no schema for Gizmo/);
    expect(log.typeWarning("/Fine")).toBeNull();
  });
});

describe("URCL in a WPILOG", () => {
  const { log } = expanded(urclLog());

  it("decodes SPARK frames into signals under URCL, by alias or Spark-<id>", () => {
    expect(log.entry("/URCL/Shooter/Firmware")?.type).toBe("string");
    expect(log.valueAt("/URCL/Shooter/Firmware", 2)).toBe("26");
    const applied = log.numbers("/URCL/Shooter/AppliedOutput")!;
    expect(Array.from(applied.t)).toEqual([1, 1.02]);
    expect(applied.v[0]).toBeCloseTo(0.5, 3);
    expect(applied.v[1]).toBeCloseTo(-0.25, 3);
    expect(log.valueAt("/URCL/Shooter/InputVoltage", 1) as number).toBeCloseTo(12, 2);
    expect(log.valueAt("/URCL/Shooter/CurrentOutput", 1) as number).toBeCloseTo(20, 1);
    expect(log.valueAt("/URCL/Shooter/Inverted", 1)).toBe(true);
    expect(log.entry("/URCL/Shooter/Fault/OtherFault")).toBeUndefined(); // no STATUS_1 frame was logged
    expect(log.valueAt("/URCL/Spark-4/PrimaryEncoderVelocity", 1.005)).toBe(100);
    expect(log.valueAt("/URCL/Spark-4/PrimaryEncoderPosition", 1.005)).toBe(2.5);
    expect(log.entry("/URCL/Spark-4/PrimaryEncoderVelocity")?.metadata).toMatch(/RPM/);
    // AdvantageScope's derived values, at the record's time.
    expect(log.valueAt("/URCL/Shooter/AppliedOutputVoltage", 1) as number).toBeCloseTo(6, 2);
    expect(log.valueAt("/URCL/Shooter/CurrentInput", 1) as number).toBeCloseTo(10, 1);
    expect(log.entry("/URCL/Shooter/PeriodicFrame/0")?.type).toBe("raw");
    // The raw entries stay.
    expect(log.entry("/URCL/Raw/Periodic")?.count).toBe(2);
  });

  it("leaves a log without URCL or embedded logs untouched", () => {
    const buffer = protobufLog();
    const index = indexWPILog(buffer);
    expect(expandEmbedded(buffer, index).buffer).toBe(buffer);
  });
});

describe("embedded vendor logs (log:<format>)", () => {
  it("opens an embedded WPILOG under its entry, lined up with the parent's enabled period", () => {
    const { log, notes } = expanded(embeddingLog(innerLog(), "wpilog", { parentEnable: 5 }));
    expect(notes).toEqual([]);
    expect(log.entry("/Vendor/Log")?.type).toBe("log:wpilog");
    // Enabled at 2 s in the child and 5 s in the parent: the child moves 3 s later.
    expect(Array.from(log.times("/Vendor/Log/Motor/Velocity"))).toEqual([5, 6]);
    expect(log.entry("/Vendor/Log/DS:enabled")?.type).toBe("boolean");
    expect(log.valueAt("/Parent/Value", 2)).toBe(1);
    expect(structuredType("log:WPILOG")).toBe(".wpilog");
  });

  it("joins the records back into the original file for Export original log", () => {
    const inner = innerLog();
    const { log } = expanded(embeddingLog(inner, "wpilog"));
    const file = log.childLogBytes("/Vendor/Log")!;
    expect(file.extension).toBe("wpilog");
    expect(file.bytes).toEqual(inner);
    expect(log.childLogBytes("/Parent/Value")).toBeNull();
  });

  it("converts other formats (REVLOG) the same way", () => {
    const { log, notes } = expanded(embeddingLog(revlogV2(), "revlog"));
    expect(notes).toEqual([]);
    const own = open(convertREVLOG(revlogV2()));
    const names = own.entries.map((e) => `/Vendor/Log/${e.name.replace(/^\//, "")}`);
    for (const n of names) expect(log.entry(n), n).toBeDefined();
  });

  it("lists Hoot logs for the host to convert, and attaches them once converted", () => {
    const parent = embeddingLog(Uint8Array.of(1, 2, 3, 4), "hoot");
    const first = expandEmbedded(parent, indexWPILog(parent));
    expect(first.hoot).toEqual(["/Vendor/Log"]);
    expect(first.buffer).toBe(parent);
    expect(hootChildNote(first.hoot)).toMatch(/Export original log/);
    const converted = innerLog();
    const second = expandEmbedded(parent, indexWPILog(parent), { converted: new Map([["/Vendor/Log", converted.buffer as ArrayBuffer]]), urcl: false });
    const log = new LogData("x", second.buffer, second.index);
    expect(Array.from(log.times("/Vendor/Log/Motor/Velocity"))).toEqual([5, 6]);
  });

  it("reports an embedded log it can't read and keeps the rest", () => {
    const { log, notes } = expanded(embeddingLog(Uint8Array.of(9, 9, 9), "wpilog"));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/\/Vendor\/Log holds a wpilog log Studio could not open/);
    expect(log.entry("/Parent/Value")).toBeDefined();
  });

  it("expands embedded logs in logs added with Add log", () => {
    const base = protobufLog();
    const r = mergeLogs({ base: { name: "a.wpilog", buffer: base, sources: [], shift: 0 }, logs: [[{ name: "b.wpilog", bytes: new Uint8Array(embeddingLog(innerLog(), "wpilog")) }]] });
    const log = new LogData("m", r.buffer, r.index);
    expect(log.entry("/Log1/Vendor/Log/Motor/Velocity")).toBeDefined();
  });
});

describe("xz-compressed WPILOG (.wpilogxz)", () => {
  const xz = new Uint8Array(readFileSync(new URL("./fixtures/xz/sample.wpilogxz", import.meta.url)));

  it("is recognised by its magic bytes and decompressed before reading", async () => {
    expect(detectFormat("match.wpilogxz", xz)).toBe("wpilogxz");
    const bytes = await unpackLog(xz);
    expect(detectFormat("match.wpilogxz", bytes)).toBe("wpilog");
    const log = open(toWPILog([{ name: "match.wpilogxz", bytes }]).buffer);
    expect(log.entry("/Drive/Speed")?.count).toBe(50);
    expect(log.valueAt("/Drive/Speed", 0.5)).toBeCloseTo(2.5, 6);
    expect(log.valueAt("/Status", 0)).toBe("compressed");
  });

  it("explains a damaged file", async () => {
    await expect(unpackLog(xz.slice(0, 60))).rejects.toThrow(/could not be decompressed/);
  });

  it("passes other files through and still unpacks gzip", async () => {
    const plain = Uint8Array.of(1, 2, 3);
    expect(await unpackLog(plain)).toBe(plain);
    const { gzipSync } = await import("node:zlib");
    expect(await unpackLog(new Uint8Array(gzipSync(Buffer.from([4, 5, 6]))))).toEqual(Uint8Array.of(4, 5, 6));
  });
});

describe("Road Runner logs", () => {
  it("converts numbers, poses (inches to meters), structs, enums and arrays as AdvantageScope does", () => {
    for (const revision of [0, 1]) {
      const bytes = roadRunnerLog(revision);
      expect(detectFormat("run.log", bytes)).toBe("roadrunner");
      expect(detectFormat("anything", bytes)).toBe("roadrunner");
      const log = open(toWPILog([{ name: "run.log", bytes }]).buffer);
      expect(log.entry("COUNT")?.type).toBe("double");
      expect(log.entry("RUNNING")?.type).toBe("boolean");
      expect(log.valueAt("RUNNING", 0.05)).toBe(true);
      const pose = log.valueAt("POSE", 0) as { translation: { x: number; y: number }; rotation: { value: number } };
      expect(log.entry("POSE")?.type).toBe("struct:Pose2d");
      expect(pose.translation.x).toBeCloseTo(0.254, 6);
      expect(pose.translation.y).toBeCloseTo(0.508, 6);
      expect(pose.rotation.value).toBeCloseTo(Math.PI / 2, 9);
      expect(log.valueAt("STATE/mode", 0.5)).toBe("DRIVE");
      expect(log.valueAt("STATE/items", 0.5)).toEqual([1.5, 2.5]);
      // A long inside a struct is skipped, as AdvantageScope does.
      expect(log.entry("STATE/timestamp")).toBeUndefined();
      // The struct's timestamp moved the clock to 0.5 s; the appended log's TIMESTAMP to 2 s.
      expect(Array.from(log.times("COUNT"))).toEqual([0, 0.5, 2]);
      expect(Array.from(log.numbers("COUNT")!.v)).toEqual([5, 6, 7]);
    }
  });

  it("keeps everything before a cut-off message and rejects other files", () => {
    const bytes = roadRunnerLog(1);
    const log = open(convertRoadRunner(bytes.slice(0, bytes.length - 3)));
    expect(log.entry("COUNT")).toBeDefined();
    expect(() => toWPILog([{ name: "notes.log", bytes: new TextEncoder().encode("hello") }])).toThrow(/not a Road Runner log/);
  });
});

describe("Choreo trajectory samples", () => {
  it("draws a SwerveSample's heading when it has no rotation", () => {
    const sample = { timestamp: 0, x: 1, y: 2, heading: Math.PI / 2, vx: 0, vy: 0, omega: 0 };
    expect(poses2([sample])[0]).toEqual({ x: 1, y: 2, rot: Math.PI / 2 });
    const [p] = poses3([sample]);
    expect(p.x).toBe(1);
    expect(yawOf(p.q)).toBeCloseTo(Math.PI / 2, 9);
  });
});
