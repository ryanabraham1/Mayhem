/** A log opened in Studio: the file's bytes plus its index. Everything is decoded on demand, one entry at a
 * time, and cached: opening a log costs one pass over the record headers; looking at a signal costs one pass
 * over that signal's records. */
import { readHeader, readTime, type EntryInfo, type LogIndex } from "./wpilog.ts";
import { BUILTIN_SCHEMAS, structCompiler, type StructLayout, type StructValue } from "./struct.ts";
import { friendlyProtoType, ProtoRegistry } from "./protobuf.ts";
import { PhotonDecoder } from "./photon.ts";
import { decodeMsgpack } from "./msgpack.ts";
import { ComputedEntry, loggedFormulas, type ComputedDef } from "./computed.ts";

export type Kind = "number" | "boolean" | "string" | "numberArray" | "booleanArray" | "stringArray" | "struct" | "structArray" | "raw";

export interface Signal {
  /** `entryKey` for a whole entry, `entryKey#path` for a struct field or array element. */
  id: string;
  name: string;
  kind: Kind;
  type: string;
  count: number;
}

export interface NumberSeries {
  t: Float64Array;
  v: Float64Array;
}
export interface TextSeries {
  t: Float64Array;
  v: string[];
}

const DECODER = new TextDecoder();
const NUMERIC_ARRAYS: Record<string, number> = { "double[]": 8, "float[]": 4, "int64[]": 8, "boolean[]": 1 };

export function kindOf(type: string): Kind {
  switch (type) {
    case "double":
    case "float":
    case "int64":
      return "number";
    case "boolean":
      return "boolean";
    case "string":
    case "json":
      return "string";
    case "double[]":
    case "float[]":
    case "int64[]":
      return "numberArray";
    case "boolean[]":
      return "booleanArray";
    case "string[]":
      return "stringArray";
  }
  if (type.startsWith("struct:")) return type.endsWith("[]") ? "structArray" : "struct";
  return "raw";
}

/** Types whose values decode to nested objects (beyond WPILib structs), expanded into child fields the way
 * AdvantageScope's putUnknownStruct does: JSON text, MessagePack, protobuf and PhotonVision structs. */
export const isDecodedType = (type: string) => type === "json" || type === "msgpack" || (type.startsWith("proto:") && type !== "proto:FileDescriptorProto") || type.startsWith("photonstruct:");

/** Whether the signal list can open an entry of this type into fields or elements. */
export const isExpandableType = (type: string) => /^struct:|\[\]$/.test(type) || isDecodedType(type);

/** AdvantageScope's "structured type" label for a type: the struct, protobuf or photonstruct type's short name,
 * "JSON", "MessagePack", or a child log's extension (`log:hoot` → ".hoot"). Null for plain types. */
export function structuredType(type: string): string | null {
  if (type.startsWith("struct:")) return type.slice(7).replace(/\[\]$/, "");
  if (type.startsWith("photonstruct:")) return type.slice(13);
  if (type.startsWith("proto:")) return friendlyProtoType(type.slice(6));
  if (type === "msgpack" || type === "MessagePack") return "MessagePack";
  if (type === "json" || type === "JSON") return "JSON";
  if (type.startsWith("log:")) return `.${type.slice(4).toLowerCase()}`;
  return null;
}

/** The type views see for an entry: protobuf and photonstruct types under their struct name
 * (`proto:wpi.proto.ProtobufPose2d` → `struct:Pose2d`), since they decode to the same shape. */
export function viewType(type: string) {
  if (type.startsWith("proto:") && type !== "proto:FileDescriptorProto") return `struct:${friendlyProtoType(type.slice(6))}`;
  if (type.startsWith("photonstruct:")) return `struct:${type.slice(13)}`;
  return type;
}

/** A schema entry's name (`/.schema/struct:Pose2d`, `NT:/.schema/proto:geometry2d.proto`) to what it defines. */
export const SCHEMA_RE = /(?:^|\/)\.schema\/(.*)$/;

/** What putUnknownStruct would make of a decoded value: one child field per leaf, by path below the entry. */
type LeafKind = "number" | "boolean" | "string" | "numberArray" | "booleanArray" | "stringArray" | "raw";
function collectLeaves(value: unknown, path: string, root: boolean, out: Map<string, LeafKind>, limit: number) {
  if (out.size >= limit || value === null || value === undefined) return;
  const put = (kind: LeafKind) => {
    if (!root && !out.has(path)) out.set(path, kind);
  };
  const join = (key: string) => (path ? `${path}/${key}` : key);
  if (typeof value === "number") return put("number");
  if (typeof value === "boolean") return put("boolean");
  if (typeof value === "string") return put("string");
  if (value instanceof Uint8Array) return put("raw");
  if (Array.isArray(value)) {
    const same = (t: string) => value.length > 0 && value.every((x) => typeof x === t);
    if (!root && same("boolean")) return put("booleanArray");
    if (!root && same("number")) return put("numberArray");
    if (!root && same("string")) return put("stringArray");
    if (!out.has(join("length"))) out.set(join("length"), "number");
    value.forEach((x, i) => collectLeaves(x, join(String(i)), false, out, limit));
    return;
  }
  if (typeof value === "object") for (const [k, x] of Object.entries(value)) collectLeaves(x, join(k), false, out, limit);
}

/** The part of `value` at `path` (`translation/x`, `targets/2/yaw`). Keys may hold a "/" themselves (photonstruct's
 * `targets/length`), so a longer key is tried when a shorter one isn't there. */
function walkPath(value: unknown, parts: string[]): unknown {
  if (!parts.length) return value;
  if (value === null || typeof value !== "object" || value instanceof Uint8Array) return undefined;
  const obj = value as Record<string, unknown>;
  for (let n = 1; n <= parts.length; n++) {
    const key = parts.slice(0, n).join("/");
    if (key in obj) {
      const found = walkPath(obj[key], parts.slice(n));
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

const LEAF_TYPE: Record<LeafKind, string> = { number: "field", boolean: "field", string: "field", numberArray: "double[]", booleanArray: "boolean[]", stringArray: "string[]", raw: "raw" };
const CONFLICT_TEXT = "Values of conflicting types were written to this field. Only values compatible with the initial type are shown here; search the signal list to find the others.";

/** Other names the signal `key` goes by (see the LogData constructor). */
export function keyAliases(key: string): string[] {
  let base = key.startsWith("NT:") ? key.slice(3) : key;
  if (base.startsWith("/AdvantageKit/")) base = base.slice("/AdvantageKit".length);
  else if (base.startsWith("AdvantageKit/")) base = base.slice("AdvantageKit".length);
  if (!base.startsWith("/")) {
    // A key without a path ("messages", "DS:enabled") or AdvantageKit's unslashed "RealOutputs/…".
    if (!/^(RealOutputs|ReplayOutputs|SystemStats|DriverStation|PowerDistribution|Timestamp)\b/.test(base)) return [];
    base = `/${base}`;
  }
  return [base, `NT:${base}`, `/AdvantageKit${base}`, `NT:/AdvantageKit${base}`, base.slice(1)].filter((k) => k !== key);
}

export const splitId = (id: string): [string, string | undefined] => {
  const hash = id.indexOf("#");
  return hash < 0 ? [id, undefined] : [id.slice(0, hash), id.slice(hash + 1)];
};

export class LogData {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly view: DataView;
  readonly entries: EntryInfo[];
  readonly byKey = new Map<string, EntryInfo>();
  readonly start: number;
  readonly end: number;
  readonly header: string;
  readonly truncated?: string;
  /** Set when this is several logs merged into one ("Add log"): where each came from and how it was shifted. */
  merge?: { sources: { name: string; prefix: string; offset: number }[]; shift: number };
  /** Where "start at zero" times count from when that isn't `start`: a live session that discarded older data
   * keeps counting from when it began. */
  zero?: number;
  readonly sizeBytes: number;
  /** Struct schema text by struct name (WPILib's built-in ones plus the log's own). */
  readonly schemas: Record<string, string>;
  private compile: (name: string) => StructLayout | null;
  /** Protobuf types from the log's FileDescriptorProto schema entries. */
  readonly proto = new ProtoRegistry();
  /** PhotonVision packed-struct schema text by type name. */
  readonly photonSchemas: Record<string, string> = {};
  private photon: PhotonDecoder;
  /** Types logged under each name, when a name was logged with more than one. */
  private conflicts = new Map<string, string[]>();
  private decodedCache = new Map<string, unknown[]>();
  private childCache = new Map<string, Signal[]>();
  /** Computed entries by key: the log's own formulas (DogLog) and ones defined on the dashboard. */
  readonly computed = new Map<string, ComputedEntry>();
  /** The definitions `define` was given, as text (to tell whether they changed). */
  definedKey = "";
  private readonly buffer: ArrayBuffer;
  readonly index: LogIndex;
  private timesCache = new Map<string, Float64Array>();
  private numberCache = new Map<string, NumberSeries | null>();
  private textCache = new Map<string, TextSeries | null>();

  /** `size`: how much of `buffer` is the log (a live log's buffer has room to grow). */
  constructor(name: string, buffer: ArrayBuffer, index: LogIndex, size = buffer.byteLength) {
    this.name = name;
    this.buffer = buffer;
    this.index = index;
    this.bytes = new Uint8Array(buffer);
    this.view = new DataView(buffer);
    this.sizeBytes = size;
    this.entries = index.entries.filter((e) => (e.count > 0 || index.keepEmpty) && !e.name.startsWith("/.schema/"));
    for (const e of this.entries) this.byKey.set(e.key, e);
    // The same signal under the names other sources give it, so one dashboard works on a live robot and on
    // its logs: NetworkTables topics are "NT:/…" in a WPILib DataLog, AdvantageKit's are "/AdvantageKit/…" over
    // NetworkTables and "/…" in its own logs. A real entry of that name always wins.
    for (const e of this.entries)
      for (const alias of keyAliases(e.key)) if (!this.byKey.has(alias)) this.byKey.set(alias, e);
    // Several logs opened together go under /Log0, /Log1…: the first log also answers to its own names, so
    // dashboards made for one log keep working.
    for (const e of this.entries) {
      if (!e.key.startsWith("/Log0/")) continue;
      const own = e.key.slice(5).replace(/^\/([^/]+:)/, "$1");
      for (const alias of [own, ...keyAliases(own)]) if (!this.byKey.has(alias)) this.byKey.set(alias, e);
    }
    this.start = index.start;
    this.end = index.end;
    this.header = index.header;
    if (index.truncated) this.truncated = index.truncated;
    this.schemas = { ...BUILTIN_SCHEMAS, ...index.schemas };
    this.compile = structCompiler(this.schemas);
    // Protobuf descriptors and photonstruct schemas, wherever the log put them (/.schema/…, NT:/.schema/…).
    for (const e of index.entries) {
      const schema = SCHEMA_RE.exec(e.name)?.[1];
      if (!schema || !e.count) continue;
      if (schema.startsWith("proto:"))
        for (let i = 0; i < e.count; i++) {
          const h = readHeader(this.bytes, e.records[i]);
          try {
            this.proto.addDescriptor(this.bytes.subarray(h.payload, h.payload + h.size));
          } catch {
            // A malformed descriptor: its types stay undecoded.
          }
        }
      else if (schema.startsWith("photonstruct:")) {
        const h = readHeader(this.bytes, e.records[e.count - 1]);
        this.photonSchemas[schema.slice("photonstruct:".length)] = DECODER.decode(this.bytes.subarray(h.payload, h.payload + h.size));
      }
    }
    this.photon = new PhotonDecoder(this.photonSchemas, this.schemas);
    const types = new Map<string, string[]>();
    for (const e of this.entries) types.set(e.name, [...(types.get(e.name) ?? []), e.type]);
    for (const [name, list] of types) if (list.length > 1) this.conflicts.set(name, list);
    // DogLog's formula entries become the computed entries they describe, under the same name.
    const formulas = loggedFormulas(this, this.entries);
    for (const c of formulas) {
      this.computed.set(c.key, c);
      this.entries[this.entries.findIndex((e) => e.key === c.key)] = c.info;
    }
    // Every name the formula entry answered to (its aliases too) now gives the computed entry.
    if (formulas.length) for (const [name, e] of this.byKey) if (this.computed.has(e.key)) this.byKey.set(name, this.computed.get(e.key)!.info);
  }

  /** Why an entry's values may not all show, for the warning sign in the signal list (AdvantageScope's type
   * conflict warning), or null. Also set when Studio has no schema to decode the entry's type. */
  typeWarning(key: string): string | null {
    const e = this.byKey.get(key);
    if (!e) return null;
    const types = this.conflicts.get(e.name);
    if (types) return `${CONFLICT_TEXT} Types: ${types.join(", ")}.`;
    if (e.type.startsWith("struct:") && !this.layout(e.type)) return `This log has no schema for ${structuredType(e.type)}, so its values are shown as raw bytes.`;
    if (e.type.startsWith("proto:") && !this.proto.has(e.type.slice(6))) return `This log has no protobuf descriptor for ${e.type.slice(6)}, so its values are shown as raw bytes.`;
    if (e.type.startsWith("photonstruct:") && !this.photon.has(e.type.slice(13))) return `This log has no photonstruct schema for ${e.type.slice(13)}, so its values are shown as raw bytes.`;
    return null;
  }

  /** An embedded vendor log (`log:<format>` entry): its records joined back into the original file, as
   * AdvantageScope's "Export Original Log" saves it. */
  childLogBytes(key: string): { bytes: Uint8Array; extension: string } | null {
    const e = this.byKey.get(key);
    if (!e || !e.type.startsWith("log:")) return null;
    let size = 0;
    for (let i = 0; i < e.count; i++) size += readHeader(this.bytes, e.records[i]).size;
    const bytes = new Uint8Array(size);
    let at = 0;
    for (let i = 0; i < e.count; i++) {
      const h = readHeader(this.bytes, e.records[i]);
      bytes.set(this.bytes.subarray(h.payload, h.payload + h.size), at);
      at += h.size;
    }
    return { bytes, extension: e.type.slice(4).toLowerCase() };
  }

  /**
   * Adds the computed entries a dashboard defines (replacing ones defined before). A logged entry of the same
   * name wins. Only for a log not yet shown: views keep the log they were given, so changes make a new one
   * (`withDefinitions`).
   */
  define(defs: ComputedDef[]) {
    for (const [key, c] of this.computed) {
      if (!c.defined) continue;
      this.computed.delete(key);
      this.byKey.delete(key);
      this.entries.splice(this.entries.indexOf(c.info), 1);
    }
    for (const d of defs) {
      const name = d.name.startsWith("/") ? d.name : `/${d.name}`;
      if (this.byKey.has(name)) continue;
      const c = new ComputedEntry(this, name, name, d.formula, d.unit || undefined, true);
      this.computed.set(name, c);
      this.byKey.set(name, c.info);
      this.entries.push(c.info);
    }
    this.definedKey = defs.length ? JSON.stringify(defs) : "";
  }

  /** This log with other dashboard-defined computed entries: a new LogData sharing the bytes and decoded series. */
  withDefinitions(defs: ComputedDef[]): LogData {
    const next = new LogData(this.name, this.buffer, this.index, this.sizeBytes);
    if (this.merge) next.merge = this.merge;
    if (this.zero !== undefined) next.zero = this.zero;
    for (const [k, v] of this.timesCache) if (!this.computedKey(k)) next.timesCache.set(k, v);
    for (const [k, v] of this.numberCache) if (!this.computedKey(k)) next.numberCache.set(k, v);
    for (const [k, v] of this.textCache) if (!this.computedKey(k)) next.textCache.set(k, v);
    next.define(defs);
    return next;
  }

  private computedKey(id: string) {
    const key = splitId(id)[0];
    return this.computed.has(this.byKey.get(key)?.key ?? key);
  }

  /** The computed entry an id belongs to (through any alias), if any. */
  computedOf(id: string): ComputedEntry | undefined {
    const e = this.byKey.get(splitId(id)[0]);
    return e ? this.computed.get(e.key) : undefined;
  }

  /** Series decoded by an earlier snapshot of the same growing log: only records past their end are decoded. */
  private seeds: { times: Map<string, Float64Array>; numbers: Map<string, NumberSeries>; texts: Map<string, TextSeries> } | null = null;

  /**
   * Reuses `prev`'s decoded series (a live log's previous snapshot): as they are for entries that have not
   * grown, and as the start of the series for entries that have, so a refresh decodes only the new records.
   */
  adoptCaches(prev: LogData) {
    const state = (id: string) => {
      if (prev.computedKey(id) || this.computedKey(id)) return "other";
      const key = splitId(id)[0];
      const a = prev.byKey.get(key),
        b = this.byKey.get(key);
      if (!a || !b || b.count < a.count) return "other";
      // Same records so far (a live log only appends): the last one prev knew is still where it was.
      if (a.count && a.records[a.count - 1] !== b.records[a.count - 1]) return "other";
      return a.count === b.count ? "same" : "grown";
    };
    const seeds = { times: new Map<string, Float64Array>(), numbers: new Map<string, NumberSeries>(), texts: new Map<string, TextSeries>() };
    for (const [k, v] of prev.timesCache) {
      const st = state(k);
      if (st === "same") this.timesCache.set(k, v);
      else if (st === "grown") seeds.times.set(k, v);
    }
    for (const [k, v] of prev.numberCache) {
      const st = state(k);
      if (st === "same") this.numberCache.set(k, v);
      else if (st === "grown" && v) seeds.numbers.set(k, v);
    }
    for (const [k, v] of prev.textCache) {
      const st = state(k);
      if (st === "same") this.textCache.set(k, v);
      else if (st === "grown" && v) seeds.texts.set(k, v);
    }
    this.seeds = seeds;
  }

  get duration() {
    return Math.max(0, this.end - this.start);
  }

  entry(key: string) {
    return this.byKey.get(key);
  }

  layout(type: string): StructLayout | null {
    const base = type.replace(/^struct:/, "").replace(/\[\]$/, "");
    return this.compile(base);
  }

  /** Fields and elements under an entry, as signals (struct leaves; elements of short numeric arrays). */
  children(key: string): Signal[] {
    const e = this.byKey.get(key);
    if (!e) return [];
    if (isDecodedType(e.type)) {
      const own = this.decodedChildren(e);
      return key === e.key ? own : own.map((c) => ({ ...c, id: `${key}#${c.name}` }));
    }
    const kind = kindOf(e.type);
    const computed = this.computed.get(e.key);
    if (computed) return computed.fieldPaths.map((path) => ({ id: `${key}#${path}`, name: path, kind: "number", type: "field", count: e.count }));
    if (kind === "struct") {
      const layout = this.layout(e.type);
      return (layout?.leaves ?? []).map((l) => ({ id: `${key}#${l.path}`, name: l.path, kind: l.numeric ? "number" : "string", type: "field", count: e.count }));
    }
    if (kind === "numberArray" || kind === "booleanArray" || kind === "structArray") {
      const longest = this.longestArray(e);
      const out: Signal[] = [{ id: `${key}#length`, name: "length", kind: "number", type: "length", count: e.count }];
      const layout = kind === "structArray" ? this.layout(e.type) : null;
      for (let i = 0; i < Math.min(longest, 64); i++) {
        if (layout) for (const l of layout.leaves) out.push({ id: `${key}#${i}/${l.path}`, name: `${i}/${l.path}`, kind: l.numeric ? "number" : "string", type: "field", count: e.count });
        else out.push({ id: `${key}#${i}`, name: String(i), kind: kind === "booleanArray" ? "boolean" : "number", type: "element", count: e.count });
      }
      return out;
    }
    return [];
  }

  /** A decoded entry's child fields: every leaf any record has (records are sampled on very long entries). */
  private decodedChildren(e: EntryInfo): Signal[] {
    const cached = this.childCache.get(e.key);
    if (cached) return cached;
    const leaves = new Map<string, LeafKind>();
    const step = Math.max(1, Math.floor(e.count / 4096));
    for (let i = 0; i < e.count; i += step) collectLeaves(this.structured(e.key, i), "", true, leaves, 4096);
    if (e.count > 1 && (e.count - 1) % step) collectLeaves(this.structured(e.key, e.count - 1), "", true, leaves, 4096);
    // An array that is empty in some records and holds values in others is one array field (AdvantageScope keeps
    // the field's array type), not also a length.
    const isArray = (path: string) => /Array$/.test(leaves.get(path) ?? "");
    const out = [...leaves].filter(([path]) => !(path.endsWith("/length") && isArray(path.slice(0, -7)))).map(([path, kind]) => ({ id: `${e.key}#${path}`, name: path, kind, type: LEAF_TYPE[kind], count: e.count }));
    this.childCache.set(e.key, out);
    return out;
  }

  /** Record `i` of a decoded entry as an object: JSON parsed, MessagePack/protobuf/photonstruct decoded. */
  structured(key: string, i: number): unknown {
    const e = this.byKey.get(key);
    if (!e) return undefined;
    const all = this.decodedCache.get(key);
    if (all && i in all) return all[i];
    let value: unknown = this.decode(key, i);
    if (e.type === "json" && typeof value === "string") {
      try {
        value = JSON.parse(value);
      } catch {
        value = null;
      }
    }
    // A few entries' worth of decoded records, so building several child series doesn't decode each again.
    let cache = all;
    if (!cache) {
      if (this.decodedCache.size >= 4) this.decodedCache.delete(this.decodedCache.keys().next().value!);
      cache = new Array(e.count);
      this.decodedCache.set(key, cache);
    }
    cache[i] = value;
    return value;
  }

  private longestArray(e: EntryInfo) {
    const width = NUMERIC_ARRAYS[e.type] ?? this.layout(e.type)?.size ?? 0;
    if (!width) return 0;
    let longest = 0;
    const step = Math.max(1, Math.floor(e.count / 256));
    for (let i = 0; i < e.count; i += step) longest = Math.max(longest, readHeader(this.bytes, e.records[i]).size / width);
    return Math.floor(longest);
  }

  signal(id: string): Signal | undefined {
    const [key, path] = splitId(id);
    const e = this.byKey.get(key);
    if (!e) return undefined;
    if (path === undefined) return { id, name: e.name, kind: kindOf(e.type), type: viewType(e.type), count: e.count };
    return this.children(key).find((c) => c.id === id);
  }

  /** Record timestamps of an entry, seconds. */
  times(key: string): Float64Array {
    let t = this.timesCache.get(key);
    if (t) return t;
    const e = this.byKey.get(key);
    const computed = e && this.computed.get(e.key);
    if (computed) {
      t = computed.series().t;
      this.timesCache.set(key, t);
      return t;
    }
    t = new Float64Array(e?.count ?? 0);
    const seed = this.seeds?.times.get(key);
    const from = seed && seed.length <= t.length ? seed.length : 0;
    if (from) t.set(seed!);
    if (e) for (let i = from; i < e.count; i++) t[i] = readTime(this.bytes, e.records[i]);
    this.timesCache.set(key, t);
    return t;
  }

  /** Index of the last record at or before `time`, or -1. */
  indexAt(key: string, time: number): number {
    const t = this.times(key);
    let lo = 0,
      hi = t.length - 1,
      found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (t[mid] <= time) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found;
  }

  /** Decodes record `i` of an entry into a plain value. */
  decode(key: string, i: number): StructValue | Uint8Array | undefined {
    const e = this.byKey.get(key);
    if (!e) return undefined;
    const computed = this.computed.get(e.key);
    if (computed) return computed.value(i) as StructValue | undefined;
    if (i < 0 || i >= e.count) return undefined;
    const { payload, size } = readHeader(this.bytes, e.records[i]);
    return this.decodePayload(e.type, payload, size);
  }

  private decodePayload(type: string, at: number, size: number): StructValue | Uint8Array | undefined {
    const v = this.view,
      b = this.bytes;
    switch (type) {
      case "double":
        return size >= 8 ? v.getFloat64(at, true) : undefined;
      case "float":
        return size >= 4 ? v.getFloat32(at, true) : undefined;
      case "int64":
        return size >= 8 ? Number(v.getBigInt64(at, true)) : undefined;
      case "boolean":
        return size >= 1 ? b[at] !== 0 : undefined;
      case "string":
      case "json":
        return DECODER.decode(b.subarray(at, at + size));
      case "double[]":
        return Array.from({ length: Math.floor(size / 8) }, (_, i) => v.getFloat64(at + i * 8, true));
      case "float[]":
        return Array.from({ length: Math.floor(size / 4) }, (_, i) => v.getFloat32(at + i * 4, true));
      case "int64[]":
        return Array.from({ length: Math.floor(size / 8) }, (_, i) => Number(v.getBigInt64(at + i * 8, true)));
      case "boolean[]":
        return Array.from({ length: size }, (_, i) => b[at + i] !== 0);
      case "string[]": {
        const out: string[] = [];
        if (size < 4) return out;
        const n = v.getUint32(at, true);
        let p = at + 4;
        for (let i = 0; i < n && p + 4 <= at + size; i++) {
          const len = v.getUint32(p, true);
          out.push(DECODER.decode(b.subarray(p + 4, p + 4 + len)));
          p += 4 + len;
        }
        return out;
      }
    }
    if (type === "msgpack" || type.startsWith("proto:") || type.startsWith("photonstruct:")) {
      const bytes = b.subarray(at, at + size);
      try {
        if (type === "msgpack") return decodeMsgpack(bytes) as StructValue;
        if (type.startsWith("proto:")) {
          if (type === "proto:FileDescriptorProto") return b.slice(at, at + size);
          return this.proto.decode(type.slice(6), bytes) as StructValue;
        }
        return this.photon.decode(type.slice(13), bytes) as StructValue;
      } catch {
        return b.slice(at, at + size);
      }
    }
    if (type.startsWith("struct:")) {
      const layout = this.layout(type);
      if (!layout || layout.size === 0) return b.slice(at, at + size);
      if (type.endsWith("[]")) {
        const n = Math.floor(size / layout.size);
        return Array.from({ length: n }, (_, i) => layout.read(v, b, at + i * layout.size));
      }
      return size >= layout.size ? layout.read(v, b, at) : undefined;
    }
    return b.slice(at, at + size);
  }

  /** The value of an entry (or field) at `time`: its last record at or before it. */
  valueAt(id: string, time: number): StructValue | Uint8Array | undefined {
    const [key, path] = splitId(id);
    const i = this.indexAt(key, time);
    if (i < 0) return undefined;
    const e = this.byKey.get(key)!;
    if (path !== undefined && isDecodedType(e.type)) return walkPath(this.structured(key, i), path.split("/")) as StructValue | Uint8Array | undefined;
    const value = this.decode(key, i);
    if (path === undefined) return value;
    if (path === "length") return Array.isArray(value) ? value.length : undefined;
    let cur: unknown = value;
    for (const part of path.split("/")) {
      if (cur === null || typeof cur !== "object") return undefined;
      cur = (cur as Record<string, unknown>)[part];
    }
    return cur as StructValue | undefined;
  }

  /** A numeric series for graphing: numbers, booleans (0/1), struct fields, array elements and lengths. */
  numbers(id: string): NumberSeries | null {
    if (this.numberCache.has(id)) return this.numberCache.get(id)!;
    const result = this.buildNumbers(id);
    this.numberCache.set(id, result);
    return result;
  }

  private buildNumbers(id: string): NumberSeries | null {
    const [key, path] = splitId(id);
    const e = this.byKey.get(key);
    if (!e) return null;
    const computed = this.computed.get(e.key);
    if (computed) return computed.numbers(path);
    const t = this.times(key);
    const n = e.count;
    const v = new Float64Array(n);
    const seed = this.seeds?.numbers.get(id);
    const from = seed && seed.v.length <= n ? seed.v.length : 0;
    if (from) v.set(seed!.v);
    const b = this.bytes,
      view = this.view,
      rec = e.records;
    const kind = kindOf(e.type);
    if (path !== undefined && isDecodedType(e.type)) {
      const leaf = this.children(key).find((c) => c.id === id);
      if (!leaf || (leaf.kind !== "number" && leaf.kind !== "boolean")) return null;
      const parts = path.split("/");
      for (let i = from; i < n; i++) {
        const x = walkPath(this.structured(key, i), parts);
        v[i] = typeof x === "number" ? x : typeof x === "boolean" ? (x ? 1 : 0) : NaN;
      }
      return { t, v };
    }
    if (path === undefined) {
      if (kind !== "number" && kind !== "boolean") return null;
      for (let i = from; i < n; i++) {
        const { payload, size } = readHeader(b, rec[i]);
        switch (e.type) {
          case "double":
            v[i] = size >= 8 ? view.getFloat64(payload, true) : NaN;
            break;
          case "float":
            v[i] = size >= 4 ? view.getFloat32(payload, true) : NaN;
            break;
          case "int64":
            v[i] = size >= 8 ? Number(view.getBigInt64(payload, true)) : NaN;
            break;
          default:
            v[i] = size >= 1 ? (b[payload] !== 0 ? 1 : 0) : NaN;
        }
      }
      return { t, v };
    }
    if (path === "length") {
      const width = NUMERIC_ARRAYS[e.type] ?? this.layout(e.type)?.size ?? 0;
      for (let i = from; i < n; i++) {
        const { payload, size } = readHeader(b, rec[i]);
        v[i] = e.type === "string[]" ? (size >= 4 ? view.getUint32(payload, true) : 0) : width ? Math.floor(size / width) : NaN;
      }
      return { t, v };
    }
    if (kind === "struct" || kind === "structArray") {
      const layout = this.layout(e.type);
      if (!layout) return null;
      let element = 0,
        leafPath = path;
      if (kind === "structArray") {
        const slash = path.indexOf("/");
        element = Number(path.slice(0, slash));
        leafPath = path.slice(slash + 1);
      }
      const leaf = layout.leaves.find((l) => l.path === leafPath);
      if (!leaf || !leaf.numeric) return null;
      const offset = element * layout.size;
      for (let i = from; i < n; i++) {
        const { payload, size } = readHeader(b, rec[i]);
        if (offset + layout.size > size) v[i] = NaN;
        else {
          const x = leaf.read(view, b, payload + offset);
          v[i] = typeof x === "boolean" ? (x ? 1 : 0) : typeof x === "number" ? x : NaN;
        }
      }
      return { t, v };
    }
    const width = NUMERIC_ARRAYS[e.type];
    const element = Number(path);
    if (!width || !Number.isInteger(element)) return null;
    for (let i = from; i < n; i++) {
      const { payload, size } = readHeader(b, rec[i]);
      const at = payload + element * width;
      if ((element + 1) * width > size) v[i] = NaN;
      else if (e.type === "double[]") v[i] = view.getFloat64(at, true);
      else if (e.type === "float[]") v[i] = view.getFloat32(at, true);
      else if (e.type === "int64[]") v[i] = Number(view.getBigInt64(at, true));
      else v[i] = b[at] !== 0 ? 1 : 0;
    }
    return { t, v };
  }

  /** A text series (strings, enums, anything shown as text in a discrete strip, table or console). */
  texts(id: string): TextSeries | null {
    if (this.textCache.has(id)) return this.textCache.get(id)!;
    const [key] = splitId(id);
    const e = this.byKey.get(key);
    let result: TextSeries | null = null;
    if (e) {
      const t = this.times(key);
      const v: string[] = new Array(e.count);
      const seed = this.seeds?.texts.get(id);
      const from = seed && seed.v.length <= e.count ? seed.v.length : 0;
      for (let i = 0; i < from; i++) v[i] = seed!.v[i];
      for (let i = from; i < e.count; i++) v[i] = formatValue(id === key ? this.decode(key, i) : this.valueAt(id, t[i]));
      result = { t, v };
    }
    this.textCache.set(id, result);
    return result;
  }
}

export function formatValue(value: unknown, digits = 4): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "number") {
    if (Number.isInteger(value)) return String(value);
    const text = value.toFixed(digits).replace(/\.?0+$/, "");
    // A tiny negative rounds to "-0"; show it as 0.
    return text === "-0" || text === "" ? "0" : text;
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return `${value.length} bytes`;
  if (Array.isArray(value)) return `[${value.map((x) => formatValue(x, digits)).join(", ")}]`;
  if (typeof value === "object")
    return `{${Object.entries(value as Record<string, unknown>)
      .map(([k, x]) => `${k}: ${formatValue(x, digits)}`)
      .join(", ")}}`;
  return String(value);
}

/** Min/max per bucket for drawing a series across `buckets` pixels between t0 and t1. Returns, for each bucket
 * with data, [first, min, max, last] so lines stay continuous and spikes survive. */
export function decimate(s: NumberSeries, t0: number, t1: number, buckets: number) {
  const out: { x: number; first: number; min: number; max: number; last: number }[] = [];
  const t = s.t,
    v = s.v,
    n = t.length;
  if (!n || t1 <= t0) return { points: out, before: NaN };
  let lo = 0,
    hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (t[mid] < t0) lo = mid + 1;
    else hi = mid;
  }
  const before = lo > 0 ? v[lo - 1] : NaN;
  const width = (t1 - t0) / buckets;
  let i = lo;
  while (i < n && t[i] <= t1) {
    const bucket = Math.floor((t[i] - t0) / width);
    const bucketEnd = t0 + (bucket + 1) * width;
    let first = v[i],
      min = first,
      max = first,
      last = first;
    const x = t[i];
    i++;
    while (i < n && t[i] < bucketEnd && t[i] <= t1) {
      const y = v[i++];
      if (y < min) min = y;
      if (y > max) max = y;
      last = y;
    }
    out.push({ x, first, min, max, last });
  }
  // One point past the window keeps the line running to the edge.
  if (i < n) out.push({ x: t[i], first: v[i], min: v[i], max: v[i], last: v[i] });
  return { points: out, before };
}

export interface RangeStats {
  count: number;
  min: number;
  max: number;
  mean: number;
  stdev: number;
  /** Time-weighted mean. */
  integralMean: number;
  first: number;
  last: number;
}

export function rangeStats(s: NumberSeries, t0: number, t1: number): RangeStats | null {
  const { t, v } = s;
  let count = 0,
    sum = 0,
    sq = 0,
    min = Infinity,
    max = -Infinity,
    first = NaN,
    last = NaN,
    area = 0,
    covered = 0;
  for (let i = 0; i < t.length; i++) {
    if (t[i] < t0) continue;
    if (t[i] > t1) break;
    const y = v[i];
    if (!Number.isFinite(y)) continue;
    if (!count) first = y;
    last = y;
    count++;
    sum += y;
    sq += y * y;
    if (y < min) min = y;
    if (y > max) max = y;
    const next = Math.min(i + 1 < t.length ? t[i + 1] : t1, t1);
    area += y * (next - t[i]);
    covered += next - t[i];
  }
  if (!count) return null;
  const mean = sum / count;
  return { count, min, max, mean, stdev: Math.sqrt(Math.max(0, sq / count - mean * mean)), integralMean: covered > 0 ? area / covered : mean, first, last };
}
