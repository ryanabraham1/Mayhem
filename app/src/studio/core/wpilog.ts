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

/** One entry's record offsets while indexing: grown by doubling, trimmed when the pass ends. */
interface Building {
  info: Omit<EntryInfo, "records" | "count">;
  records: Uint32Array;
  length: number;
  /** A `/.schema/struct:` entry, whose payload is kept as schema text. */
  schema: boolean;
}

/** Little-endian unsigned integer of 1–8 bytes at `p`. Exact up to 2^53, which covers every id, size and
 * microsecond timestamp a log holds. */
function readUint(bytes: Uint8Array, p: number, len: number): number {
  switch (len) {
    case 1:
      return bytes[p];
    case 2:
      return bytes[p] | (bytes[p + 1] << 8);
    case 3:
      return bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16);
    case 4:
      return (bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16)) + bytes[p + 3] * 0x1000000;
  }
  let v = 0;
  for (let i = len - 1; i >= 0; i--) v = v * 256 + bytes[p + i];
  return v;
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
  const p = at + 1;
  const id = readUint(bytes, p, idLen);
  const size = readUint(bytes, p + idLen, sizeLen);
  const time = readUint(bytes, p + idLen + sizeLen, timeLen);
  return { id, payload: p + idLen + sizeLen + timeLen, size, time: time / 1e6 };
}

/** Timestamp only (seconds) of the record header at `at`: the hot path for building time columns. */
export function readTime(bytes: Uint8Array, at: number): number {
  const flags = bytes[at];
  const p = at + 1 + (flags & 3) + 1 + (((flags >> 2) & 3) + 1);
  return readUint(bytes, p, ((flags >> 4) & 7) + 1) / 1e6;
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

  const byKey = new Map<string, Building>();
  const byName = new Map<string, string>(); // name -> type of the first entry with that name
  const active: (Building | undefined)[] = [];
  const schemas: Record<string, string> = {};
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
    const id = readUint(bytes, at + 1, idLen);
    const size = readUint(bytes, at + 1 + idLen, sizeLen);
    const p = headerEnd;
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
            building = { info: { key, name, type, metadata }, records: new Uint32Array(64), length: 0, schema: type === "structschema" && STRUCT_SCHEMA_RE.test(name) };
            byKey.set(key, building);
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
    // Times stay in microseconds until the pass ends; only data records' times are read.
    const time = readUint(bytes, p - timeLen, timeLen);
    if (time < start) start = time;
    if (time > end) end = time;
    if (building.length === building.records.length) {
      const grown = new Uint32Array(building.records.length * 2);
      grown.set(building.records);
      building.records = grown;
    }
    building.records[building.length++] = recordStart;
    if (building.schema) schemas[STRUCT_SCHEMA_RE.exec(building.info.name)![1]] = DECODER.decode(bytes.subarray(p, payloadEnd));
  }
  if (start === Infinity) start = end = 0;
  else {
    start /= 1e6;
    end /= 1e6;
  }
  const entries: EntryInfo[] = [];
  for (const b of byKey.values()) {
    const records = b.records.slice(0, b.length);
    entries.push({ ...b.info, records, count: records.length });
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { entries, schemas, header, start, end, ...(truncated ? { truncated } : {}) };
}
