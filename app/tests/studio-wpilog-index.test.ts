import { describe, expect, it } from "vitest";
import { indexWPILog, readHeader, readTime } from "../src/studio/core/wpilog.ts";
import { LogData } from "../src/studio/core/source.ts";

/** A WPILOG whose records use every id, size and timestamp width the format allows (1–4, 1–4 and 1–8 bytes),
 * the way different writers pack them, so the indexer's byte readers are checked at each width. */
function packedLog(records: { id: number; time: number; payload: Uint8Array; idLen: number; sizeLen: number; timeLen: number }[]) {
  const parts: number[] = [...new TextEncoder().encode("WPILOG"), 0, 1, 0, 0, 0, 0];
  const le = (v: number, len: number) => {
    for (let i = 0; i < len; i++) {
      parts.push(v % 256);
      v = Math.floor(v / 256);
    }
  };
  for (const r of records) {
    parts.push((r.idLen - 1) | ((r.sizeLen - 1) << 2) | ((r.timeLen - 1) << 4));
    le(r.id, r.idLen);
    le(r.payload.length, r.sizeLen);
    le(r.time, r.timeLen);
    parts.push(...r.payload);
  }
  return new Uint8Array(parts).buffer;
}

const text = (s: string) => {
  const b = new TextEncoder().encode(s);
  return [b.length, 0, 0, 0, ...b];
};
const start = (entry: number, name: string, type: string) => Uint8Array.from([0, ...[entry & 255, (entry >> 8) & 255, (entry >> 16) & 255, entry >>> 24], ...text(name), ...text(type), ...text("")]);
const double = (v: number) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, v, true);
  return b;
};

describe("indexing a WPILOG", () => {
  it("reads ids, sizes and timestamps of every width", () => {
    // Timestamps that need each width from 1 to 8 bytes (up to 2^53 µs), and an id that needs 4 bytes.
    const times = [200, 0x1234, 0x123456, 0x12345678, 0x123456789a, 0x123456789abc, 0x1f_ffff_ffff_ffff, 2 ** 53 - 1];
    const bigId = 0x81020304;
    const records = [
      { id: 0, time: 0, payload: start(7, "/Small", "double"), idLen: 1, sizeLen: 1, timeLen: 1 },
      { id: 0, time: 0, payload: start(bigId, "/Big", "double"), idLen: 4, sizeLen: 2, timeLen: 1 },
      ...times.map((time, i) => ({ id: i % 2 ? bigId : 7, time, payload: double(i), idLen: i % 2 ? 4 : ((i >> 1) % 3) + 1, sizeLen: (i % 4) + 1, timeLen: i + 1 })),
    ];
    const buffer = packedLog(records);
    const index = indexWPILog(buffer);
    const small = index.entries.find((e) => e.name === "/Small")!;
    const big = index.entries.find((e) => e.name === "/Big")!;
    expect([small.count, big.count]).toEqual([4, 4]);
    expect(index.start).toBe(200 / 1e6);
    expect(index.end).toBe((2 ** 53 - 1) / 1e6);
    const bytes = new Uint8Array(buffer);
    const read = (e: typeof small) => Array.from(e.records, (at) => [readHeader(bytes, at).id, readTime(bytes, at)]);
    expect(read(small)).toEqual([0, 2, 4, 6].map((i) => [7, times[i] / 1e6]));
    expect(read(big)).toEqual([1, 3, 5, 7].map((i) => [bigId, times[i] / 1e6]));
    const log = new LogData("packed", buffer, index);
    expect(Array.from(log.numbers("/Small")!.v)).toEqual([0, 2, 4, 6]);
    expect(Array.from(log.numbers("/Big")!.v)).toEqual([1, 3, 5, 7]);
  });

  it("keeps every record of an entry logged more often than its first buffer holds", () => {
    const records = [{ id: 0, time: 0, payload: start(1, "/Fast", "double"), idLen: 1, sizeLen: 1, timeLen: 1 }];
    for (let i = 0; i < 1000; i++) records.push({ id: 1, time: 1000 + i * 20_000, payload: double(i), idLen: 1, sizeLen: 1, timeLen: 4 });
    const buffer = packedLog(records);
    const index = indexWPILog(buffer);
    expect(index.entries[0].count).toBe(1000);
    expect(index.entries[0].records.length).toBe(1000);
    const v = new LogData("fast", buffer, index).numbers("/Fast")!.v;
    expect(v[0]).toBe(0);
    expect(v[999]).toBe(999);
  });
});
