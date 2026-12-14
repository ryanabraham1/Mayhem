/** Writes a WPILOG 1.0 file into one growing buffer. The importers for other log formats (Driver Station logs,
 * CSV, AdvantageKit RLOG, REVLOG) convert into this, so Studio indexes and views every format the same way.
 * Records use fixed 4-byte id and size fields and an 8-byte timestamp; a value equal to its entry's last value
 * is skipped, as AdvantageScope does, so a signal that holds still costs nothing. */

const ENCODER = new TextEncoder();
const FLAGS = 0x03 | (0x03 << 2) | (0x07 << 4);
const HEADER = 1 + 4 + 4 + 8;
const TWO_32 = 2 ** 32;

export interface WriterEntry {
  id: number;
  type: string;
  /** Where the last payload starts and how long it is, for skipping repeats. */
  lastAt: number;
  lastSize: number;
}

export class WPILogWriter {
  private buf: Uint8Array;
  private view: DataView;
  private length = 0;
  private entries = new Map<string, WriterEntry>();
  private firstType = new Map<string, string>();
  private nextId = 1;

  constructor(header: string, sizeHint = 1 << 20) {
    this.buf = new Uint8Array(Math.max(1 << 16, sizeHint));
    this.view = new DataView(this.buf.buffer);
    const h = ENCODER.encode(header);
    this.reserve(12 + h.length);
    this.buf.set(ENCODER.encode("WPILOG"), 0);
    this.view.setUint16(6, 0x0100, true);
    this.view.setUint32(8, h.length, true);
    this.buf.set(h, 12);
    this.length = 12 + h.length;
  }

  private reserve(extra: number) {
    if (this.length + extra <= this.buf.length) return;
    let size = this.buf.length;
    while (size < this.length + extra) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  /** Starts a record of `size` payload bytes and returns where its payload goes. */
  private begin(id: number, timeUs: number, size: number) {
    this.reserve(HEADER + size);
    const at = this.length;
    const v = this.view;
    const t = timeUs > 0 ? Math.round(timeUs) : 0;
    this.buf[at] = FLAGS;
    v.setUint32(at + 1, id, true);
    v.setUint32(at + 5, size, true);
    v.setUint32(at + 9, t % TWO_32, true);
    v.setUint32(at + 13, Math.floor(t / TWO_32), true);
    this.length = at + HEADER + size;
    return at + HEADER;
  }

  /** The entry for a name and type, started the first time it is used. A name seen again with another type
   * gets a second entry (the indexer keys it `name␀type`). */
  entry(name: string, type: string, metadata = ""): WriterEntry {
    const first = this.firstType.get(name);
    if (first === undefined) this.firstType.set(name, type);
    const key = first === undefined || first === type ? name : `${name}\u0000${type}`;
    const known = this.entries.get(key);
    if (known) return known;
    const id = this.nextId++;
    const n = ENCODER.encode(name),
      t = ENCODER.encode(type),
      m = ENCODER.encode(metadata);
    const p = this.begin(0, 0, 1 + 4 + 12 + n.length + t.length + m.length);
    const v = this.view;
    this.buf[p] = 0; // start
    v.setUint32(p + 1, id, true);
    let at = p + 5;
    for (const s of [n, t, m]) {
      v.setUint32(at, s.length, true);
      this.buf.set(s, at + 4);
      at += 4 + s.length;
    }
    const e: WriterEntry = { id, type, lastAt: -1, lastSize: 0 };
    this.entries.set(key, e);
    return e;
  }

  /** Drops the record just written when it repeats the entry's previous value; keeps it otherwise. */
  private settle(e: WriterEntry, payload: number, size: number, dedupe: boolean) {
    if (dedupe && e.lastAt >= 0 && e.lastSize === size) {
      const b = this.buf;
      let same = true;
      for (let i = 0; i < size; i++)
        if (b[e.lastAt + i] !== b[payload + i]) {
          same = false;
          break;
        }
      if (same) {
        this.length = payload - HEADER;
        return;
      }
    }
    e.lastAt = payload;
    e.lastSize = size;
  }

  double(e: WriterEntry, timeUs: number, value: number, dedupe = true) {
    const p = this.begin(e.id, timeUs, 8);
    this.view.setFloat64(p, value, true);
    this.settle(e, p, 8, dedupe);
  }

  boolean(e: WriterEntry, timeUs: number, value: boolean, dedupe = true) {
    const p = this.begin(e.id, timeUs, 1);
    this.buf[p] = value ? 1 : 0;
    this.settle(e, p, 1, dedupe);
  }

  doubles(e: WriterEntry, timeUs: number, values: ArrayLike<number>, dedupe = true) {
    const p = this.begin(e.id, timeUs, values.length * 8);
    for (let i = 0; i < values.length; i++) this.view.setFloat64(p + i * 8, values[i], true);
    this.settle(e, p, values.length * 8, dedupe);
  }

  string(e: WriterEntry, timeUs: number, value: string, dedupe = true) {
    this.bytes(e, timeUs, ENCODER.encode(value), dedupe);
  }

  /** A value already encoded as a WPILOG payload. */
  bytes(e: WriterEntry, timeUs: number, payload: Uint8Array, dedupe = true) {
    const p = this.begin(e.id, timeUs, payload.length);
    this.buf.set(payload, p);
    this.settle(e, p, payload.length, dedupe);
  }

  /** The finished file. */
  finish(): ArrayBuffer {
    return this.buf.buffer.slice(0, this.length) as ArrayBuffer;
  }
}
