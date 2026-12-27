/** "Export data", as AdvantageScope's File > Export Data… does (src/hub/exportWorker.ts): the open log, or part
 * of it, as CSV (one row per time, or one row per value), WPILOG, or MCAP for Foxglove.
 *
 * Options match AdvantageScope's: timestamps from every change, a fixed period, or AdvantageKit's loop cycles;
 * a comma-separated prefix filter compared part by part (`Drive` matches `/Drive/LeftPosition`, `DS:enabled`
 * matches itself, `Drive/Left` does not match `/Drive/LeftPosition`); original fields only, or also the
 * generated ones (struct fields, array elements). Studio adds a time range (the whole log, what the graphs show, or the selection).
 * Values are written the way AdvantageScope writes them, so its exports and Studio's open in either app. */
import { indexWPILog, readHeader, type EntryInfo } from "./wpilog.ts";
import { kindOf, LogData, SCHEMA_RE, splitId, type Kind } from "./source.ts";
import { WPILogWriter } from "./logwriter.ts";
import { encodeValue } from "./live.ts";

export type ExportFormat = "csv-table" | "csv-list" | "wpilog" | "mcap";
export type SamplingMode = "changes" | "fixed" | "akit";

export interface ExportOptions {
  format: ExportFormat;
  sampling: SamplingMode;
  /** Fixed period, milliseconds. */
  periodMs: number;
  /** Comma-separated prefixes; blank for every field. */
  prefixes: string;
  includeGenerated: boolean;
  /** Only data in this span (seconds, the log's own clock); the value in effect at its start is included. */
  range?: [number, number];
}

export const DEFAULT_EXPORT: ExportOptions = { format: "csv-table", sampling: "changes", periodMs: 20, prefixes: "", includeGenerated: true };

export const FORMAT_EXT: Record<ExportFormat, string> = { "csv-table": "csv", "csv-list": "csv", wpilog: "wpilog", mcap: "mcap" };

/** AdvantageKit's loop-cycle timestamps (AdvantageScope's AKIT_TIMESTAMP_KEYS). */
const AKIT_TIMESTAMP_KEYS = ["/Timestamp", "NT:/AdvantageKit/Timestamp", "/AdvantageKit/Timestamp"];

/** A field to export: an entry as logged, or a generated one (a struct field or array element). */
interface Field {
  name: string;
  /** The LogData id: entry key, or `key#path`. */
  id: string;
  entry: EntryInfo;
  generated: boolean;
  kind: Kind;
}

/** AdvantageScope's splitLogKey: parts separated by "/" or ":". */
const parts = (key: string) => key.split(/\/|:/).filter(Boolean);

/** AdvantageScope's filterFieldByPrefixes: every part of a prefix equals (any case) the field's part there. */
export function matchesPrefixes(name: string, prefixes: string): boolean {
  const list = prefixes.split(",").map((p) => parts(p.trim()));
  if (list.every((p) => !p.length)) return true;
  const f = parts(name).map((x) => x.toLowerCase());
  return list.some((p) => p.length > 0 && p.length <= f.length && p.every((x, i) => f[i] === x.toLowerCase()));
}

export function exportFields(log: LogData, opts: Pick<ExportOptions, "prefixes" | "includeGenerated">): Field[] {
  const out: Field[] = [];
  const entries = [...log.entries].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  for (const e of entries) {
    if (!e.count) continue;
    if (matchesPrefixes(e.name, opts.prefixes)) out.push({ name: e.name, id: e.key, entry: e, generated: false, kind: kindOf(e.type) });
    if (!opts.includeGenerated) continue;
    for (const c of log.children(e.key)) {
      const name = `${e.name}/${splitId(c.id)[1]}`;
      if (matchesPrefixes(name, opts.prefixes)) out.push({ name, id: c.id, entry: e, generated: true, kind: c.kind });
    }
  }
  return out;
}

/** Sample times for "fixed" and "akit"; undefined for "changes". */
function sampleTimes(log: LogData, opts: ExportOptions): Float64Array | undefined {
  const [t0, t1] = opts.range ?? [log.start, log.end];
  if (opts.sampling === "fixed") {
    const step = Math.max(0.001, opts.periodMs / 1000);
    const n = Math.floor((t1 - t0) / step + 1e-9) + 1;
    if (n > 50_000_000) throw new Error("That period gives too many rows. Choose a longer period or a shorter range.");
    return Float64Array.from({ length: n }, (_, i) => Math.round((t0 + i * step) * 1e6) / 1e6);
  }
  if (opts.sampling === "akit") {
    const key = AKIT_TIMESTAMP_KEYS.find((k) => log.entry(k));
    if (!key) throw new Error("This log has no AdvantageKit /Timestamp field, so it has no loop cycles to export by. Choose All changes or Fixed period.");
    return log.times(log.entry(key)!.key).filter((t) => t >= t0 && t <= t1);
  }
  return undefined;
}

/** Index of the last time ≤ t, searching forward from `from`. */
function advance(times: Float64Array, t: number, from: number) {
  let i = from;
  while (i + 1 < times.length && times[i + 1] <= t) i++;
  return i < times.length && times[i] <= t ? i : -1;
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("-");
const time = (t: number) => String(Math.round(t * 1e6) / 1e6);

/** AdvantageScope's getLogValueText, with commas turned to semicolons as its CSV export does. */
function csvText(log: LogData, f: Field, i: number): string {
  if (i < 0) return "null";
  let value: unknown;
  if (f.generated) value = log.valueAt(f.id, log.times(f.entry.key)[i]);
  else if (f.kind === "struct" || f.kind === "structArray" || f.kind === "raw") {
    const h = readHeader(log.bytes, f.entry.records[i]);
    const b = log.bytes.subarray(h.payload, h.payload + h.size);
    return b.length ? hex(b) : "(empty)";
  } else value = log.decode(f.entry.key, i);
  let text: string;
  if (value === undefined || value === null) text = "null";
  else if (value instanceof Uint8Array) text = value.length ? hex(value) : "(empty)";
  else if (Array.isArray(value)) text = `[${value.map((x) => JSON.stringify(x)).join(", ")}]`;
  else text = JSON.stringify(value);
  return text.replaceAll(",", ";");
}

/** Records of a field to write: each record's index, at its own time or a sample time. */
function* samples(log: LogData, f: Field, at: Float64Array | undefined, range: [number, number]): Generator<[number, number]> {
  const times = log.times(f.entry.key);
  if (at) {
    let i = -1;
    for (const t of at) {
      i = advance(times, t, Math.max(0, i));
      if (i >= 0) yield [t, i];
    }
    return;
  }
  const [t0, t1] = range;
  let i = advance(times, t0, 0);
  // The value in effect when the range starts, at its start.
  if (i >= 0 && times[i] < t0) {
    yield [t0, i];
    i++;
  } else i = Math.max(0, i);
  for (; i < times.length && times[i] <= t1; i++) if (times[i] >= t0) yield [times[i], i];
}

function csvTable(log: LogData, fields: Field[], at: Float64Array | undefined, range: [number, number]): string {
  let rows = at;
  if (!rows) {
    const set = new Set<number>();
    for (const f of fields) for (const [t] of samples(log, f, undefined, range)) set.add(t);
    rows = Float64Array.from(set).sort();
  }
  const out: string[] = [["Timestamp", ...fields.map((f) => f.name)].join(",")];
  const cursor = fields.map(() => -1);
  const cache = fields.map(() => ({ i: -2, text: "null" }));
  const times = fields.map((f) => log.times(f.entry.key));
  for (const t of rows) {
    const row = [time(t)];
    fields.forEach((f, k) => {
      cursor[k] = advance(times[k], t, Math.max(0, cursor[k]));
      const c = cache[k];
      if (c.i !== cursor[k]) {
        c.i = cursor[k];
        c.text = csvText(log, f, cursor[k]);
      }
      row.push(c.text);
    });
    out.push(row.join(","));
  }
  return out.join("\n");
}

function csvList(log: LogData, fields: Field[], at: Float64Array | undefined, range: [number, number]): string {
  const rows: [number, number, string][] = [];
  fields.forEach((f, k) => {
    for (const [t, i] of samples(log, f, at, range)) rows.push([t, k, csvText(log, f, i)]);
  });
  // By time; fields in their sorted order at the same time.
  rows.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return ["Timestamp,Key,Value", ...rows.map(([t, k, v]) => `${time(t)},${fields[k].name},${v}`)].join("\n");
}

const withExporter = (metadata: string) => {
  if (!metadata) return JSON.stringify({ exporter: "Mayhem Studio" });
  try {
    const parsed = JSON.parse(metadata);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return JSON.stringify({ ...parsed, exporter: "Mayhem Studio" });
  } catch {
    /* metadata that isn't JSON stays as it was */
  }
  return metadata;
};

function wpilog(log: LogData, fields: Field[], at: Float64Array | undefined, range: [number, number]): Uint8Array {
  const w = new WPILogWriter("Mayhem Studio export", 1 << 20);
  // Struct schemas always come along (AdvantageScope's alwaysIncludeSchemas), so structs stay readable.
  const used = new Set(fields.filter((f) => !f.generated && f.entry.type.startsWith("struct:")).map((f) => f.entry.type.replace(/^struct:/, "").replace(/\[\]$/, "")));
  const schemaNames = new Set<string>();
  const addSchema = (name: string) => {
    if (schemaNames.has(name)) return;
    schemaNames.add(name);
    const text = log.schemas[name];
    if (text === undefined) return;
    // Nested structs need their schemas too.
    for (const m of text.matchAll(/(?:^|;)\s*(?:(?:enum\s*)?\{[^}]*\}\s*)?(\w+)\s+\w+/g)) if (log.schemas[m[1]] !== undefined) addSchema(m[1]);
    w.string(w.entry(`/.schema/struct:${name}`, "structschema"), Math.max(0, range[0]) * 1e6, text, false);
  };
  used.forEach(addSchema);
  // So do the protobuf descriptors and photonstruct schemas, when any value needs them.
  for (const kind of ["proto:", "photonstruct:"]) {
    if (!fields.some((f) => !f.generated && f.entry.type.startsWith(kind))) continue;
    for (const e of log.index.entries) {
      const schema = SCHEMA_RE.exec(e.name)?.[1];
      if (!schema?.startsWith(kind) || schemaNames.has(schema)) continue;
      schemaNames.add(schema);
      const out = w.entry(`/.schema/${schema}`, e.type);
      for (let i = 0; i < e.count; i++) {
        const h = readHeader(log.bytes, e.records[i]);
        w.bytes(out, Math.max(0, range[0]) * 1e6, log.bytes.subarray(h.payload, h.payload + h.size), false);
      }
    }
  }
  for (const f of fields) {
    if (f.generated) {
      const type = f.kind === "boolean" ? "boolean" : f.kind === "number" ? "double" : "string";
      const e = w.entry(f.name, type, JSON.stringify({ exporter: "Mayhem Studio" }));
      for (const [t, i] of samples(log, f, at, range)) {
        const v = log.valueAt(f.id, log.times(f.entry.key)[i]);
        const payload = type === "string" ? encodeValue("string", typeof v === "string" ? v : JSON.stringify(v ?? null)) : encodeValue(type, type === "boolean" ? !!v : typeof v === "number" ? v : typeof v === "boolean" ? Number(v) : NaN);
        if (payload) w.bytes(e, t * 1e6, payload, false);
      }
    } else {
      const e = w.entry(f.name, f.entry.type, withExporter(f.entry.metadata));
      for (const [t, i] of samples(log, f, at, range)) {
        const h = readHeader(log.bytes, f.entry.records[i]);
        w.bytes(e, t * 1e6, log.bytes.subarray(h.payload, h.payload + h.size), false);
      }
    }
  }
  return new Uint8Array(w.finish());
}

/** A minimal MCAP writer (https://mcap.dev/spec): header, JSON schemas and channels, messages in time order,
 * data end and footer, without chunks or a summary section (every MCAP reader scans such files). */
class McapWriter {
  private chunks: Uint8Array[] = [];
  private size = 0;
  private enc = new TextEncoder();
  constructor() {
    this.raw(Uint8Array.of(0x89, 0x4d, 0x43, 0x41, 0x50, 0x30, 0x0d, 0x0a));
  }
  private raw(b: Uint8Array) {
    this.chunks.push(b);
    this.size += b.length;
  }
  private str(s: string) {
    const b = this.enc.encode(s);
    const out = new Uint8Array(4 + b.length);
    new DataView(out.buffer).setUint32(0, b.length, true);
    out.set(b, 4);
    return out;
  }
  private record(op: number, parts: Uint8Array[]) {
    const len = parts.reduce((n, p) => n + p.length, 0);
    const head = new Uint8Array(9);
    head[0] = op;
    new DataView(head.buffer).setBigUint64(1, BigInt(len), true);
    this.raw(head);
    for (const p of parts) this.raw(p);
  }
  private u16(n: number) {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, n, true);
    return b;
  }
  header(library: string) {
    this.record(0x01, [this.str(""), this.str(library)]);
  }
  schema(id: number, name: string, data: string) {
    const d = this.enc.encode(data);
    const len = new Uint8Array(4);
    new DataView(len.buffer).setUint32(0, d.length, true);
    this.record(0x03, [this.u16(id), this.str(name), this.str("jsonschema"), len, d]);
  }
  channel(id: number, schema: number, topic: string) {
    this.record(0x04, [this.u16(id), this.u16(schema), this.str(topic), this.str("json"), new Uint8Array(4)]);
  }
  message(channel: number, sequence: number, t: number, data: Uint8Array) {
    const head = new Uint8Array(2 + 4 + 8 + 8);
    const v = new DataView(head.buffer);
    v.setUint16(0, channel, true);
    v.setUint32(2, sequence >>> 0, true);
    const ns = BigInt(Math.max(0, Math.round(t * 1e9)));
    v.setBigUint64(6, ns, true);
    v.setBigUint64(14, ns, true);
    this.record(0x05, [head, data]);
  }
  finish(): Uint8Array {
    this.record(0x0f, [new Uint8Array(4)]);
    this.record(0x02, [new Uint8Array(8), new Uint8Array(8), new Uint8Array(4)]);
    this.raw(Uint8Array.of(0x89, 0x4d, 0x43, 0x41, 0x50, 0x30, 0x0d, 0x0a));
    const out = new Uint8Array(this.size);
    let at = 0;
    for (const c of this.chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }
}

const MCAP_TYPES: Partial<Record<Kind, [string, object]>> = {
  boolean: ["boolean", { type: "boolean" }],
  number: ["number", { type: "number" }],
  string: ["string", { type: "string" }],
  booleanArray: ["boolean[]", { type: "array", items: { type: "boolean" } }],
  numberArray: ["number[]", { type: "array", items: { type: "number" } }],
  stringArray: ["string[]", { type: "array", items: { type: "string" } }],
};

function mcap(log: LogData, fields: Field[], at: Float64Array | undefined, range: [number, number]): Uint8Array {
  const m = new McapWriter();
  m.header("Mayhem Studio");
  const schemaIds = new Map<Kind, number>();
  Object.entries(MCAP_TYPES).forEach(([kind, [name, type]], i) => {
    schemaIds.set(kind as Kind, i + 1);
    m.schema(i + 1, name, JSON.stringify({ type: "object", properties: { value: type } }));
  });
  // Structs and raw bytes have no JSON schema here (as in AdvantageScope); their generated fields do.
  const usable = fields.filter((f) => schemaIds.has(f.kind));
  const messages: { t: number; c: number; s: number; i: number }[] = [];
  usable.forEach((f, c) => {
    m.channel(c + 1, schemaIds.get(f.kind)!, f.name);
    let s = 0;
    for (const [t, i] of samples(log, f, at, range)) messages.push({ t, c, s: s++, i });
  });
  messages.sort((a, b) => a.t - b.t || a.c - b.c);
  const enc = new TextEncoder();
  for (const msg of messages) {
    const f = usable[msg.c];
    const value = f.generated ? log.valueAt(f.id, log.times(f.entry.key)[msg.i]) : log.decode(f.entry.key, msg.i);
    m.message(msg.c + 1, msg.s, msg.t, enc.encode(JSON.stringify({ value: value ?? null })));
  }
  return m.finish();
}

/** The export as text (CSV) or bytes (WPILOG, MCAP). */
export function exportLog(log: LogData, opts: ExportOptions): string | Uint8Array {
  const range: [number, number] = opts.range ?? [log.start, log.end];
  const fields = exportFields(log, opts);
  if (!fields.length) throw new Error(opts.prefixes.trim() ? `No fields match "${opts.prefixes}".` : "This log has no fields to export.");
  const at = sampleTimes(log, opts);
  switch (opts.format) {
    case "csv-table":
      return csvTable(log, fields, at, range);
    case "csv-list":
      return csvList(log, fields, at, range);
    case "wpilog":
      return wpilog(log, fields, at, range);
    case "mcap":
      return mcap(log, fields, at, range);
  }
}

/** For the log worker: exports a WPILOG buffer (a copy of the open log). */
export function exportBuffer(name: string, buffer: ArrayBuffer, opts: ExportOptions) {
  return exportLog(new LogData(name, buffer, indexWPILog(buffer)), opts);
}
