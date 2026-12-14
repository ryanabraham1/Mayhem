/** Small log files built byte by byte from each format's specification, for the Studio import tests
 * (studio-log-formats.test.ts). Real Driver Station logs are in fixtures/dslog. */

const ENCODER = new TextEncoder();

class Bytes {
  private parts: number[] = [];
  u8(...v: number[]) {
    this.parts.push(...v.map((x) => x & 0xff));
    return this;
  }
  private put(size: number, write: (v: DataView) => void) {
    const b = new Uint8Array(size);
    write(new DataView(b.buffer));
    this.parts.push(...b);
    return this;
  }
  i16be = (v: number) => this.put(2, (d) => d.setInt16(0, v));
  u16be = (v: number) => this.put(2, (d) => d.setUint16(0, v));
  i32be = (v: number) => this.put(4, (d) => d.setInt32(0, v));
  u32be = (v: number) => this.put(4, (d) => d.setUint32(0, v));
  f32be = (v: number) => this.put(4, (d) => d.setFloat32(0, v));
  f64be = (v: number) => this.put(8, (d) => d.setFloat64(0, v));
  i64be = (v: number) => this.put(8, (d) => d.setBigInt64(0, BigInt(v)));
  u16le = (v: number) => this.put(2, (d) => d.setUint16(0, v, true));
  u32le = (v: number) => this.put(4, (d) => d.setUint32(0, v, true));
  u64le = (v: number) => this.put(8, (d) => d.setBigUint64(0, BigInt(v), true));
  f32le = (v: number) => this.put(4, (d) => d.setFloat32(0, v, true));
  text(s: string) {
    this.parts.push(...ENCODER.encode(s));
    return this;
  }
  raw(b: ArrayLike<number>) {
    this.parts.push(...Array.from(b));
    return this;
  }
  get length() {
    return this.parts.length;
  }
  done() {
    return Uint8Array.from(this.parts);
  }
}

/** A LabVIEW timestamp: whole seconds since 1904 (big-endian int64), then a 64-bit binary fraction. */
const labview = (b: Bytes, unixSeconds: number) => {
  const whole = Math.floor(unixSeconds);
  return b.i64be(whole + 2_082_844_800).u32be(Math.floor((unixSeconds - whole) * 2 ** 32)).u32be(0);
};

/** A version-4 .dslog with a CTRE PDP: `cycles` records whose bytes follow a fixed pattern. */
export function ctreDSLog(cycles: number, start = 1_700_000_000) {
  const b = labview(new Bytes().i32be(4), start);
  for (let i = 0; i < cycles; i++) {
    b.u8(20 + i, 2, 12, 128 + i, 100, 0xff ^ (i === 1 ? 0x01 : 0), 60, 0, 0, 0); // flags are active-low: robot disabled in cycle 1 only
    b.u8(0, 0, 0, 25, 1); // PD header (type 25: CTRE), CAN id
    for (let k = 0; k < 21; k++) b.u8((k * 37 + 11 + i * 5) & 0xff);
    b.u8(0, 0, 0);
  }
  return b.done();
}

/** A version-4 .dslog of `cycles` REV PDH records, about 47 bytes each. */
export function revDSLog(cycles: number) {
  const b = labview(new Bytes().i32be(4), 1_700_000_000);
  const record = new Bytes();
  record.u8(10, 0, 12, 128, 100, 0xfe, 60, 0, 0, 0, 0, 0, 0, 33, 1);
  for (let k = 0; k < 27; k++) record.u8((k * 53 + 7) & 0xff);
  record.u8(16, 32, 48, 64, 0);
  const one = record.done();
  const out = new Uint8Array(b.length + one.length * cycles);
  out.set(b.done());
  for (let i = 0; i < cycles; i++) {
    one[0] = i & 0xff; // trip time changes every cycle
    out.set(one, b.length + i * one.length);
  }
  return out;
}

/** A .dsevents with tagged messages at the given offsets (seconds) from its start. */
export function dsEvents(events: [number, string][], start = 1_700_000_000) {
  const b = labview(new Bytes().i32be(4), start);
  for (const [t, text] of events) {
    const body = ENCODER.encode(text);
    labview(b, start + t).i32be(body.length).raw(body);
  }
  return b.done();
}

/** An RLOG revision 2 file: typed keys, big-endian values, a struct entry with its schema. */
export function rlogRevision2() {
  const b = new Bytes().u8(2);
  const key = (id: number, name: string, type: string) => b.u8(1).i16be(id).u16be(ENCODER.encode(name).length).text(name).u16be(type.length).text(type);
  const value = (id: number, payload: Uint8Array) => b.u8(2).i16be(id).u16be(payload.length).raw(payload);
  const be = (f: (x: Bytes) => Bytes) => f(new Bytes()).done();
  // Cycle 1, t = 0.02 s
  b.u8(0).f64be(0.02);
  key(1, "/RealOutputs/Flywheel/Velocity", "double");
  key(2, "/RealOutputs/Count", "int64");
  key(3, "/RealOutputs/Enabled", "boolean");
  key(4, "/RealOutputs/Mode", "string");
  key(5, "/RealOutputs/Setpoints", "double[]");
  key(6, "/RealOutputs/Names", "string[]");
  key(7, "/RealOutputs/Gain", "float");
  key(8, "/.schema/struct:Translation2d", "structschema");
  key(9, "/RealOutputs/Target", "struct:Translation2d");
  value(1, be((x) => x.f64be(1234.5)));
  value(2, be((x) => x.i64be(-7)));
  value(3, Uint8Array.of(1));
  value(4, ENCODER.encode("Auto"));
  value(5, be((x) => x.f64be(1.5).f64be(-2.25)));
  value(6, be((x) => x.u32be(2).u32be(2).text("fl").u32be(5).text("right")));
  value(7, be((x) => x.f32be(0.5)));
  value(8, ENCODER.encode("double x;double y"));
  value(9, new Bytes().raw(new Uint8Array(new Float64Array([3, 4]).buffer)).done());
  // Cycle 2, t = 0.04 s
  b.u8(0).f64be(0.04);
  value(1, be((x) => x.f64be(1300)));
  value(3, Uint8Array.of(0));
  return b.done();
}

/** An RLOG revision 1 file: values tagged with RLOG's fixed value types. */
export function rlogRevision1() {
  const b = new Bytes().u8(1);
  const key = (id: number, name: string) => b.u8(1).i16be(id).u16be(name.length).text(name);
  b.u8(0).f64be(1);
  key(1, "/Drive/LeftVolts");
  key(2, "/Drive/Ticks");
  key(3, "/Drive/Brake");
  key(4, "/Drive/State");
  key(5, "/Drive/Modules");
  key(6, "/Drive/Labels");
  b.u8(2).i16be(1).u8(5).f64be(11.25); // double
  b.u8(2).i16be(2).u8(3).i32be(-42); // integer
  b.u8(2).i16be(3).u8(1, 1); // boolean
  b.u8(2).i16be(4).u8(7).u16be(4).text("Idle"); // string
  b.u8(2).i16be(5).u8(4).u16be(2).i32be(1).i32be(2); // integer array
  b.u8(2).i16be(6).u8(8).u16be(2).u16be(1).text("a").u16be(2).text("bc"); // string array
  b.u8(0).f64be(1.02);
  b.u8(2).i16be(1).u8(0); // null: double's empty value
  b.u8(2).i16be(4).u8(7).u16be(5).text("Drive");
  return b.done();
}

/** One REVLOG record: bitfield, entry id (1 byte), payload size (2 bytes), payload. */
const revRecord = (b: Bytes, id: number, payload: Uint8Array) => b.u8(0b0100).u8(id).u16le(payload.length).raw(payload);
/** The CAN id of a REV SPARK's periodic status frame `api` for device `number`. */
export const sparkFrameId = (api: number, number: number) => (2 << 24) | (5 << 16) | ((0x60 | api) << 6) | number;

/** A REVLOG format 2 file: header, bus table, firmware, SPARK status frames, robot state, match info, an event. */
export function revlogV2() {
  const b = new Bytes();
  revRecord(b, 3, new Bytes().text("REVLOG").u8(2, 0).u64le(1_000_000).done());
  revRecord(b, 4, new Bytes().u8(0).u8(4).text("rio0").done());
  revRecord(b, 5, new Bytes().u8(0).u32le(sparkFrameId(0, 3)).u8(4).u8(25, 1, 0, 7).done());
  // STATUS_0 of SPARK 3 at 1.01 s and 1.03 s: applied output, voltage, current, temperature.
  const status0 = (applied: number, volts: number, amps: number, temp: number) => {
    const raw = (Math.round(applied / 0.00003082369457075716) & 0xffff) | 0;
    const v = Math.round(volts / 0.0073260073260073) & 0xfff;
    const a = Math.round(amps / 0.0366300366300366) & 0xfff;
    const word = BigInt(raw) | (BigInt(v) << 16n) | (BigInt(a) << 28n) | (BigInt(temp) << 40n);
    const out = new Uint8Array(8);
    new DataView(out.buffer).setBigUint64(0, word, true);
    return out;
  };
  const frames = new Bytes().u64le(1_010_000).u8(0);
  for (const [dt, data] of [
    [0, status0(0.5, 12, 10, 30)],
    [20_000, status0(-0.25, 11.5, 40, 31)],
  ] as const)
    frames.u16le(dt).u32le(sparkFrameId(0, 3)).u8(data.length).raw(data);
  revRecord(b, 6, frames.done());
  // Robot state at 1.02 s: enabled (bit 58), teleoperated (mode 2 in bits 56-57).
  revRecord(b, 7, new Bytes().u64le(1_020_000).u32le(0).u32le((1 << 26) | (2 << 24)).done());
  revRecord(b, 8, new Bytes().u64le(1_020_000).u8(2).u16le(14).u8(0).u8(4).text("CMP1").done());
  revRecord(b, 9, new Bytes().u64le(1_040_000).u8(3).u8(4).text("done").done());
  return b.done();
}
