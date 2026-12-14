/** Protobuf values (`proto:<type>` entries) decoded from the descriptors the log carries, as AdvantageScope's
 * ProtoDecoder does with protobufjs (src/shared/log/ProtoDecoder.ts): each `/.schema/proto:<file>` record is a
 * FileDescriptorProto; a value decodes to a plain object with every field present (protobufjs's
 * `toObject(…, { defaults: true })`): scalars at their defaults, repeated fields as arrays, maps as objects,
 * unset messages as null, enums as numbers. 64-bit integers become numbers. WPILib's own types
 * (wpi.proto.ProtobufPose2d, ProtobufTrajectory, …) decode to the same shape as their structs, so the views
 * treat them alike. Spec: https://protobuf.dev/programming-guides/encoding/ */

export type ProtoValue = number | boolean | string | Uint8Array | null | ProtoValue[] | { [field: string]: ProtoValue };

interface FieldDef {
  name: string;
  number: number;
  repeated: boolean;
  type: number;
  typeName: string;
  defaultValue?: string;
  inOneof: boolean;
  packed?: boolean;
}
interface MessageDef {
  fullName: string;
  fields: FieldDef[];
  byNumber: Map<number, FieldDef>;
  mapEntry: boolean;
  /** Package or enclosing message, for resolving relative type names. */
  scope: string;
}
interface EnumDef {
  values: number[];
}

// FieldDescriptorProto.Type
const T = { DOUBLE: 1, FLOAT: 2, INT64: 3, UINT64: 4, INT32: 5, FIXED64: 6, FIXED32: 7, BOOL: 8, STRING: 9, GROUP: 10, MESSAGE: 11, BYTES: 12, UINT32: 13, ENUM: 14, SFIXED32: 15, SFIXED64: 16, SINT32: 17, SINT64: 18 };
const PACKABLE = new Set([T.DOUBLE, T.FLOAT, T.INT64, T.UINT64, T.INT32, T.FIXED64, T.FIXED32, T.BOOL, T.UINT32, T.ENUM, T.SFIXED32, T.SFIXED64, T.SINT32, T.SINT64]);
const DECODER = new TextDecoder();

/** Reads protobuf wire format from a byte range. */
class Reader {
  at: number;
  readonly bytes: Uint8Array;
  readonly end: number;
  readonly view: DataView;
  constructor(bytes: Uint8Array, at = 0, end = bytes.length) {
    this.bytes = bytes;
    this.at = at;
    this.end = end;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  /** A varint as its low and high 32-bit halves. */
  varint(): [number, number] {
    let lo = 0,
      hi = 0,
      shift = 0,
      b: number;
    do {
      if (this.at >= this.end) throw new RangeError("protobuf: truncated varint");
      b = this.bytes[this.at++];
      if (shift < 28) lo |= (b & 0x7f) << shift;
      else if (shift === 28) {
        lo |= (b & 0x0f) << 28;
        hi |= (b & 0x7f) >> 4;
      } else if (shift < 64) hi |= (b & 0x7f) << (shift - 32);
      shift += 7;
    } while (b & 0x80);
    return [lo >>> 0, hi >>> 0];
  }
  uint32() {
    return this.varint()[0];
  }
  fixed(size: 4 | 8) {
    if (this.at + size > this.end) throw new RangeError("protobuf: truncated value");
    const at = this.at;
    this.at += size;
    return at;
  }
  /** The bounds of a length-delimited value. */
  span(): [number, number] {
    const len = this.uint32();
    if (this.at + len > this.end) throw new RangeError("protobuf: truncated field");
    const start = this.at;
    this.at += len;
    return [start, start + len];
  }
  skip(wire: number) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.fixed(8);
    else if (wire === 2) this.span();
    else if (wire === 5) this.fixed(4);
    else if (wire === 3) {
      // A group: skip to its end tag.
      for (;;) {
        const tag = this.uint32();
        if ((tag & 7) === 4) break;
        this.skip(tag & 7);
      }
    } else throw new RangeError(`protobuf: bad wire type ${wire}`);
  }
}

const int64 = (lo: number, hi: number) => (hi | 0) * 2 ** 32 + lo;
const uint64 = (lo: number, hi: number) => hi * 2 ** 32 + lo;
function zigzag64(lo: number, hi: number) {
  const u = (BigInt(hi) << BigInt(32)) | BigInt(lo);
  return Number((u >> BigInt(1)) ^ -(u & BigInt(1)));
}

/** Calls `visit` for every field of a message: field number, wire type and the reader positioned at the value. */
function eachField(r: Reader, visit: (field: number, wire: number) => void) {
  while (r.at < r.end) {
    const tag = r.uint32();
    const field = tag >>> 3,
      wire = tag & 7;
    if (wire === 4) return;
    visit(field, wire);
  }
}

/** One message of a descriptor, read into a list of [field, value-reader] pairs (strings, numbers, sub-messages). */
function readMessage(bytes: Uint8Array, start: number, end: number) {
  const out: { field: number; num?: number; start: number; end: number }[] = [];
  const r = new Reader(bytes, start, end);
  eachField(r, (field, wire) => {
    if (wire === 2) {
      const [s, e] = r.span();
      out.push({ field, start: s, end: e });
    } else if (wire === 0) out.push({ field, num: r.uint32(), start: 0, end: 0 });
    else r.skip(wire);
  });
  return out;
}

const str = (bytes: Uint8Array, f: { start: number; end: number }) => DECODER.decode(bytes.subarray(f.start, f.end));

export class ProtoRegistry {
  private messages = new Map<string, MessageDef>();
  private enums = new Map<string, EnumDef>();
  private files = new Set<string>();

  /** Registers the types of one serialized FileDescriptorProto. */
  addDescriptor(bytes: Uint8Array) {
    const file = readMessage(bytes, 0, bytes.length);
    const name = file.find((f) => f.field === 1);
    const fileName = name ? str(bytes, name) : "";
    if (fileName && this.files.has(fileName)) return;
    if (fileName) this.files.add(fileName);
    const pkgField = file.find((f) => f.field === 2);
    const pkg = pkgField ? str(bytes, pkgField) : "";
    for (const f of file) {
      if (f.field === 4) this.addMessage(bytes, f.start, f.end, pkg);
      else if (f.field === 5) this.addEnum(bytes, f.start, f.end, pkg);
    }
  }

  private addEnum(bytes: Uint8Array, start: number, end: number, scope: string) {
    const parts = readMessage(bytes, start, end);
    const nameField = parts.find((p) => p.field === 1);
    if (!nameField) return;
    const values: number[] = [];
    for (const p of parts)
      if (p.field === 2) {
        const v = readMessage(bytes, p.start, p.end).find((x) => x.field === 2);
        values.push(v?.num !== undefined ? v.num | 0 : 0);
      }
    this.enums.set(join(scope, str(bytes, nameField)), { values });
  }

  private addMessage(bytes: Uint8Array, start: number, end: number, scope: string) {
    const parts = readMessage(bytes, start, end);
    const nameField = parts.find((p) => p.field === 1);
    if (!nameField) return;
    const fullName = join(scope, str(bytes, nameField));
    const fields: FieldDef[] = [];
    let mapEntry = false;
    for (const p of parts) {
      if (p.field === 2) fields.push(this.readField(bytes, p.start, p.end));
      else if (p.field === 3) this.addMessage(bytes, p.start, p.end, fullName);
      else if (p.field === 4) this.addEnum(bytes, p.start, p.end, fullName);
      else if (p.field === 7) mapEntry = readMessage(bytes, p.start, p.end).some((o) => o.field === 7 && o.num === 1);
    }
    this.messages.set(fullName, { fullName, fields, byNumber: new Map(fields.map((f) => [f.number, f])), mapEntry, scope });
  }

  private readField(bytes: Uint8Array, start: number, end: number): FieldDef {
    const field: FieldDef = { name: "", number: 0, repeated: false, type: 0, typeName: "", inOneof: false };
    for (const p of readMessage(bytes, start, end)) {
      if (p.field === 1) field.name = str(bytes, p);
      else if (p.field === 3) field.number = p.num ?? 0;
      else if (p.field === 4) field.repeated = p.num === 3;
      else if (p.field === 5) field.type = p.num ?? 0;
      else if (p.field === 6) field.typeName = str(bytes, p);
      else if (p.field === 7) field.defaultValue = str(bytes, p);
      else if (p.field === 9 || p.field === 17) field.inOneof = true;
      else if (p.field === 8) {
        const packed = readMessage(bytes, p.start, p.end).find((o) => o.field === 2);
        if (packed) field.packed = packed.num === 1;
      }
    }
    if (!field.name) field.name = `field${field.number}`;
    return field;
  }

  has(type: string) {
    return this.messages.has(type.replace(/^\./, ""));
  }

  /** A type name as written in a field (`.wpi.proto.ProtobufPose2d`, or relative to `scope`). */
  private resolve<V>(map: Map<string, V>, name: string, scope: string): V | undefined {
    if (name.startsWith(".")) return map.get(name.slice(1));
    for (let s = scope; ; s = s.slice(0, Math.max(0, s.lastIndexOf(".")))) {
      const found = map.get(join(s, name));
      if (found || !s) return found;
    }
  }

  /** Decodes `bytes` as message `type` (its full name, `wpi.proto.ProtobufPose2d`). Throws when the type is unknown. */
  decode(type: string, bytes: Uint8Array): { [field: string]: ProtoValue } {
    const def = this.messages.get(type.replace(/^\./, ""));
    if (!def) throw new Error(`No protobuf descriptor for ${type}.`);
    const out = this.decodeMessage(def, new Reader(bytes), 0);
    postProcess(def.fullName, out);
    return out;
  }

  private decodeMessage(def: MessageDef, r: Reader, depth: number): { [field: string]: ProtoValue } {
    if (depth > 64) throw new Error("protobuf: nesting too deep");
    const out: { [field: string]: ProtoValue } = {};
    for (const f of def.fields) {
      if (f.repeated) out[f.name] = this.isMap(f, def) ? {} : [];
      else if (!f.inOneof) out[f.name] = this.defaultOf(f, def);
    }
    eachField(r, (number, wire) => {
      const f = def.byNumber.get(number);
      if (!f) return r.skip(wire);
      if (f.repeated && this.isMap(f, def)) {
        const entry = this.resolve(this.messages, f.typeName, def.scope)!;
        const [s, e] = r.span();
        const kv = this.decodeMessage(entry, new Reader(r.bytes, s, e), depth + 1);
        (out[f.name] as Record<string, ProtoValue>)[String(kv.key)] = kv.value ?? null;
        return;
      }
      if (f.repeated && wire === 2 && PACKABLE.has(f.type)) {
        const [s, e] = r.span();
        const inner = new Reader(r.bytes, s, e);
        const list = out[f.name] as ProtoValue[];
        while (inner.at < inner.end) list.push(this.scalar(f, inner, f.type === T.DOUBLE || f.type === T.FIXED64 || f.type === T.SFIXED64 ? 1 : f.type === T.FLOAT || f.type === T.FIXED32 || f.type === T.SFIXED32 ? 5 : 0));
        return;
      }
      const value = this.value(f, def, r, wire, depth);
      if (f.repeated) (out[f.name] as ProtoValue[]).push(value);
      else if (f.type === T.MESSAGE && out[f.name] && value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array)) {
        // A message field seen twice merges, as protobuf specifies.
        out[f.name] = { ...(out[f.name] as object), ...value } as ProtoValue;
      } else out[f.name] = value;
    });
    return out;
  }

  private isMap(f: FieldDef, def: MessageDef) {
    return f.type === T.MESSAGE && !!this.resolve(this.messages, f.typeName, def.scope)?.mapEntry;
  }

  private value(f: FieldDef, def: MessageDef, r: Reader, wire: number, depth: number): ProtoValue {
    if (f.type === T.MESSAGE) {
      const sub = this.resolve(this.messages, f.typeName, def.scope);
      const [s, e] = r.span();
      if (!sub) return r.bytes.slice(s, e);
      const value = this.decodeMessage(sub, new Reader(r.bytes, s, e), depth + 1);
      postProcess(sub.fullName, value);
      return value;
    }
    if (f.type === T.GROUP) {
      r.skip(3);
      return null;
    }
    if (f.type === T.STRING) {
      const [s, e] = r.span();
      return DECODER.decode(r.bytes.subarray(s, e));
    }
    if (f.type === T.BYTES) {
      const [s, e] = r.span();
      return r.bytes.slice(s, e);
    }
    return this.scalar(f, r, wire);
  }

  private scalar(f: FieldDef, r: Reader, wire: number): number | boolean {
    const v = r.view;
    switch (f.type) {
      case T.DOUBLE:
        return v.getFloat64(r.fixed(8), true);
      case T.FLOAT:
        return v.getFloat32(r.fixed(4), true);
      case T.FIXED64:
        return Number(v.getBigUint64(r.fixed(8), true));
      case T.SFIXED64:
        return Number(v.getBigInt64(r.fixed(8), true));
      case T.FIXED32:
        return v.getUint32(r.fixed(4), true);
      case T.SFIXED32:
        return v.getInt32(r.fixed(4), true);
    }
    if (wire === 1) return v.getFloat64(r.fixed(8), true);
    if (wire === 5) return v.getFloat32(r.fixed(4), true);
    const [lo, hi] = r.varint();
    switch (f.type) {
      case T.BOOL:
        return lo !== 0 || hi !== 0;
      case T.INT64:
        return int64(lo, hi);
      case T.UINT64:
        return uint64(lo, hi);
      case T.SINT64:
        return zigzag64(lo, hi);
      case T.UINT32:
        return lo;
      case T.SINT32:
        return (lo >>> 1) ^ -(lo & 1);
      default:
        // int32, enum
        return lo | 0;
    }
  }

  private defaultOf(f: FieldDef, def: MessageDef): ProtoValue {
    const d = f.defaultValue;
    switch (f.type) {
      case T.MESSAGE:
      case T.GROUP:
        return null;
      case T.STRING:
        return d ?? "";
      case T.BYTES:
        return new Uint8Array(0);
      case T.BOOL:
        return d === "true";
      case T.ENUM: {
        const e = this.resolve(this.enums, f.typeName, def.scope);
        return e?.values[0] ?? 0;
      }
    }
    if (d === undefined) return 0;
    if (d === "inf") return Infinity;
    if (d === "-inf") return -Infinity;
    if (d === "nan") return NaN;
    return Number(d);
  }
}

const join = (scope: string, name: string) => (scope ? `${scope}.${name}` : name);

/** AdvantageScope's friendly name for a protobuf type: the last part, without a "Protobuf" prefix. */
export function friendlyProtoType(type: string) {
  let result = type.slice(type.lastIndexOf(".") + 1);
  if (result.startsWith("Protobuf")) result = result.slice("Protobuf".length);
  return result;
}

const ROBOT_MODES = ["Unknown", "Autonomous", "Teleoperated", "Utility"];
const ALLIANCE_STATIONS = ["Red 1", "Red 2", "Red 3", "Blue 1", "Blue 2", "Blue 3"];

/** AdvantageScope's post-processors: mrc.proto.ProtobufControlData's packed control word, expanded. */
function postProcess(type: string, data: { [field: string]: ProtoValue }) {
  if (type !== "mrc.proto.ProtobufControlData" || typeof data.ControlWord !== "number") return;
  const word = data.ControlWord;
  data.ControlWord = {
    enabled: (word & 1) !== 0,
    robotMode: ROBOT_MODES[(word >> 1) & 3],
    eStop: ((word >> 3) & 1) !== 0,
    fmsConnected: ((word >> 4) & 1) !== 0,
    dsConnected: ((word >> 5) & 1) !== 0,
    allianceStation: ALLIANCE_STATIONS[(word >> 8) & 15] ?? "Unknown",
    timedMatch: ((word >> 13) & 1) !== 0,
  };
}
