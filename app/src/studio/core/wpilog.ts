/** WPILOG 1.0 indexer for Studio. One pass over the record headers: for every entry it keeps only where each
 * of its records starts (a Uint32 per record), plus the control data (names, types, metadata, struct schemas).
 * Values are decoded later, one entry at a time, when a view asks for them (see LogData in source.ts).
 * Spec: allwpilib wpiutil/doc/datalog.adoc. */

/** A struct schema's entry, wherever the log put it: `/.schema/struct:Pose2d`, or below `NT:` or `/AdvantageKit`
 * when it was captured from NetworkTables. */
export const STRUCT_SCHEMA_RE = /(?:^|\/)\.schema\/struct:(.+)$/;

export interface EntryInfo {
  /** Unique key: the entry name, or `name␀type` when one name was logged with two types. */
  key: string;
  name: string;
  type: string;
  metadata: string;
  /** Offsets of this entry's record headers in the file, in file order. */
  records: Uint32Array;
  count: number;
}

export interface LogIndex {
  entries: EntryInfo[];
  /** `struct:<name>` schema text by struct name. */
  schemas: Record<string, string>;
  /** Extra header string. */
  header: string;
  /** First and last record timestamp, seconds. */
  start: number;
  end: number;
  /** Set when the file ends mid-record: everything before it is still read. */
  truncated?: string;
  /** List entries with no records too (a live recording's announced signals that have no value yet). */
  keepEmpty?: boolean;
}

const DECODER = new TextDecoder();

class Growable {
  data = new Uint32Array(64);
  length = 0;
  push(v: number) {
    if (this.length === this.data.length) {
      const next = new Uint32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = v;
  }
  done() {
    return this.data.slice(0, this.length);
  }
}

export function isWPILog(bytes: Uint8Array) {
  return bytes.length >= 12 && bytes[0] === 0x57 && bytes[1] === 0x50 && bytes[2] === 0x49 && bytes[3] === 0x4c && bytes[4] === 0x4f && bytes[5] === 0x47;
}

/** Reads one record header at `at`: entry id, payload start and size, timestamp (seconds). */
export function readHeader(bytes: Uint8Array, at: number): { id: number; payload: number; size: number; time: number } {
  const flags = bytes[at];
  const idLen = (flags & 3) + 1,
    sizeLen = ((flags >> 2) & 3) + 1,
    timeLen = ((flags >> 4) & 7) + 1;
  let p = at + 1;
  let id = 0;
  for (let i = 0; i < idLen; i++) id += bytes[p++] * 2 ** (8 * i);
  let size = 0;
  for (let i = 0; i < sizeLen; i++) size += bytes[p++] * 2 ** (8 * i);
  let time = 0;
  for (let i = 0; i < timeLen; i++) time += bytes[p++] * 2 ** (8 * i);
  return { id, payload: p, size, time: time / 1e6 };
}

/** Timestamp only (seconds) of the record header at `at`: the hot path for building time columns. */
export function readTime(bytes: Uint8Array, at: number): number {
  const flags = bytes[at];
  const p = at + 1 + (flags & 3) + 1 + (((flags >> 2) & 3) + 1);
  const timeLen = ((flags >> 4) & 7) + 1;
  let time = 0;
  for (let i = 0; i < timeLen; i++) time += bytes[p + i] * 2 ** (8 * i);
  return time / 1e6;
}

export function indexWPILog(buffer: ArrayBuffer): LogIndex {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (!isWPILog(bytes)) throw new Error("This file is not a WPILOG recording.");
  const version = view.getUint16(6, true);
  if (version !== 0x0100) throw new Error(`Unsupported WPILOG version ${version >> 8}.${version & 0xff}. Studio reads version 1.0.`);
  const headerLength = view.getUint32(8, true);
  if (12 + headerLength > bytes.length) throw new Error("The file's header is cut off.");
  const header = DECODER.decode(bytes.subarray(12, 12 + headerLength));

  interface Building {
    info: Omit<EntryInfo, "records" | "count">;
    records: Growable;
  }
  const byKey = new Map<string, Building>();
  const byName = new Map<string, string>(); // name -> type of the first entry with that name
  const active: (Building | undefined)[] = [];
  const schemas: Record<string, string> = {};
  const schemaEntries = new Set<Building>();
  let start = Infinity,
    end = -Infinity,
    truncated: string | undefined;
  let at = 12 + headerLength;
  const n = bytes.length;

  const string = (p: number, limit: number): [string, number] => {
    if (p + 4 > limit) throw new Error("bad string");
    const len = view.getUint32(p, true);
    if (p + 4 + len > limit) throw new Error("bad string");
    return [DECODER.decode(bytes.subarray(p + 4, p + 4 + len)), p + 4 + len];
  };

  while (at < n) {
    const recordStart = at;
    const flags = bytes[at];
    const idLen = (flags & 3) + 1,
      sizeLen = ((flags >> 2) & 3) + 1,
      timeLen = ((flags >> 4) & 7) + 1;
    const headerEnd = at + 1 + idLen + sizeLen + timeLen;
    if (flags & 0x80 || headerEnd > n) {
      truncated = "The log ends in the middle of a record; everything before it was read.";
      break;
    }
    let p = at + 1;
    let id = 0;
    for (let i = 0; i < idLen; i++) id += bytes[p++] * 2 ** (8 * i);
    let size = 0;
    for (let i = 0; i < sizeLen; i++) size += bytes[p++] * 2 ** (8 * i);
    let time = 0;
    for (let i = 0; i < timeLen; i++) time += bytes[p++] * 2 ** (8 * i);
    const payloadEnd = p + size;
    if (payloadEnd > n) {
      truncated = "The log ends in the middle of a record; everything before it was read.";
      break;
    }
    at = payloadEnd;
    if (id === 0) {
      if (size < 5) continue;
      const control = bytes[p];
      const entry = view.getUint32(p + 1, true);
      try {
        if (control === 0) {
          const [name, a] = string(p + 5, payloadEnd);
          const [type, b] = string(a, payloadEnd);
          const [metadata] = string(b, payloadEnd);
          const firstType = byName.get(name);
          if (firstType === undefined) byName.set(name, type);
          const key = firstType === undefined || firstType === type ? name : `${name}\u0000${type}`;
          let building = byKey.get(key);
          if (!building) {
            building = { info: { key, name, type, metadata }, records: new Growable() };
            byKey.set(key, building);
            if (type === "structschema" && STRUCT_SCHEMA_RE.test(name)) schemaEntries.add(building);
          } else if (metadata) building.info.metadata = metadata;
          active[entry] = building;
        } else if (control === 1) {
          active[entry] = undefined;
        } else if (control === 2) {
          const [metadata] = string(p + 5, payloadEnd);
          const building = active[entry];
          if (building) building.info.metadata = metadata;
        }
      } catch {
        // A malformed control record: its entry is skipped; the rest of the log is unaffected.
      }
      continue;
    }
    const building = active[id];
    if (!building) continue;
    const seconds = time / 1e6;
    if (seconds < start) start = seconds;
    if (seconds > end) end = seconds;
    building.records.push(recordStart);
    if (schemaEntries.has(building)) schemas[STRUCT_SCHEMA_RE.exec(building.info.name)![1]] = DECODER.decode(bytes.subarray(p, payloadEnd));
  }
  if (start === Infinity) start = end = 0;
  const entries: EntryInfo[] = [];
  for (const b of byKey.values()) {
    const records = b.records.done();
    entries.push({ ...b.info, records, count: records.length });
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { entries, schemas, header, start, end, ...(truncated ? { truncated } : {}) };
}
