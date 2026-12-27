/** AdvantageKit's older RLOG files (revisions 1 and 2), converted to WPILOG. Follows AdvantageScope's decoder
 * (src/hub/dataSources/rlog/RLOGDecoder.ts): the file is a revision byte, then cycles of
 * `0x00, timestamp (float64 seconds)` followed by key definitions (`0x01, id, key[, type]`) and value updates
 * (`0x02, id, value`). Numbers are big-endian in RLOG and are rewritten little-endian for WPILOG.
 * Revision 2 names each key's WPILOG type; revision 1 tags each value with one of ten fixed types. */
import { WPILogWriter } from "./logwriter.ts";

const MIN_STEP = 0.0001;
const MAX_STEP = 60;
const DECODER = new TextDecoder();
const DEDUPED = new Set(["boolean", "int64", "float", "double", "string", "json", "boolean[]", "int64[]", "float[]", "double[]", "string[]"]);

/** Whether the bytes look like an RLOG: a supported revision, then the first timestamp marker. */
export const isRLog = (bytes: Uint8Array) => bytes.length >= 10 && (bytes[0] === 1 || bytes[0] === 2) && bytes[1] === 0;

/** `src` with every `width`-byte word reversed (big-endian ↔ little-endian). */
function swapped(src: Uint8Array, width: number) {
  const out = new Uint8Array(src.length - (src.length % width));
  for (let i = 0; i < out.length; i += width) for (let j = 0; j < width; j++) out[i + j] = src[i + width - 1 - j];
  return out;
}

class Truncated extends Error {}
class Damaged extends Error {}

export function convertRLOG(bytes: Uint8Array): ArrayBuffer {
  const revision = bytes[0];
  if (revision !== 1 && revision !== 2) throw new Error(`This RLOG file is revision ${revision}; Studio reads RLOG revisions 1 and 2.`);
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = bytes.length;
  const w = new WPILogWriter(`Converted from AdvantageKit RLOG (revision ${revision})`, n * 2);
  const keys = new Map<number, string>();
  const types = new Map<number, string>();
  /** Revision 1: the WPILOG type each key last had, for writing a null as that type's empty value. */
  const lastType = new Map<string, string>();
  let at = 2; // revision, then the first cycle's timestamp marker
  let last: number | null = null;

  const need = (size: number) => {
    if (at + size > n) throw new Truncated();
  };
  const u8 = () => (need(1), bytes[at++]);
  const i16 = () => (need(2), (at += 2), v.getInt16(at - 2));
  /** Lengths: written as Java shorts, read unsigned so values over 32 KB still read. */
  const u16 = () => (need(2), (at += 2), v.getUint16(at - 2));
  const take = (size: number) => (need(size), (at += size), bytes.subarray(at - size, at));
  const put = (key: string, type: string, time: number, payload: Uint8Array) => {
    lastType.set(key, type);
    w.bytes(w.entry(key, type), time, payload, DEDUPED.has(type));
  };

  const revision2Value = (key: string, type: string, time: number, value: Uint8Array) => {
    switch (type) {
      case "int":
      case "int64":
        if (value.length === 8) put(key, "int64", time, swapped(value, 8));
        return;
      case "float":
        if (value.length === 4) put(key, "float", time, swapped(value, 4));
        return;
      case "double":
        if (value.length === 8) put(key, "double", time, swapped(value, 8));
        return;
      case "boolean":
        if (value.length === 1) put(key, "boolean", time, value);
        return;
      case "int[]":
      case "int64[]":
        return put(key, "int64[]", time, swapped(value, 8));
      case "float[]":
        return put(key, "float[]", time, swapped(value, 4));
      case "double[]":
        return put(key, "double[]", time, swapped(value, 8));
      case "string[]": {
        const vv = new DataView(value.buffer, value.byteOffset, value.byteLength);
        if (value.length < 4) return;
        const count = vv.getUint32(0);
        const out = new Uint8Array(value.length);
        const ov = new DataView(out.buffer);
        ov.setUint32(0, count, true);
        let p = 4;
        for (let i = 0; i < count && p + 4 <= value.length; i++) {
          const size = Math.min(vv.getUint32(p), value.length - p - 4);
          ov.setUint32(p, size, true);
          out.set(value.subarray(p + 4, p + 4 + size), p + 4);
          p += 4 + size;
        }
        return put(key, "string[]", time, out.subarray(0, p));
      }
      default:
        // string, json, boolean[], msgpack, struct:*, proto:*, structschema, raw: the bytes as logged.
        return put(key, type, time, value.slice());
    }
  };

  const revision1Value = (key: string, time: number) => {
    const tag = u8();
    switch (tag) {
      case 0: {
        // Null: the empty value of the key's last type.
        const type = lastType.get(key);
        if (!type) return;
        const empty = type === "double" ? new Uint8Array(8) : type === "boolean" ? new Uint8Array(1) : type === "string[]" ? new Uint8Array(4) : new Uint8Array(0);
        return put(key, type, time, empty);
      }
      case 1:
        return put(key, "boolean", time, Uint8Array.of(u8() ? 1 : 0));
      case 9:
        return put(key, "raw", time, Uint8Array.of(u8()));
      case 3: {
        need(4);
        const out = new Uint8Array(8);
        new DataView(out.buffer).setFloat64(0, v.getInt32(at), true);
        at += 4;
        return put(key, "double", time, out);
      }
      case 5:
        return put(key, "double", time, swapped(take(8), 8));
      case 7:
        return put(key, "string", time, take(u16()).slice());
      case 2:
        return put(key, "boolean[]", time, take(u16()).map((b) => (b ? 1 : 0)));
      case 10:
        return put(key, "raw", time, take(u16()).slice());
      case 4: {
        const count = u16();
        const src = take(count * 4);
        const sv = new DataView(src.buffer, src.byteOffset, src.byteLength);
        const out = new Uint8Array(count * 8);
        const ov = new DataView(out.buffer);
        for (let i = 0; i < count; i++) ov.setFloat64(i * 8, sv.getInt32(i * 4), true);
        return put(key, "double[]", time, out);
      }
      case 6: {
        const count = u16();
        return put(key, "double[]", time, swapped(take(count * 8), 8));
      }
      case 8: {
        const count = u16();
        const parts: Uint8Array[] = [];
        for (let i = 0; i < count; i++) parts.push(take(u16()));
        const out = new Uint8Array(4 + parts.reduce((s, p) => s + 4 + p.length, 0));
        const ov = new DataView(out.buffer);
        ov.setUint32(0, count, true);
        let p = 4;
        for (const part of parts) {
          ov.setUint32(p, part.length, true);
          out.set(part, p + 4);
          p += 4 + part.length;
        }
        return put(key, "string[]", time, out);
      }
      default:
        throw new Damaged();
    }
  };

  try {
    cycles: while (at + 8 <= n) {
      let time = v.getFloat64(at);
      at += 8;
      if (time < 0) time = 0;
      if (last !== null && (Number.isNaN(time) || time < last + MIN_STEP || time > last + MAX_STEP)) {
        // Corrupted data: search forward a byte at a time for the next believable timestamp.
        at -= 7;
        continue;
      }
      last = time;
      const us = time * 1e6;
      while (at < n) {
        const record = bytes[at++];
        if (record === 0) continue cycles;
        if (record === 1) {
          const id = i16();
          const key = DECODER.decode(take(u16()));
          keys.set(id, key);
          if (revision === 2) types.set(id, DECODER.decode(take(u16())));
        } else if (record === 2) {
          const id = i16();
          const key = keys.get(id) ?? `/Unknown/${id}`;
          if (revision === 2) revision2Value(key, types.get(id) ?? "raw", us, take(u16()));
          else
            try {
              revision1Value(key, us);
            } catch (e) {
              // A value type RLOG doesn't have: damaged data, so go on from the next believable timestamp.
              if (e instanceof Damaged) continue cycles;
              throw e;
            }
        }
      }
      break;
    }
  } catch (e) {
    // A log cut off mid-cycle keeps everything before the cut.
    if (!(e instanceof Truncated)) throw e;
  }
  return w.finish();
}
