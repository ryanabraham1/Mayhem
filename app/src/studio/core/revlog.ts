/** REV's StatusLogger logs (.revlog, REVLOG formats 1 and 2), converted to WPILOG. A port of the converter
 * AdvantageScope uses, @rev-robotics/revlog-converter 2.0.0 (BSD-3-Clause, REV Robotics), with the same
 * entry names, so a log reads the same in Studio as in AdvantageScope:
 *
 *   REV/<bus>/<Device>-<id>/<SIGNAL>   (format 2; format 1: REV/<Device>-<id>/<SIGNAL>), faults under
 *   …/FAULT/ and warnings under …/WARNING/, plus …/FIRMWARE, DS:controlWord/{enabled,robotMode},
 *   DS:matchInfo/{eventName,matchType,matchNumber}, REV/StatusLogger/Event and …/<bus>/DroppedFrames.
 *
 * The file is a stream of records (`bitfield, entry id, payload size, payload`, little-endian, no timestamp in
 * the record header). Most records carry raw CAN frames from SPARK, Servo Hub, Encoder and A301 devices; their
 * signals are decoded with REV's CAN definitions (revlogDbc.ts). */
import { WPILogWriter, type WriterEntry } from "./logwriter.ts";
import { A301_DBC, ENCODER_DBC, SERVO_HUB_DBC, SPARK_DBC } from "./revlogDbc.ts";

interface DbcSignal {
  name: string;
  startBit: number;
  length: number;
  littleEndian: boolean;
  signed: boolean;
  factor: number;
  offset: number;
  min: number;
  max: number;
  unit: string;
  dataType: "int" | "float" | "double";
  description?: string;
}
interface DbcMessage {
  id: number;
  name: string;
  dlc: number;
  signals: DbcSignal[];
}

/** Reads the message, signal, value-type and comment lines of a DBC file (the parts the converter uses). */
export function parseDbc(content: string): DbcMessage[] {
  const messages: DbcMessage[] = [];
  const byId = new Map<number, DbcMessage>();
  let current: DbcMessage | null = null;
  const reBO = /^BO_\s+(\d+)\s+(\w+):\s*(\d+)\s+(\w+)/;
  const reSG = /^\s*SG_\s+(\w+)\s*:\s*(\d+)\|(\d+)@([01])([+-])\s*\(\s*([\d.eE-]+)\s*,\s*([\d.eE-]+)\s*\)\s*\[\s*([\d.eE-]+)\s*\|\s*([\d.eE-]+)\s*\]\s*"(.*?)"/;
  const reValType = /^\s*SIG_VALTYPE_\s+(\d+)\s+(\w+)\s*:\s*(\d+)\s*;/;
  const reComment = /^\s*CM_\s+SG_\s+(\d+)\s+(\w+)\s*"(.*)";/;
  for (const line of content.split(/\r?\n/)) {
    let m = reBO.exec(line);
    if (m) {
      current = { id: Number(m[1]), name: m[2], dlc: Number(m[3]), signals: [] };
      messages.push(current);
      byId.set(current.id, current);
      continue;
    }
    m = reSG.exec(line);
    if (m && current) {
      current.signals.push({
        name: m[1],
        startBit: Number(m[2]),
        length: Number(m[3]),
        littleEndian: m[4] === "1",
        signed: m[5] === "-",
        factor: parseFloat(m[6]),
        offset: parseFloat(m[7]),
        min: parseFloat(m[8]),
        max: parseFloat(m[9]),
        unit: m[10],
        dataType: "int",
      });
      continue;
    }
    m = reValType.exec(line);
    if (m) {
      const sig = byId.get(Number(m[1]))?.signals.find((s) => s.name === m![2]);
      if (sig && m[3] === "1") sig.dataType = "float";
      if (sig && m[3] === "2") sig.dataType = "double";
      continue;
    }
    m = reComment.exec(line);
    if (m) {
      const sig = byId.get(Number(m[1]))?.signals.find((s) => s.name === m![2]);
      if (sig) sig.description = m[3];
    }
  }
  return messages;
}

/** The WPILOG type a signal is written as. */
function wpilogType(s: DbcSignal) {
  if (s.length === 1) return "boolean";
  if (s.dataType === "float" || s.dataType === "double" || (s.factor !== 1 && s.factor !== 0)) return s.length === 32 && s.dataType === "float" ? "float" : "double";
  return "int64";
}

/** A signal's value from a frame's bytes (padded to at least 8). Numbers past 2^53 come back as bigint. */
export function signalValue(s: DbcSignal, data: Uint8Array, view: DataView): number | bigint {
  let value: number | bigint;
  if (s.dataType === "float" || s.dataType === "double") {
    const at = s.startBit >> 3;
    const double = s.dataType === "double" || s.length === 64;
    value = at + (double ? 8 : 4) <= data.length ? (double ? view.getFloat64(at, true) : view.getFloat32(at, true)) : 0;
  } else {
    let raw: number | bigint;
    if (s.littleEndian) {
      const byte = s.startBit >> 3,
        bit = s.startBit & 7;
      if (bit + s.length <= 48) {
        let word = 0;
        for (let i = 0, scale = 1; i < 6 && byte + i < data.length; i++, scale *= 256) word += data[byte + i] * scale;
        raw = Math.floor(word / 2 ** bit) % 2 ** s.length;
        if (s.signed && raw >= 2 ** (s.length - 1)) raw -= 2 ** s.length;
      } else {
        let big = 0n;
        for (let i = 0; i < 8 && byte + i < data.length; i++) big |= BigInt(data[byte + i]) << BigInt(i * 8);
        big = (big >> BigInt(bit)) & ((1n << BigInt(s.length)) - 1n);
        if (s.signed && big & (1n << BigInt(s.length - 1))) big -= 1n << BigInt(s.length);
        raw = big >= BigInt(Number.MIN_SAFE_INTEGER) && big <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(big) : big;
      }
    } else {
      // Motorola (big-endian) order: walk the bits from the most significant one, saw-tooth through the bytes.
      let big = 0n;
      let current = s.startBit;
      for (let i = 0; i < s.length; i++) {
        const byte = current >> 3,
          bit = current & 7;
        big = (big << 1n) | (byte < data.length ? BigInt((data[byte] >> bit) & 1) : 0n);
        current = bit === 0 ? current + 15 : current - 1;
      }
      raw = big <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(big) : big;
    }
    value = s.factor === 1 && s.offset === 0 ? raw : Number(raw) * s.factor + s.offset;
  }
  if (typeof value === "number" && (s.min !== 0 || s.max !== 0)) value = Math.min(Math.max(value, s.min), s.max);
  return value;
}

const MANUFACTURER_REV = 5;
const MANUFACTURER_A301 = 3;
const MOTOR_CONTROLLER = 2;
const SERVO_CONTROLLER = 12;
const ENCODER = 7;
const RECORD_PERSISTENT = 1; // format 1
const RECORD_PERIODIC = 2; // format 1
const RECORD_HEADER = 3;
const RECORD_BUS_TABLE = 4;
const RECORD_FIRMWARE = 5;
const RECORD_FRAMES = 6;
const RECORD_ROBOT_STATE = 7;
const RECORD_MATCH_INFO = 8;
const RECORD_LOGGER_EVENT = 9;
const RECORD_DIAGNOSTICS = 10;
const SUPPORTED_MAJOR = 2;
const LOGGER_EVENTS: Record<number, string> = { 1: "started", 2: "capturing", 3: "stopped", 4: "resumed", 5: "usb-removed", 6: "directory-changed" };
const ROBOT_MODES = ["unknown", "autonomous", "teleoperated", "utility"];

interface Device {
  name: string;
  v1Prefix: string;
  /** Periodic frames by API index ((id >> 6) & 0xf). */
  frames: Map<number, DbcMessage>;
  firmware: (data: Uint8Array) => string;
}

const majorMinorBuild = (d: Uint8Array) => (d.length < 4 ? "0.0.0" : `${d[0]}.${d[1]}.${(d[2] << 8) | d[3]}`);
let devices: Map<number, Device> | null = null;
const deviceKey = (manufacturer: number, type: number) => (manufacturer << 8) | type;

function deviceTable() {
  if (devices) return devices;
  const frames = (dbc: string, prefix: string) => new Map(parseDbc(dbc).filter((m) => m.name.startsWith(prefix)).map((m) => [(m.id >> 6) & 0xf, m] as const));
  devices = new Map<number, Device>([
    [deviceKey(MANUFACTURER_REV, MOTOR_CONTROLLER), { name: "Spark", v1Prefix: "REV/Spark-", frames: frames(SPARK_DBC, "STATUS_"), firmware: majorMinorBuild }],
    [
      deviceKey(MANUFACTURER_REV, SERVO_CONTROLLER),
      { name: "ServoHub", v1Prefix: "REV/ServoHub-", frames: frames(SERVO_HUB_DBC, "STATUS_"), firmware: (d) => (d.length < 3 ? "0.0.0" : `${d[2]}.${d[1]}.${d[0]}`) },
    ],
    [deviceKey(MANUFACTURER_REV, ENCODER), { name: "Encoder", v1Prefix: "REV/Encoder-", frames: frames(ENCODER_DBC, "PERIODIC_FRAME_"), firmware: (d) => (d.length < 6 ? "0.0.0" : `${d[5]}.${d[4]}.${d[3]}`) }],
    [deviceKey(MANUFACTURER_A301, MOTOR_CONTROLLER), { name: "A301", v1Prefix: "REV/A301-", frames: frames(A301_DBC, "STATUS_"), firmware: majorMinorBuild }],
  ]);
  return devices;
}

/** Whether the bytes start like a REVLOG of format 2 (a header record whose payload begins "REVLOG"). */
export function isRevLog(bytes: Uint8Array) {
  if (bytes.length < 9) return false;
  const flags = bytes[0];
  const at = 1 + (flags & 3) + 1 + ((flags >> 2) & 3) + 1;
  return String.fromCharCode(...bytes.subarray(at, at + 6)) === "REVLOG";
}

export function convertREVLOG(bytes: Uint8Array): ArrayBuffer {
  const table = deviceTable();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const w = new WPILogWriter("Converted from REVLOG", bytes.length * 4);
  let format = 0;
  let processed = false;
  let lastUs = 0;
  const busNames = new Map<number, string>();
  const dropped = new Map<number, number>();
  /** Writer entries for each frame's signals, by bus and CAN id. */
  const frameEntries = new Map<number, (WriterEntry | null)[]>();
  const busName = (bus: number) => busNames.get(bus) ?? `CAN_${bus}`;
  const deviceOf = (id: number) => table.get(deviceKey((id >>> 16) & 0xff, (id >>> 24) & 0x1f));
  const devicePath = (device: Device, bus: number, number: number) => (format >= 2 ? `REV/${busName(bus)}/${device.name}-${number}` : `${device.v1Prefix}${number}`);
  const u64 = (at: number) => view.getUint32(at, true) + view.getUint32(at + 4, true) * 2 ** 32;
  const shortString = (at: number): [string, number] => {
    const n = bytes[at] ?? 0;
    return [decoder.decode(bytes.subarray(at + 1, at + 1 + n)), at + 1 + n];
  };
  const write = (name: string, type: string, value: number | bigint | boolean | string, us: number, dedupe = true) => {
    const e = w.entry(name, type);
    if (type === "string") w.string(e, us, String(value), dedupe);
    else if (type === "boolean") w.boolean(e, us, Boolean(value), dedupe);
    else if (type === "double") w.double(e, us, Number(value), dedupe);
    else {
      const out = new Uint8Array(type === "float" ? 4 : 8);
      const ov = new DataView(out.buffer);
      if (type === "float") ov.setFloat32(0, Number(value), true);
      else ov.setBigInt64(0, typeof value === "bigint" ? BigInt.asIntN(64, value) : BigInt(Math.round(Number(value)) || 0), true);
      w.bytes(e, us, out, dedupe);
    }
  };

  const firmware = (bus: number, id: number, data: Uint8Array) => {
    const device = deviceOf(id);
    if (device) write(`${devicePath(device, bus, id & 0x3f)}/FIRMWARE`, "string", device.firmware(data), format >= 2 ? lastUs : 0);
  };
  const padded = new Uint8Array(64);
  const paddedView = new DataView(padded.buffer);
  const frame = (bus: number, id: number, data: Uint8Array, us: number) => {
    const device = deviceOf(id);
    const spec = device?.frames.get((id >>> 6) & 0xf);
    if (!device || !spec) return;
    const size = Math.max(spec.dlc, 8, data.length);
    const buf = size <= padded.length ? padded : new Uint8Array(size);
    buf.fill(0, 0, size);
    buf.set(data);
    const frameData = buf.subarray(0, size);
    const fv = buf === padded ? paddedView : new DataView(buf.buffer);
    const key = bus * 2 ** 32 + id;
    let entries = frameEntries.get(key);
    if (!entries) {
      entries = spec.signals.map((s) => {
        const folder = s.name.endsWith("FAULT") ? "/FAULT/" : s.name.endsWith("WARNING") ? "/WARNING/" : "/";
        return w.entry(`${devicePath(device, bus, id & 0x3f)}${folder}${s.name}`, wpilogType(s), s.description ?? s.unit ?? "");
      });
      frameEntries.set(key, entries);
    }
    spec.signals.forEach((s, i) => {
      const e = entries[i]!;
      const value = signalValue(s, frameData, fv);
      if (e.type === "boolean") w.boolean(e, us, value !== 0 && value !== 0n);
      else if (e.type === "double") w.double(e, us, Number(value));
      else if (e.type === "float") {
        const out = new Uint8Array(4);
        new DataView(out.buffer).setFloat32(0, Number(value), true);
        w.bytes(e, us, out);
      } else {
        const out = new Uint8Array(8);
        new DataView(out.buffer).setBigInt64(0, typeof value === "bigint" ? BigInt.asIntN(64, value) : BigInt(Math.round(value)), true);
        w.bytes(e, us, out);
      }
    });
  };

  const header = (p: Uint8Array, at: number) => {
    if (p.length < 8 || String.fromCharCode(...p.subarray(0, 6)) !== "REVLOG") throw new Error("This REVLOG file is damaged: its header is not a REVLOG header.");
    const major = p[6],
      minor = p[7];
    if (major > SUPPORTED_MAJOR) throw new Error(`This REVLOG uses format version ${major}.${minor}; Studio reads REVLOG formats up to ${SUPPORTED_MAJOR}.x.`);
    format = major;
    if (p.length >= 16) lastUs = u64(at + 8);
  };

  const record = (id: number, at: number, size: number) => {
    const p = bytes.subarray(at, at + size);
    if (format === 0) format = id === RECORD_HEADER ? 2 : 1;
    if (format === 1) {
      if (id === RECORD_PERSISTENT) {
        processed = true;
        for (let pc = 0; pc + 10 <= size; pc += 10) firmware(0, view.getUint32(at + pc, true), p.subarray(pc + 4, pc + 10));
      } else if (id === RECORD_PERIODIC) {
        processed = true;
        for (let pc = 0; pc + 16 <= size; pc += 16) frame(0, view.getUint32(at + pc + 4, true), p.subarray(pc + 8, pc + 16), view.getUint32(at + pc, true) * 1000);
      }
      return;
    }
    processed = true;
    switch (id) {
      case RECORD_HEADER:
        return header(p, at);
      case RECORD_BUS_TABLE: {
        let pc = 0;
        while (pc + 2 <= size) {
          const bus = p[pc];
          const [name, next] = shortString(at + pc + 1);
          busNames.set(bus, name);
          pc = next - at;
        }
        return;
      }
      case RECORD_FIRMWARE: {
        let pc = 0;
        while (pc + 6 <= size) {
          const n = p[pc + 5];
          if (pc + 6 + n > size) break;
          firmware(p[pc], view.getUint32(at + pc + 1, true), p.subarray(pc + 6, pc + 6 + n));
          pc += 6 + n;
        }
        return;
      }
      case RECORD_FRAMES: {
        if (size < 9) return;
        const base = u64(at);
        const bus = p[8];
        let pc = 9;
        while (pc + 7 <= size) {
          const us = base + view.getUint16(at + pc, true);
          const n = p[pc + 6];
          if (pc + 7 + n > size) break;
          frame(bus, view.getUint32(at + pc + 2, true), p.subarray(pc + 7, pc + 7 + n), us);
          if (us > lastUs) lastUs = us;
          pc += 7 + n;
        }
        return;
      }
      case RECORD_ROBOT_STATE: {
        if (size < 16) return;
        const us = u64(at);
        const high = view.getUint32(at + 12, true); // bits 32-63 of the control word
        lastUs = us;
        write("DS:controlWord/enabled", "boolean", ((high >>> 26) & 1) === 1, us);
        write("DS:controlWord/robotMode", "string", ROBOT_MODES[(high >>> 24) & 3], us);
        return;
      }
      case RECORD_MATCH_INFO: {
        if (size < 13) return;
        const us = u64(at);
        write("DS:matchInfo/eventName", "string", shortString(at + 12)[0], us);
        write("DS:matchInfo/matchType", "int64", p[8], us);
        write("DS:matchInfo/matchNumber", "int64", view.getUint16(at + 9, true), us);
        return;
      }
      case RECORD_LOGGER_EVENT: {
        if (size < 10) return;
        const us = u64(at);
        const code = p[8];
        const [detail] = shortString(at + 9);
        const name = LOGGER_EVENTS[code] ?? `event-${code}`;
        write("REV/StatusLogger/Event", "string", detail ? `${name}: ${detail}` : name, us, false);
        return;
      }
      case RECORD_DIAGNOSTICS: {
        if (size < 8) return;
        const us = u64(at);
        for (let pc = 8; pc + 6 <= size; pc += 6) {
          const bus = p[pc];
          if (p[pc + 1] !== 1) continue; // 1: stream overflow
          const total = (dropped.get(bus) ?? 0) + view.getUint32(at + pc + 2, true);
          dropped.set(bus, total);
          write(`REV/StatusLogger/${busName(bus)}/DroppedFrames`, "int64", total, us, false);
        }
        return;
      }
    }
  };

  let at = 0;
  while (at < bytes.length) {
    const flags = bytes[at];
    const idLen = (flags & 3) + 1,
      sizeLen = ((flags >> 2) & 3) + 1;
    let p = at + 1;
    if (p + idLen + sizeLen > bytes.length) break;
    let id = 0,
      size = 0;
    for (let i = 0; i < idLen; i++) id += bytes[p++] * 2 ** (8 * i);
    for (let i = 0; i < sizeLen; i++) size += bytes[p++] * 2 ** (8 * i);
    // A payload over 5 MB, or one running past the end, means the rest of the file is damaged or cut off.
    if (size > 5 * 1024 * 1024 || p + size > bytes.length) break;
    record(id, p, size);
    at = p + size;
  }
  if (!processed) throw new Error("This REVLOG file has no records Studio can read.");
  return w.finish();
}
