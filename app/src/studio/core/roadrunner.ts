/** Road Runner (FTC) `.log` files, converted to WPILOG. A port of AdvantageScope's decoder
 * (src/hub/dataSources/roadrunnerlog/RRLOGDecoder.ts): the file starts "RR" and a revision (0 or 1, big-endian
 * int16), then messages: `0` defines a channel (name, then its schema), `1` is a value on a channel (its id, then
 * the value as the schema says). Everything is big-endian. Timestamps are Road Runner's nanosecond clock, taken
 * from the OPMODE_* and TIMESTAMP channels and from the `timestamp` field of its own message classes. Several
 * logs written one after another (auto then teleop) read as one.
 *
 * Values become WPILOG entries the way AdvantageScope stores them: numbers as double, booleans, strings (enum
 * constants by name), poses (x, y in inches and heading) as struct:Pose2d in meters, and anything else
 * expanded into one entry per leaf (`key/field`, `key/items/length`, `key/items/0/…`). */
import { WPILogWriter } from "./logwriter.ts";

type Schema = { struct: Map<string, Schema> } | { enum: string[] } | { array: Schema } | "int" | "long" | "double" | "string" | "boolean";
type Message = boolean | number | bigint | string | Map<string, Message> | Message[];

const DECODER = new TextDecoder();
const SUPPORTED = [0, 1];
const INCHES = 0.0254;

export const isRoadRunnerLog = (bytes: Uint8Array) => bytes.length >= 4 && bytes[0] === 0x52 && bytes[1] === 0x52 && SUPPORTED.includes((bytes[2] << 8) | bytes[3]);

class End extends Error {}

export function convertRoadRunner(bytes: Uint8Array): ArrayBuffer {
  if (!isRoadRunnerLog(bytes)) throw new Error("This file is not a Road Runner log (it should start with “RR” and revision 0 or 1).");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const need = (n: number) => {
    if (at + n > bytes.length) throw new End();
    const p = at;
    at += n;
    return p;
  };
  const i32 = () => view.getInt32(need(4));
  const string = () => {
    const len = i32();
    if (len < 0) throw new Error("Road Runner log: bad string length");
    const p = need(len);
    return DECODER.decode(bytes.subarray(p, p + len));
  };
  const schema = (depth = 0): Schema => {
    if (depth > 64) throw new Error("Road Runner log: schema nested too deep");
    const kind = i32();
    switch (kind) {
      case 0: {
        const fields = new Map<string, Schema>();
        const n = i32();
        for (let i = 0; i < n; i++) fields.set(string(), schema(depth + 1));
        return { struct: fields };
      }
      case 1:
        return "int";
      case 2:
        return "long";
      case 3:
        return "double";
      case 4:
        return "string";
      case 5:
        return "boolean";
      case 6: {
        const constants: string[] = [];
        const n = i32();
        for (let i = 0; i < n; i++) constants.push(string());
        return { enum: constants };
      }
      case 7:
        return { array: schema(depth + 1) };
    }
    throw new Error(`Road Runner log: unknown schema type ${kind}`);
  };
  const arrayCount = (s: Schema): number => (typeof s === "string" ? 0 : "struct" in s ? [...s.struct.values()].reduce((n, x) => n + arrayCount(x), 0) : "array" in s ? 1 + arrayCount(s.array) : 0);
  const message = (s: Schema): Message => {
    if (s === "int") return i32();
    if (s === "long") return view.getBigInt64(need(8));
    if (s === "double") return view.getFloat64(need(8));
    if (s === "string") return string();
    if (s === "boolean") return bytes[need(1)] !== 0;
    if ("struct" in s) {
      const out = new Map<string, Message>();
      for (const [k, x] of s.struct) out.set(k, message(x));
      return out;
    }
    if ("enum" in s) return s.enum[i32()];
    const n = i32();
    const out: Message[] = [];
    for (let i = 0; i < n; i++) out.push(message(s.array));
    return out;
  };

  const w = new WPILogWriter("Converted from a Road Runner log", bytes.length * 4 + 4096);
  const us = (seconds: number) => seconds * 1e6;
  const pose = new Uint8Array(24);
  const poseView = new DataView(pose.buffer);
  /** AdvantageScope's putUnknownStruct with root writes allowed. A long (bigint) is kept only as a whole value:
   * AdvantageScope skips longs inside structs (their `timestamp` fields). */
  const put = (key: string, t: number, v: Message, root = false) => {
    if (typeof v === "boolean") return w.boolean(w.entry(key, "boolean"), us(t), v);
    if (typeof v === "number") return w.double(w.entry(key, "double"), us(t), v);
    if (typeof v === "bigint") return root ? w.double(w.entry(key, "double"), us(t), Number(v)) : undefined;
    if (typeof v === "string") return w.string(w.entry(key, "string"), us(t), v);
    if (Array.isArray(v)) {
      const all = (type: string) => v.length > 0 && v.every((x) => typeof x === type);
      if (all("boolean")) return w.bytes(w.entry(key, "boolean[]"), us(t), Uint8Array.from(v as boolean[], (x) => (x ? 1 : 0)));
      if (all("number")) return w.doubles(w.entry(key, "double[]"), us(t), v as number[]);
      if (all("string")) return w.bytes(w.entry(key, "string[]"), us(t), stringArray(v as string[]));
      w.double(w.entry(`${key}/length`, "double"), us(t), v.length);
      v.forEach((x, i) => put(`${key}/${i}`, t, x));
      return;
    }
    for (const [k, x] of v) put(`${key}/${k}`, t, x);
  };

  let revision = view.getInt16(2);
  at = 4;
  let names: string[] = [];
  let schemas: Schema[] = [];
  let first: bigint | null = null;
  let last = 0;
  const seconds = (ns: bigint) => {
    first ??= ns;
    return Number(ns - first) / 1e9;
  };
  try {
    while (at < bytes.length) {
      // Another log appended to this one (Road Runner writes auto and teleop separately): channels start over.
      if (at + 4 <= bytes.length && bytes[at] === 0x52 && bytes[at + 1] === 0x52) {
        revision = view.getInt16(at + 2);
        if (!SUPPORTED.includes(revision)) throw new Error(`Road Runner log revision ${revision} is not supported.`);
        at += 4;
        names = [];
        schemas = [];
      }
      const type = i32();
      if (type === 0) {
        names.push(string());
        const s = schema();
        schemas.push(s);
        // Revision 0 wrote four zero bytes after a definition for each array in it (road-runner-ftc issue 22).
        if (revision === 0) need(4 * arrayCount(s));
      } else if (type === 1) {
        const id = i32();
        const key = names[id],
          s = schemas[id];
        if (key === undefined || s === undefined) throw new Error(`Road Runner log: value for undefined channel ${id}`);
        const msg = message(s);
        if ((key === "OPMODE_PRE_INIT" || key === "OPMODE_PRE_START" || key === "OPMODE_POST_STOP" || key === "TIMESTAMP") && typeof msg === "bigint") {
          last = seconds(msg);
          // AdvantageScope starts RUNNING 50 ms after start so the first loop's values show.
          if (key === "OPMODE_PRE_START") w.boolean(w.entry("RUNNING", "boolean"), us(last + 0.05), true);
          else if (key === "OPMODE_POST_STOP") w.boolean(w.entry("RUNNING", "boolean"), us(last), false);
        } else if (msg instanceof Map && typeof msg.get("timestamp") === "bigint") last = seconds(msg.get("timestamp") as bigint);
        if (msg instanceof Map && msg.has("x") && msg.has("y") && msg.has("heading")) {
          poseView.setFloat64(0, Number(msg.get("x")) * INCHES, true);
          poseView.setFloat64(8, Number(msg.get("y")) * INCHES, true);
          poseView.setFloat64(16, Number(msg.get("heading")), true);
          w.bytes(w.entry(key, "struct:Pose2d"), us(last), pose);
        } else put(key, last, msg, true);
      } else throw new Error(`Road Runner log: unknown message type ${type}`);
    }
  } catch (error) {
    // A log cut off mid-message (the robot lost power) keeps everything before the cut.
    if (!(error instanceof End)) throw error;
  }
  return w.finish();
}

function stringArray(items: string[]) {
  const encoded = items.map((s) => new TextEncoder().encode(s));
  const out = new Uint8Array(4 + encoded.reduce((n, b) => n + 4 + b.length, 0));
  const v = new DataView(out.buffer);
  v.setUint32(0, items.length, true);
  let p = 4;
  for (const b of encoded) {
    v.setUint32(p, b.length, true);
    out.set(b, p + 4);
    p += 4 + b.length;
  }
  return out;
}
