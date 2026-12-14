/** A log opened in Studio: the file's bytes plus its index. Everything is decoded on demand, one entry at a
 * time, and cached: opening a log costs one pass over the record headers; looking at a signal costs one pass
 * over that signal's records. */
import { readHeader, readTime, type EntryInfo, type LogIndex } from "./wpilog.ts";
import { BUILTIN_SCHEMAS, structCompiler, type StructLayout, type StructValue } from "./struct.ts";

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
  readonly sizeBytes: number;
  private compile: (name: string) => StructLayout | null;
  private timesCache = new Map<string, Float64Array>();
  private numberCache = new Map<string, NumberSeries | null>();
  private textCache = new Map<string, TextSeries | null>();

  constructor(name: string, buffer: ArrayBuffer, index: LogIndex) {
    this.name = name;
    this.bytes = new Uint8Array(buffer);
    this.view = new DataView(buffer);
    this.sizeBytes = buffer.byteLength;
    this.entries = index.entries.filter((e) => e.count > 0 && !e.name.startsWith("/.schema/"));
    for (const e of this.entries) this.byKey.set(e.key, e);
    this.start = index.start;
    this.end = index.end;
    this.header = index.header;
    if (index.truncated) this.truncated = index.truncated;
    this.compile = structCompiler({ ...BUILTIN_SCHEMAS, ...index.schemas });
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
    const kind = kindOf(e.type);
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
    if (path === undefined) return { id, name: e.name, kind: kindOf(e.type), type: e.type, count: e.count };
    return this.children(key).find((c) => c.id === id);
  }

  /** Record timestamps of an entry, seconds. */
  times(key: string): Float64Array {
    let t = this.timesCache.get(key);
    if (t) return t;
    const e = this.byKey.get(key);
    t = new Float64Array(e?.count ?? 0);
    if (e) for (let i = 0; i < e.count; i++) t[i] = readTime(this.bytes, e.records[i]);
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
    if (!e || i < 0 || i >= e.count) return undefined;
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
    const t = this.times(key);
    const n = e.count;
    const v = new Float64Array(n);
    const b = this.bytes,
      view = this.view,
      rec = e.records;
    const kind = kindOf(e.type);
    if (path === undefined) {
      if (kind !== "number" && kind !== "boolean") return null;
      for (let i = 0; i < n; i++) {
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
      for (let i = 0; i < n; i++) {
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
      for (let i = 0; i < n; i++) {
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
    for (let i = 0; i < n; i++) {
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
      for (let i = 0; i < e.count; i++) v[i] = formatValue(id === key ? this.decode(key, i) : this.valueAt(id, t[i]));
      result = { t, v };
    }
    this.textCache.set(id, result);
    return result;
  }
}

export function formatValue(value: unknown, digits = 4): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : value.toFixed(digits).replace(/\.?0+$/, "") || "0";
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
