/** Small logs for the decoder tests (studio-decoders.test.ts), built in code from each format's specification:
 * protobuf descriptors and values, PhotonVision packed structs, MessagePack, JSON, URCL frames, embedded
 * vendor logs and Road Runner logs. */
import { WPILogWriter } from "../src/studio/core/logwriter.ts";
import { writeMerged } from "../src/studio/core/merge.ts";
import { indexWPILog } from "../src/studio/core/wpilog.ts";

const ENCODER = new TextEncoder();

/** Protobuf wire format, field by field. */
export class PB {
  private parts: number[] = [];
  private varint(n: bigint) {
    let v = BigInt.asUintN(64, n);
    do {
      let b = Number(v & BigInt(0x7f));
      v >>= BigInt(7);
      if (v) b |= 0x80;
      this.parts.push(b);
    } while (v);
    return this;
  }
  private tag(field: number, wire: number) {
    return this.varint(BigInt((field << 3) | wire));
  }
  int(field: number, n: number | bigint) {
    return this.tag(field, 0).varint(BigInt(n));
  }
  sint(field: number, n: number) {
    return this.tag(field, 0).varint(BigInt((n << 1) ^ (n >> 31)) & BigInt(0xffffffff));
  }
  bool(field: number, b: boolean) {
    return this.int(field, b ? 1 : 0);
  }
  double(field: number, x: number) {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setFloat64(0, x, true);
    this.tag(field, 1).parts.push(...b);
    return this;
  }
  bytes(field: number, b: Uint8Array) {
    this.tag(field, 2).varint(BigInt(b.length)).parts.push(...b);
    return this;
  }
  string(field: number, s: string) {
    return this.bytes(field, ENCODER.encode(s));
  }
  message(field: number, m: PB) {
    return this.bytes(field, m.done());
  }
  packedDoubles(field: number, xs: number[]) {
    const b = new Uint8Array(xs.length * 8);
    xs.forEach((x, i) => new DataView(b.buffer).setFloat64(i * 8, x, true));
    return this.bytes(field, b);
  }
  done() {
    return Uint8Array.from(this.parts);
  }
}

// FieldDescriptorProto types and labels.
export const DOUBLE = 1,
  INT64 = 3,
  INT32 = 5,
  BOOL = 8,
  STRING = 9,
  MESSAGE = 11,
  BYTES = 12,
  UINT32 = 13,
  ENUM = 14,
  SINT32 = 17;
export const OPTIONAL = 1,
  REPEATED = 3;

export const field = (name: string, number: number, type: number, label = OPTIONAL, typeName = "", oneof?: number) => {
  const f = new PB().string(1, name).int(3, number).int(4, label).int(5, type);
  if (typeName) f.string(6, typeName);
  if (oneof !== undefined) f.int(9, oneof);
  return f;
};
export const message = (name: string, fields: PB[], extra: (m: PB) => void = () => {}) => {
  const m = new PB().string(1, name);
  for (const f of fields) m.message(2, f);
  extra(m);
  return m;
};
export const file = (name: string, pkg: string, messages: PB[], enums: PB[] = []) => {
  const f = new PB().string(1, name).string(2, pkg);
  for (const m of messages) f.message(4, m);
  for (const e of enums) f.message(5, e);
  return f.string(12, "proto3").done();
};

/** WPILib's geometry2d.proto and trajectory.proto, as far as the tests use them. */
export const GEOMETRY2D = file("geometry2d.proto", "wpi.proto", [
  message("ProtobufTranslation2d", [field("x", 1, DOUBLE), field("y", 2, DOUBLE)]),
  message("ProtobufRotation2d", [field("value", 1, DOUBLE)]),
  message("ProtobufPose2d", [field("translation", 1, MESSAGE, OPTIONAL, ".wpi.proto.ProtobufTranslation2d"), field("rotation", 2, MESSAGE, OPTIONAL, ".wpi.proto.ProtobufRotation2d")]),
]);
export const TRAJECTORY = file("trajectory.proto", "wpi.proto", [
  message("ProtobufTrajectoryState", [field("time", 1, DOUBLE), field("velocity", 2, DOUBLE), field("acceleration", 3, DOUBLE), field("pose", 4, MESSAGE, OPTIONAL, ".wpi.proto.ProtobufPose2d"), field("curvature", 5, DOUBLE)]),
  message("ProtobufTrajectory", [field("states", 2, MESSAGE, REPEATED, ".wpi.proto.ProtobufTrajectoryState")]),
]);
/** A message with most protobuf features: enum, int64, packed and unpacked repeats, a map, a oneof, bytes, sint32. */
export const SAMPLE = file(
  "sample.proto",
  "mayhem.test",
  [
    message(
      "Sample",
      [
        field("id", 1, INT64),
        field("mode", 2, ENUM, OPTIONAL, ".mayhem.test.Mode"),
        field("values", 3, DOUBLE, REPEATED),
        field("label", 4, STRING),
        field("inner", 5, MESSAGE, OPTIONAL, ".mayhem.test.Sample.Inner"),
        field("tags", 6, MESSAGE, REPEATED, ".mayhem.test.Sample.TagsEntry"),
        field("blob", 7, BYTES),
        field("choice", 8, INT32, OPTIONAL, "", 0),
        field("ok", 9, BOOL),
        field("zig", 10, SINT32),
        field("flags", 11, UINT32, REPEATED),
      ],
      (m) => {
        m.message(3, message("Inner", [field("x", 1, DOUBLE)]));
        m.message(3, message("TagsEntry", [field("key", 1, STRING), field("value", 2, INT32)], (e) => e.message(7, new PB().bool(7, true))));
        m.message(8, new PB().string(1, "choice"));
      },
    ),
  ],
  [new PB().string(1, "Mode").message(2, new PB().string(1, "IDLE").int(2, 0)).message(2, new PB().string(1, "RUN").int(2, 1))],
);
export const CONTROL_DATA = file("controldata.proto", "mrc.proto", [message("ProtobufControlData", [field("ControlWord", 1, UINT32)])]);

export const pose2d = (x: number, y: number, rot: number) => new PB().message(1, new PB().double(1, x).double(2, y)).message(2, new PB().double(1, rot));

const us = (seconds: number) => seconds * 1e6;

/** A WPILOG with protobuf entries (WPILib Pose2d and Trajectory, a feature-rich message, control data). */
export function protobufLog() {
  const w = new WPILogWriter("protobuf test", 1 << 16);
  for (const [name, bytes] of [
    ["geometry2d.proto", GEOMETRY2D],
    ["trajectory.proto", TRAJECTORY],
    ["sample.proto", SAMPLE],
    ["controldata.proto", CONTROL_DATA],
  ] as const)
    w.bytes(w.entry(`/.schema/proto:${name}`, "proto:FileDescriptorProto"), 0, bytes, false);
  const pose = w.entry("/Robot/Pose", "proto:wpi.proto.ProtobufPose2d");
  w.bytes(pose, us(1), pose2d(1, 2, 0.5).done(), false);
  w.bytes(pose, us(2), pose2d(3, 4, -1).done(), false);
  const state = (t: number, x: number, y: number, rot: number) => new PB().double(1, t).double(2, 1.5).message(4, pose2d(x, y, rot));
  const traj = new PB().message(2, state(0, 0, 0, 0)).message(2, state(1, 1, 0.5, 0.25)).message(2, state(2, 2, 1, 0.5));
  w.bytes(w.entry("/Auto/Trajectory", "proto:wpi.proto.ProtobufTrajectory"), us(1), traj.done(), false);
  const sample = new PB()
    .int(1, -5)
    .int(2, 1)
    .packedDoubles(3, [1.5, 2.5])
    .string(4, "hello")
    .message(6, new PB().string(1, "a").int(2, 7))
    .bytes(7, Uint8Array.of(1, 2, 3))
    .bool(9, true)
    .sint(10, -3)
    .int(11, 4)
    .int(11, 9);
  const s = w.entry("/Test/Sample", "proto:mayhem.test.Sample");
  w.bytes(s, us(1), sample.done(), false);
  w.bytes(s, us(2), new PB().int(8, 42).done(), false);
  w.bytes(w.entry("/DS/Control", "proto:mrc.proto.ProtobufControlData"), us(1), new PB().int(1, 1 | (2 << 1) | (1 << 5) | (4 << 8)).done(), false);
  w.bytes(w.entry("/Missing/Thing", "proto:wpi.proto.ProtobufNothing"), us(1), Uint8Array.of(8, 1), false);
  return w.finish();
}

/** MessagePack encoding of plain values (maps from objects), for the msgpack tests. */
export function msgpack(v: unknown): number[] {
  if (v === null) return [0xc0];
  if (v === true) return [0xc3];
  if (v === false) return [0xc2];
  if (typeof v === "number") {
    if (Number.isInteger(v) && v >= 0 && v < 128) return [v];
    if (Number.isInteger(v) && v < 0 && v >= -32) return [v & 0xff];
    if (Number.isInteger(v) && Math.abs(v) < 2 ** 31) {
      const b = new Uint8Array(5);
      b[0] = 0xd2;
      new DataView(b.buffer).setInt32(1, v);
      return [...b];
    }
    const b = new Uint8Array(9);
    b[0] = 0xcb;
    new DataView(b.buffer).setFloat64(1, v);
    return [...b];
  }
  if (typeof v === "string") {
    const s = ENCODER.encode(v);
    return s.length < 32 ? [0xa0 | s.length, ...s] : [0xd9, s.length, ...s];
  }
  if (v instanceof Uint8Array) return [0xc4, v.length, ...v];
  if (Array.isArray(v)) return [0x90 | v.length, ...v.flatMap(msgpack)];
  const entries = Object.entries(v as object);
  return [0x80 | entries.length, ...entries.flatMap(([k, x]) => [...msgpack(k), ...msgpack(x)])];
}

/** PhotonVision's schemas for a pipeline result (simplified hashes) and one encoded result with two targets. */
export function photonLog() {
  const w = new WPILogWriter("photon test", 1 << 16);
  const schema = (name: string, text: string) => w.string(w.entry(`/.schema/photonstruct:${name}`, "photonstructschema"), 0, text, false);
  schema("PhotonTrackedTarget:abc", "double yaw;double pitch;int32 fiducialId;TargetCorner:def minAreaRectCorners[?];");
  schema("TargetCorner:def", "double x;double y;");
  schema("PhotonPipelineMetadata:123", "int64 sequenceID;int64 captureTimestampMicros;int64 publishTimestampMicros;int64 timeSinceLastPong;");
  schema("MultiTargetPNPResult:456", "Transform3d estimatedPose;int16 fiducialIDsUsed[?];");
  schema("PhotonPipelineResult:789", "PhotonPipelineMetadata:123 metadata;PhotonTrackedTarget:abc targets[?];optional MultiTargetPNPResult:456 multitagResult;");
  const b: number[] = [];
  const f64 = (x: number) => {
    const a = new Uint8Array(8);
    new DataView(a.buffer).setFloat64(0, x, true);
    b.push(...a);
  };
  const i64 = (x: number) => {
    const a = new Uint8Array(8);
    new DataView(a.buffer).setBigInt64(0, BigInt(x), true);
    b.push(...a);
  };
  const i32 = (x: number) => {
    const a = new Uint8Array(4);
    new DataView(a.buffer).setInt32(0, x, true);
    b.push(...a);
  };
  i64(7);
  i64(1000);
  i64(1200);
  i64(5);
  b.push(2); // two targets
  f64(10);
  f64(-2);
  i32(4);
  b.push(1); // one corner
  f64(0.5);
  f64(0.25);
  f64(-3);
  f64(1);
  i32(8);
  b.push(0); // no corners
  b.push(1); // multitag present
  for (const x of [1, 2, 0, 1, 0, 0, 0]) f64(x); // Transform3d: translation, quaternion
  b.push(2, 4, 0, 8, 0); // two int16 ids
  const result = w.entry("/photonvision/cam/rawBytes", "photonstruct:PhotonPipelineResult:789");
  w.bytes(result, us(1), Uint8Array.from(b), false);
  // A result with no targets and no multitag.
  const empty: number[] = [];
  for (let i = 0; i < 32; i++) empty.push(0);
  empty.push(0, 0);
  w.bytes(result, us(2), Uint8Array.from(empty), false);
  return w.finish();
}

/** URCL revision 3: two SPARKs (one aliased), firmware 26, STATUS_0 and STATUS_2 frames. */
export function urclLog() {
  const w = new WPILogWriter("urcl test", 1 << 16);
  w.string(w.entry("/URCL/Raw/Aliases", "URCLr3_aliases"), us(0.5), JSON.stringify({ 3: "Shooter" }), false);
  const persistent: number[] = [];
  for (const device of [3, 4]) {
    const id = (((9 << 4) | 8) << 6) | device; // GET_FIRMWARE_VERSION
    persistent.push(id & 0xff, id >> 8, 26, 0, 0, 1, 0, 0);
  }
  w.bytes(w.entry("/URCL/Raw/Persistent", "URCLr3_persistent"), us(0.5), Uint8Array.from(persistent), false);
  const frame = (ms: number, device: number, index: number, data: number[]) => {
    const id = (46 << 10) | (index << 6) | device;
    const b = new Uint8Array(14);
    const v = new DataView(b.buffer);
    v.setUint32(0, ms, true);
    v.setUint16(4, id, true);
    b.set(data, 6);
    return [...b];
  };
  // STATUS_0: applied output 16 bits (0.5 → 16221), voltage 12 bits (12 V → 1638), current 12 bits (20 A → 546).
  const status0 = (applied: number, volts: number, amps: number) => {
    const a = Math.round(applied / 0.00003082369457075716) & 0xffff;
    const v = Math.round(volts / 0.0073260073260073);
    const c = Math.round(amps / 0.0366300366300366);
    const word = BigInt(a) | (BigInt(v) << BigInt(16)) | (BigInt(c) << BigInt(28)) | (BigInt(1) << BigInt(52));
    return Array.from({ length: 8 }, (_, i) => Number((word >> BigInt(i * 8)) & BigInt(0xff)));
  };
  const status2 = (velocity: number, position: number) => {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setFloat32(0, velocity, true);
    new DataView(b.buffer).setFloat32(4, position, true);
    return [...b];
  };
  const periodic = w.entry("/URCL/Raw/Periodic", "URCLr3_periodic");
  w.bytes(periodic, us(1), Uint8Array.from([...frame(1000, 3, 0, status0(0.5, 12, 20)), ...frame(1005, 4, 2, status2(100, 2.5))]), false);
  w.bytes(periodic, us(1.02), Uint8Array.from([...frame(1020, 3, 0, status0(-0.25, 11.5, 10))]), false);
  return w.finish();
}

/** A parent WPILOG holding another log (`log:<extension>`) in chunks, each with DS:enabled so they line up. */
export function embeddingLog(inner: Uint8Array, extension: string, opts: { parentEnable: number; chunks?: number } = { parentEnable: 5 }) {
  const w = new WPILogWriter("parent", 1 << 16);
  const enabled = w.entry("DS:enabled", "boolean");
  w.boolean(enabled, us(1), false, false);
  w.boolean(enabled, us(opts.parentEnable), true, false);
  w.boolean(enabled, us(opts.parentEnable + 10), false, false);
  const child = w.entry("/Vendor/Log", `log:${extension}`);
  const chunks = opts.chunks ?? 3;
  const size = Math.ceil(inner.length / chunks);
  for (let i = 0; i < chunks; i++) w.bytes(child, us(1 + i), inner.subarray(i * size, (i + 1) * size), false);
  w.double(w.entry("/Parent/Value", "double"), us(2), 1, false);
  return w.finish();
}

/** The log embedded by embeddingLog: enabled from 2 s to 12 s, a motor signal and a struct schema. */
export function innerLog() {
  const w = new WPILogWriter("inner", 1 << 16);
  const enabled = w.entry("DS:enabled", "boolean");
  w.boolean(enabled, us(0), false, false);
  w.boolean(enabled, us(2), true, false);
  w.boolean(enabled, us(12), false, false);
  const v = w.entry("/Motor/Velocity", "double");
  w.double(v, us(2), 10, false);
  w.double(v, us(3), 20, false);
  return new Uint8Array(w.finish());
}

/** A Road Runner log (revision 1): an int, a pose, a struct with an array and an enum, OPMODE timestamps, and a
 * second log appended after it. */
export function roadRunnerLog(revision = 1) {
  const b: number[] = [];
  const i32 = (n: number) => {
    const a = new Uint8Array(4);
    new DataView(a.buffer).setInt32(0, n);
    b.push(...a);
  };
  const i64 = (n: bigint) => {
    const a = new Uint8Array(8);
    new DataView(a.buffer).setBigInt64(0, n);
    b.push(...a);
  };
  const f64 = (n: number) => {
    const a = new Uint8Array(8);
    new DataView(a.buffer).setFloat64(0, n);
    b.push(...a);
  };
  const str = (s: string) => {
    const e = ENCODER.encode(s);
    i32(e.length);
    b.push(...e);
  };
  const head = () => b.push(0x52, 0x52, 0, revision);
  head();
  // Channel 0: TIMESTAMP (long). 1: COUNT (int). 2: POSE {x, y, heading}. 3: STATE {mode enum, items double[], timestamp long}.
  i32(0), str("OPMODE_PRE_START"), i32(2);
  i32(0), str("COUNT"), i32(1);
  i32(0), str("POSE"), i32(0), i32(3), str("x"), i32(3), str("y"), i32(3), str("heading"), i32(3);
  i32(0), str("STATE"), i32(0), i32(3), str("mode"), i32(6), i32(2), str("IDLE"), str("DRIVE"), str("items"), i32(7), i32(3), str("timestamp"), i32(2);
  if (revision === 0) i32(0); // revision 0's extra bytes after a definition with an array
  i32(1), i32(0), i64(BigInt(1_000_000_000)); // start at t=0
  i32(1), i32(1), i32(5);
  i32(1), i32(2), f64(10), f64(20), f64(Math.PI / 2);
  i32(1), i32(3), i32(1), i32(2), f64(1.5), f64(2.5), i64(BigInt(1_500_000_000)); // t = 0.5 s
  i32(1), i32(1), i32(6);
  // A second log appended: its channels start over.
  head();
  i32(0), str("COUNT"), i32(1);
  i32(0), str("TIMESTAMP"), i32(2);
  i32(1), i32(1), i64(BigInt(3_000_000_000)); // t = 2 s
  i32(1), i32(0), i32(7);
  return Uint8Array.from(b);
}

/** One log with every decoded kind together (protobuf, photonstruct, MessagePack, JSON, URCL, a conflicting
 * type and an embedded WPILOG), for the browser test and for looking at by hand. */
export function showcaseLog() {
  const extra = new WPILogWriter("extra", 1 << 12);
  extra.bytes(extra.entry("/AdvantageKit/Thing", "msgpack"), us(1), Uint8Array.from(msgpack({ speed: 1.5, on: true, nested: { deep: -4 } })), false);
  extra.string(extra.entry("/Config", "json"), us(1), JSON.stringify({ kP: 0.5, gains: { kI: 0 } }), false);
  extra.double(extra.entry("/Mixed", "double"), us(1), 1, false);
  extra.string(extra.entry("/Mixed", "string"), us(2), "two", false);
  const parts = [protobufLog(), photonLog(), urclLog(), embeddingLog(innerLog(), "wpilog"), extra.finish()];
  return writeMerged(parts.map((buffer, i) => ({ name: `part${i}`, buffer, index: indexWPILog(buffer), prefix: "", offset: 0 }))).buffer;
}
