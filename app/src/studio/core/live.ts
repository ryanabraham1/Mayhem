/** A log that grows while it is being viewed: live NetworkTables values are written as WPILOG records into one
 * growing buffer, with each entry's record offsets kept as they arrive. `snapshot()` hands the views an
 * ordinary LogData over the bytes written so far, so every view works live, and `bytes()` is a valid .wpilog
 * file of the session. */
import { LogData } from "./source.ts";
import { STRUCT_SCHEMA_RE, type EntryInfo, type LogIndex } from "./wpilog.ts";

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();
/** Entry id 4 bytes, payload size 4 bytes, timestamp 8 bytes. */
const FLAGS = 0x03 | (0x03 << 2) | (0x07 << 4);
const HEADER = 1 + 4 + 4 + 8;

interface LiveEntry extends EntryInfo {
  id: number;
}

/** Which recording, and which compaction of it, a snapshot was taken from (see discardBefore). */
const EPOCH = new WeakMap<LogData, { log: LiveLog; epoch: number }>();
/** Whether two snapshots share their records' offsets, so one's decoded series can seed the other's. */
export function sameLiveEpoch(a: LogData, b: LogData) {
  const x = EPOCH.get(a),
    y = EPOCH.get(b);
  return !!x && !!y && x.log === y.log && x.epoch === y.epoch;
}

export class LiveLog {
  readonly name: string;
  private buf: Uint8Array;
  private view: DataView;
  private length = 0;
  private entries: LiveEntry[] = [];
  private byKey = new Map<string, LiveEntry>();
  private firstTypeByName = new Map<string, string>();
  private schemas: Record<string, string> = {};
  private start = Infinity;
  private latest = -Infinity;
  /** Bumped on every write, so a refresh loop knows when to take a new snapshot. */
  version = 0;
  /** Set when the recording reached `limit`: later values are dropped (what was recorded stays, and can be saved). */
  full = false;
  /** The most bytes the recording may take (Studio opens logs up to 1 GB). */
  readonly limit: number;
  /** Bumped when old data is discarded (the records move, so earlier snapshots' series can't seed new ones). */
  epoch = 0;
  /** The session's first time, seconds, once old data has been discarded (times shown from zero count from it). */
  private origin: number | null = null;
  /** Where the byte stream continues after the last discard: physical offset, and the stream offset it stands for. */
  private streamAt = 0;
  private streamBase = 0;

  constructor(name: string, header = "Mayhem Studio live", limit = 1024 * 1024 * 1024) {
    this.limit = limit;
    this.name = name;
    this.buf = new Uint8Array(1 << 20);
    this.view = new DataView(this.buf.buffer);
    const h = ENCODER.encode(header);
    this.reserve(12 + h.length);
    this.buf.set(ENCODER.encode("WPILOG"), 0);
    this.view.setUint16(6, 0x0100, true);
    this.view.setUint32(8, h.length, true);
    this.buf.set(h, 12);
    this.length = 12 + h.length;
  }

  /** Bytes recorded in the whole session, including any discarded from memory since (see bytesFrom). */
  get sizeBytes() {
    return this.streamBase + (this.length - this.streamAt);
  }

  /** Bytes held in memory now. */
  get memoryBytes() {
    return this.length;
  }

  private reserve(extra: number) {
    if (this.length + extra <= this.buf.length) return;
    let size = this.buf.length;
    while (size < this.length + extra) size *= 2;
    size = Math.min(size, this.limit);
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  /** Whether `bytes` more still fit under the limit; marks the recording full when not. */
  private fits(bytes: number) {
    if (this.length + bytes <= this.limit) return true;
    this.full = true;
    this.version++;
    return false;
  }

  private record(id: number, timeUs: number, payload: Uint8Array) {
    this.reserve(HEADER + payload.length);
    const at = this.length;
    const v = this.view;
    this.buf[at] = FLAGS;
    v.setUint32(at + 1, id, true);
    v.setUint32(at + 5, payload.length, true);
    v.setBigUint64(at + 9, BigInt(Math.max(0, Math.round(timeUs))), true);
    this.buf.set(payload, at + HEADER);
    this.length += HEADER + payload.length;
    this.version++;
    return at;
  }

  /** The entry for a name and type, started (a control record) the first time it is seen. */
  entry(name: string, type: string, metadata = "", timeUs = 0): LiveEntry {
    const first = this.firstTypeByName.get(name);
    if (first === undefined) this.firstTypeByName.set(name, type);
    const key = first === undefined || first === type ? name : `${name}\u0000${type}`;
    const known = this.byKey.get(key);
    if (known) return known;
    // A signal announced before it has a value starts the recording's time span too.
    if (timeUs > 0) {
      const t = timeUs / 1e6;
      if (t < this.start) this.start = t;
      if (t > this.latest) this.latest = t;
    }
    const id = this.entries.length + 1;
    const head = 1 + 4 + 12 + ENCODER.encode(name).length + ENCODER.encode(type).length + ENCODER.encode(metadata).length;
    // A full recording takes no new signals either; the entry is kept out of the log.
    if (this.full || !this.fits(HEADER + head)) return { id: -1, key, name, type, metadata, records: new Uint32Array(0), count: 0 };
    const n = ENCODER.encode(name),
      t = ENCODER.encode(type),
      m = ENCODER.encode(metadata);
    const payload = new Uint8Array(1 + 4 + 4 + n.length + 4 + t.length + 4 + m.length);
    const pv = new DataView(payload.buffer);
    let p = 0;
    payload[p++] = 0; // start
    pv.setUint32(p, id, true);
    p += 4;
    for (const s of [n, t, m]) {
      pv.setUint32(p, s.length, true);
      payload.set(s, p + 4);
      p += 4 + s.length;
    }
    this.record(0, timeUs, payload);
    const e: LiveEntry = { id, key, name, type, metadata, records: new Uint32Array(64), count: 0 };
    this.entries.push(e);
    this.byKey.set(key, e);
    return e;
  }

  /** Appends a value already encoded as a WPILOG payload. */
  append(e: LiveEntry, timeUs: number, payload: Uint8Array) {
    if (e.id < 0 || this.full || !this.fits(HEADER + payload.length)) return;
    const at = this.record(e.id, timeUs, payload);
    if (e.count === e.records.length) {
      const grown = new Uint32Array(e.records.length * 2);
      grown.set(e.records);
      e.records = grown;
    }
    e.records[e.count++] = at;
    const t = timeUs / 1e6;
    if (t < this.start) this.start = t;
    if (t > this.latest) this.latest = t;
    const schema = e.type === "structschema" && STRUCT_SCHEMA_RE.exec(e.name);
    if (schema) this.schemas[schema[1]] = DECODER.decode(payload);
  }

  /** The oldest timestamp written, seconds (0 before any value). */
  get snapshotStart() {
    return Number.isFinite(this.start) ? this.start : 0;
  }

  /** The newest timestamp written, seconds; -Infinity before any value. */
  get latestTime() {
    return this.latest;
  }

  /** An immutable view of everything written so far. `end` can run past the last value (the robot's clock now).
   * `keepEmpty`: list signals that have no value yet (announced topics in low-bandwidth mode). */
  snapshot(end = this.latest, opts: { keepEmpty?: boolean } = {}): LogData {
    const start = Number.isFinite(this.start) ? this.start : 0;
    const index: LogIndex = {
      // Copies of the entries: their counts keep growing after this snapshot.
      entries: this.entries.map(({ key, name, type, metadata, records, count }) => ({ key, name, type, metadata, records, count })),
      schemas: { ...this.schemas },
      header: "Mayhem Studio live",
      start,
      end: Math.max(start, Number.isFinite(end) ? end : start),
      ...(opts.keepEmpty ? { keepEmpty: true } : {}),
    };
    const data = new LogData(this.name, this.buf.buffer as ArrayBuffer, index, this.length);
    EPOCH.set(data, { log: this, epoch: this.epoch });
    if (this.origin !== null && this.origin < start) data.zero = this.origin;
    return data;
  }

  /** A copy of the session's byte stream from stream offset `offset` (a sizeBytes from earlier) on. The stream
   * only grows, discards included: what was recorded after the last discard continues it. Take what you need
   * before calling discardBefore; bytes from before it are gone from memory. */
  bytesFrom(offset: number): Uint8Array {
    return this.buf.slice(Math.max(this.streamAt, this.streamAt + (offset - this.streamBase)), this.length);
  }

  /**
   * Drops values older than `cutoff` (seconds) from memory, as AdvantageScope's "discard live data" does: each
   * signal keeps its last value before the cutoff (moved to the cutoff) and everything after. The recording is
   * rewritten into a fresh buffer; entries keep their ids and objects, so a recorder holding them goes on
   * appending. Returns whether anything was discarded.
   */
  discardBefore(cutoff: number): boolean {
    if (!(cutoff > this.start) || !Number.isFinite(cutoff)) return false;
    const cutUs = Math.round(cutoff * 1e6);
    const b = this.buf,
      v = this.view;
    const timeOf = (at: number) => Number(v.getBigUint64(at + 9, true));
    const sizeOf = (at: number) => HEADER + v.getUint32(at + 5, true);
    const plans = this.entries.map((e) => {
      let last = -1,
        lastT = -Infinity,
        dropped = 0;
      const keep: number[] = [];
      for (let i = 0; i < e.count; i++) {
        const t = timeOf(e.records[i]);
        if (t < cutUs) {
          dropped++;
          if (t >= lastT) {
            last = i;
            lastT = t;
          }
        } else keep.push(i);
      }
      return { last, keep, dropped };
    });
    // Nothing to free: every signal has at most its one value from before the cutoff, which it keeps.
    if (!plans.some((p) => p.dropped > 1)) return false;
    const headerLength = 12 + v.getUint32(8, true);
    const controls = this.entries.map((e) => controlPayload(e.id, e.name, e.type, e.metadata));
    let needed = headerLength;
    this.entries.forEach((e, k) => {
      const p = plans[k];
      needed += HEADER + controls[k].length + (p.last >= 0 ? sizeOf(e.records[p.last]) : 0);
      for (const i of p.keep) needed += sizeOf(e.records[i]);
    });
    const streamSize = this.sizeBytes;
    const next = new Uint8Array(Math.min(this.limit, Math.max(1 << 20, Math.ceil(needed * 1.5))));
    const nv = new DataView(next.buffer);
    next.set(b.subarray(0, headerLength), 0);
    let at = headerLength;
    const put = (id: number, timeUs: number, payload: Uint8Array) => {
      next[at] = FLAGS;
      nv.setUint32(at + 1, id, true);
      nv.setUint32(at + 5, payload.length, true);
      nv.setBigUint64(at + 9, BigInt(Math.max(0, timeUs)), true);
      next.set(payload, at + HEADER);
      const here = at;
      at += HEADER + payload.length;
      return here;
    };
    let any = false;
    this.entries.forEach((e, k) => {
      const p = plans[k];
      put(0, cutUs, controls[k]);
      const kept = (p.last >= 0 ? 1 : 0) + p.keep.length;
      const records = new Uint32Array(Math.max(64, 1 << Math.ceil(Math.log2(kept + 1))));
      let n = 0;
      const copy = (i: number, timeUs: number) => {
        const from = e.records[i];
        records[n++] = put(e.id, timeUs, b.subarray(from + HEADER, from + sizeOf(from)));
      };
      if (p.last >= 0) copy(p.last, cutUs);
      for (const i of p.keep) copy(i, timeOf(e.records[i]));
      if (n) any = true;
      e.records = records;
      e.count = n;
    });
    this.buf = next;
    this.view = nv;
    this.length = at;
    this.streamBase = streamSize;
    this.streamAt = at;
    if (any) {
      if (this.origin === null && Number.isFinite(this.start)) this.origin = this.start;
      this.start = cutoff;
    }
    this.full = false;
    this.epoch++;
    this.version++;
    return true;
  }

  /** The session as a .wpilog file. */
  bytes(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

/** A WPILOG "start" control record's payload. */
function controlPayload(id: number, name: string, type: string, metadata: string) {
  const n = ENCODER.encode(name),
    t = ENCODER.encode(type),
    m = ENCODER.encode(metadata);
  const payload = new Uint8Array(1 + 4 + 4 + n.length + 4 + t.length + 4 + m.length);
  const pv = new DataView(payload.buffer);
  let p = 0;
  payload[p++] = 0;
  pv.setUint32(p, id, true);
  p += 4;
  for (const x of [n, t, m]) {
    pv.setUint32(p, x.length, true);
    payload.set(x, p + 4);
    p += 4 + x.length;
  }
  return payload;
}

/** WPILOG payloads for NetworkTables values. Returns null for a value that doesn't match its type. */
export function encodeValue(type: string, value: unknown): Uint8Array | null {
  const numbers = (width: number, write: (v: DataView, at: number, x: number) => void) => {
    if (!Array.isArray(value)) return null;
    const out = new Uint8Array(value.length * width);
    const v = new DataView(out.buffer);
    value.forEach((x, i) => write(v, i * width, Number(x)));
    return out;
  };
  switch (type) {
    case "double": {
      if (typeof value !== "number") return null;
      const out = new Uint8Array(8);
      new DataView(out.buffer).setFloat64(0, value, true);
      return out;
    }
    case "float": {
      if (typeof value !== "number") return null;
      const out = new Uint8Array(4);
      new DataView(out.buffer).setFloat32(0, value, true);
      return out;
    }
    case "int":
    case "int64": {
      if (typeof value !== "number" || !Number.isFinite(value)) return null;
      const out = new Uint8Array(8);
      new DataView(out.buffer).setBigInt64(0, BigInt(Math.trunc(value)), true);
      return out;
    }
    case "boolean":
      return typeof value === "boolean" ? Uint8Array.of(value ? 1 : 0) : null;
    case "string":
    case "json":
      return typeof value === "string" ? ENCODER.encode(value) : null;
    case "double[]":
      return numbers(8, (v, at, x) => v.setFloat64(at, x, true));
    case "float[]":
      return numbers(4, (v, at, x) => v.setFloat32(at, x, true));
    case "int[]":
    case "int64[]":
      if (Array.isArray(value) && !value.every(Number.isFinite)) return null;
      return numbers(8, (v, at, x) => v.setBigInt64(at, BigInt(Math.trunc(x)), true));
    case "boolean[]":
      return Array.isArray(value) ? Uint8Array.from(value, (x) => (x ? 1 : 0)) : null;
    case "string[]": {
      if (!Array.isArray(value)) return null;
      const parts = value.map((s) => ENCODER.encode(String(s)));
      const out = new Uint8Array(4 + parts.reduce((n, p) => n + 4 + p.length, 0));
      const v = new DataView(out.buffer);
      v.setUint32(0, parts.length, true);
      let p = 4;
      for (const s of parts) {
        v.setUint32(p, s.length, true);
        out.set(s, p + 4);
        p += 4 + s.length;
      }
      return out;
    }
  }
  // struct:*, structschema, raw, msgpack, protobuf: the bytes as they came.
  if (value instanceof Uint8Array) return value;
  if (typeof value === "string") return ENCODER.encode(value);
  return null;
}

/** NetworkTables type names as WPILOG names (int → int64). */
export const logType = (ntType: string) => (ntType === "int" ? "int64" : ntType === "int[]" ? "int64[]" : ntType);
