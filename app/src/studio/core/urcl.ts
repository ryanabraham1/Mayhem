/** URCL (REV's Unofficial REV-Compatible Logger) entries in a WPILOG, decoded into one signal per SPARK value, as
 * AdvantageScope does (src/hub/dataSources/schema/URCLSchema.ts for revision 3, URCLSchemaLegacy.ts for
 * revisions 1 and 2). URCL logs raw CAN frames: `URCL/Raw/Periodic` (14-byte records: a millisecond timestamp, the
 * CAN message id, 8 data bytes), `URCL/Raw/Persistent` (firmware and model frames) and `URCL/Raw/Aliases` (JSON:
 * device id → name). The decoded signals go under the URCL root, `URCL/<alias or Spark-<id>>/<Signal>`. */
import type { LogData } from "./source.ts";
import { SPARK_FRAMES_2025, SPARK_FRAMES_2026, type SparkFrame, type SparkSignal } from "./urclFrames.ts";

export const URCL_TYPES = new Set(["URCL", "URCLr2_periodic", "URCLr3_periodic"]);

const PERSISTENT_SIZE = 8;
const PERIODIC_SIZE = 14;
const DECODER = new TextDecoder();

export type URCLType = "double" | "boolean" | "string" | "raw";
export interface URCLSeries {
  type: URCLType;
  metadata: string;
  t: number[];
  v: (number | boolean | string | Uint8Array)[];
}

/** Signals by name, filled in time order per record (frames in one record can be out of order, so sort before
 * writing). Remembers each signal's latest value for values derived from others. */
class Collector {
  series = new Map<string, URCLSeries>();
  put(name: string, type: URCLType, t: number, v: number | boolean | string | Uint8Array, metadata = "") {
    let s = this.series.get(name);
    if (!s) this.series.set(name, (s = { type, metadata, t: [], v: [] }));
    if (s.type !== type) return;
    s.t.push(t);
    s.v.push(v);
  }
  /** The value written last at or before `t`, else `fallback`. */
  latest(name: string, t: number, fallback: number) {
    const s = this.series.get(name);
    if (!s) return fallback;
    for (let i = s.t.length - 1; i >= 0; i--) if (s.t[i] <= t) return typeof s.v[i] === "number" ? (s.v[i] as number) : fallback;
    return fallback;
  }
}

/** The bytes of a raw entry in effect at `t` (AdvantageScope's getOrDefault), or null. */
function rawAt(log: LogData, name: string, t: number): Uint8Array | null {
  const e = log.entry(name);
  if (!e) return null;
  const i = log.indexAt(e.key, t);
  if (i < 0) return null;
  const v = log.decode(e.key, i);
  return v instanceof Uint8Array ? v : typeof v === "string" ? new TextEncoder().encode(v) : null;
}

function aliases(log: LogData, name: string, t: number): Record<string, string> {
  const raw = rawAt(log, name, t);
  try {
    const parsed = JSON.parse(raw ? DECODER.decode(raw) : "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** A frame signal's value: its bits (LSB first, little-endian), signed or float as its type says, scaled and
 * clamped to its decoded range (REV's getCanSignalValue). */
export function sparkSignal(s: SparkSignal, data: Uint8Array): number | boolean {
  const [, type, bit, bits, scale, offset, min, max] = s;
  let word = BigInt(0);
  for (let i = 0; i < 8 && i < data.length; i++) word |= BigInt(data[i]) << BigInt(i * 8);
  const raw = (word >> BigInt(bit)) & ((BigInt(1) << BigInt(bits)) - BigInt(1));
  if (type === "boolean") return raw === BigInt(1);
  let value: number;
  if (type === "float") {
    const v = new DataView(new ArrayBuffer(4));
    v.setUint32(0, Number(raw), true);
    value = v.getFloat32(0, true);
  } else if (type === "double") {
    const v = new DataView(new ArrayBuffer(8));
    v.setBigUint64(0, raw, true);
    value = v.getFloat64(0, true);
  } else if (type === "int" && raw >> BigInt(bits - 1)) value = Number(raw - (BigInt(1) << BigInt(bits)));
  else value = Number(raw);
  let result = value * scale + offset;
  if (min !== null && result < min) result = min;
  if (max !== null && result > max) result = max;
  return result;
}

const FIRMWARE_API = (9 << 4) | 8; // GET_FIRMWARE_VERSION: api class 9, index 8
const PERIODIC_API_CLASS = 46;

/** Revision 3 (URCL 2025+): SPARK firmware 25 and later, decoded with REV's frame specifications. */
function revision3(log: LogData, key: string, out: Collector) {
  const e = log.entry(key)!;
  const root = key.slice(0, key.length - "Raw/Periodic".length);
  for (let r = 0; r < e.count; r++) {
    const timestamp = log.times(e.key)[r];
    const value = log.decode(e.key, r);
    if (!(value instanceof Uint8Array)) continue;
    const devices: Record<string, { alias?: string; major?: number }> = {};
    for (const [id, alias] of Object.entries(aliases(log, `${root}Raw/Aliases`, timestamp))) devices[id] = { alias: String(alias) };
    const persistent = rawAt(log, `${root}Raw/Persistent`, timestamp);
    if (!persistent) continue;
    const pv = new DataView(persistent.buffer, persistent.byteOffset, persistent.byteLength);
    for (let p = 0; p + PERSISTENT_SIZE <= persistent.length; p += PERSISTENT_SIZE) {
      const id = pv.getUint16(p, true);
      const device = String(id & 0x3f);
      devices[device] ??= {};
      if (((id >> 6) & 0x3ff) === FIRMWARE_API) devices[device].major = persistent[p + 2];
    }
    const nameOf = (id: string) => devices[id].alias ?? `Spark-${id}`;
    for (const id of Object.keys(devices)) if (devices[id].major !== undefined) out.put(`${root}${nameOf(id)}/Firmware`, "string", timestamp, String(devices[id].major));
    const view = new DataView(value.buffer, value.byteOffset, value.byteLength);
    for (let p = 0; p + PERIODIC_SIZE <= value.length; p += PERIODIC_SIZE) {
      const t = view.getUint32(p, true) / 1e3;
      const id = view.getUint16(p + 4, true);
      const data = value.slice(p + 6, p + 14);
      const device = String(id & 0x3f);
      const major = devices[device]?.major;
      if (major === undefined || major < 25 || ((id >> 10) & 0x3f) !== PERIODIC_API_CLASS) continue;
      const index = (id >> 6) & 0xf;
      const deviceKey = root + nameOf(device);
      out.put(`${deviceKey}/PeriodicFrame/${index}`, "raw", t, data);
      const frames: SparkFrame[] = major >= 26 ? SPARK_FRAMES_2026 : SPARK_FRAMES_2025;
      const frame = frames[index];
      if (!frame) continue;
      let applied: number | null = null,
        voltage: number | null = null,
        current: number | null = null;
      for (const s of frame.signals) {
        const [name, type, , , , , , , description] = s;
        if (name.includes("Reserved")) continue;
        const group = name.includes("Fault") ? "Fault/" : name.includes("Warning") ? "Warning/" : "";
        let signal = name.replaceAll(" ", "");
        if (signal === "Current") signal = "CurrentOutput";
        else if (signal === "Voltage") signal = "InputVoltage";
        const x = sparkSignal(s, data);
        const meta = description ? JSON.stringify({ description }) : "";
        if (type === "boolean") out.put(`${deviceKey}/${group}${signal}`, "boolean", t, x as boolean, meta);
        else out.put(`${deviceKey}/${group}${signal}`, "double", t, x as number, meta);
        if (signal === "AppliedOutput") applied = x as number;
        else if (signal === "InputVoltage") voltage = x as number;
        else if (signal === "CurrentOutput") current = x as number;
      }
      // AdvantageScope's derived values, at the record's time as it writes them.
      if (applied !== null && voltage !== null && voltage > 0)
        out.put(`${deviceKey}/AppliedOutputVoltage`, "double", timestamp, applied * voltage, JSON.stringify({ description: "Calculated by AdvantageScope. The estimated voltage output based on the applied output (duty cycle) and input voltage of the Spark." }));
      if (current !== null && applied !== null)
        out.put(`${deviceKey}/CurrentInput`, "double", timestamp, Math.abs(current * applied), JSON.stringify({ description: "Calculated by AdvantageScope. The input (supply) current based on the applied output (duty cycle) and output (stator) current of the Spark." }));
    }
  }
}

// Revisions 1 and 2 (URCL 2023–2024): SPARK MAX/Flex firmware before 25, with hand-written frame layouts.
const LEGACY_FIRMWARE_API = 0x98;
const LEGACY_MODEL_API = 0x300 | 155;
const LEGACY_PERIODIC_API_CLASS = 6;
const MODELS: Record<number, string> = { 0x2158: "SparkMax", 0x2159: "SparkFlex" };
const FAULTS = ["Brownout", "OverCurrent", "WatchdogReset", "MotorTypeFault", "SensorFault", "Stall", "EEPROMFault", "CANTXFault", "CANRXFault", "HasReset", "GateDriverFault", "OtherFault", "SoftLimitForward", "SoftLimitReverse", "HardLimitForward", "HardLimitReverse"];
interface LegacyDevice {
  alias?: string;
  model?: string;
  firmware?: { major: number; minor: number; build: number };
}

function readPersistentLegacy(bytes: Uint8Array, from: number, to: number, devices: Record<string, LegacyDevice>) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let p = from; p + PERSISTENT_SIZE <= to; p += PERSISTENT_SIZE) {
    const id = v.getUint16(p, true);
    const device = String(id & 0x3f);
    devices[device] ??= {};
    const api = (id >> 6) & 0x3ff;
    if (api === LEGACY_FIRMWARE_API) devices[device].firmware = { major: bytes[p + 2], minor: bytes[p + 3], build: v.getUint16(p + 4) };
    else if (api === LEGACY_MODEL_API) {
      const parameter = v.getUint32(p + 2, true);
      devices[device].model = bytes[p + 7] === 0 && MODELS[parameter] ? MODELS[parameter] : "SparkMax";
    }
  }
}

function legacyFrame(out: Collector, key: string, t: number, data: Uint8Array, index: number, d: LegacyDevice) {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const num = (name: string, x: number) => out.put(`${key}/${name}`, "double", t, x);
  const bool = (name: string, x: boolean) => out.put(`${key}/${name}`, "boolean", t, x);
  switch (index) {
    case 0: {
      const applied = v.getInt16(0, true) / 32767;
      const faults = v.getUint16(2, true),
        sticky = v.getUint16(4, true),
        bits = v.getUint8(6);
      num("AppliedOutput", applied);
      const bus = out.latest(`${key}/BusVoltage`, t, 0);
      if (bus > 0) num("AppliedOutputVoltage", applied * bus);
      FAULTS.forEach((name, i) => {
        bool(`Fault/${name}`, (faults & (1 << i)) !== 0);
        bool(`StickyFault/${name}`, (sticky & (1 << i)) !== 0);
      });
      bool("SensorInvert", (bits & 0x01) !== 0);
      bool("MotorInvert", (bits & 0x02) !== 0);
      bool("IsBrushless", (bits & 0x10) !== 0);
      bool("IsFollower", (bits & 0x20) !== 0);
      return;
    }
    case 1: {
      const temperature = v.getUint8(4);
      num("MotorVelocityRPM", v.getFloat32(0, true));
      if (temperature > 0) num("MotorTemperatureC", temperature);
      num("BusVoltage", ((v.getUint8(5) & 0xff) | ((v.getUint8(6) & 0x0f) << 8)) / 128);
      num("MotorCurrentAmps", ((v.getUint16(6, true) >> 4) & 0x0fff) / 32);
      return;
    }
    case 2: {
      let position = v.getFloat32(0, true);
      let iAccum: number | undefined;
      if (d.firmware!.major < 24) iAccum = v.getFloat32(4, true);
      else if (d.model === "SparkFlex") {
        position = Math.trunc(position);
        position += Math.sign(position) * (v.getUint16(4, true) / (1 << 16));
      }
      num("MotorPositionRotations", position);
      if (iAccum !== undefined) num("IAccum", iAccum);
      return;
    }
    case 3: {
      const voltageRaw = v.getUint8(0) | ((v.getUint8(1) & 0x03) << 8);
      let velocityRaw = (v.getUint32(1, true) >> 2) & 0x3fffff;
      if ((velocityRaw >> 21) & 0x01) velocityRaw -= 1 << 22;
      num("AnalogSensor/Voltage", (voltageRaw / (1 << 8)) * (d.model === "SparkFlex" ? 5 / 3.3 : 1));
      num("AnalogSensor/Velocity", velocityRaw / 128);
      num("AnalogSensor/Position", v.getFloat32(4, true));
      return;
    }
    case 4: {
      const name = d.model === "SparkFlex" ? "ExternalEncoder" : "AlternateEncoder";
      num(`${name}/VelocityRPM`, v.getFloat32(0, true));
      num(`${name}/PositionRotations`, v.getFloat32(4, true));
      return;
    }
    case 5:
      num("AbsoluteEncoder/PositionRotations", v.getFloat32(0, true));
      num("AbsoluteEncoder/PositionRotationsNoOffset", v.getUint16(4, true) / (1 << 16));
      return;
    case 6:
      num("AbsoluteEncoder/VelocityRPM", v.getFloat32(0, true));
      num("AbsoluteEncoder/Frequency", v.getUint16(4, true));
      return;
    case 7:
      num("IAccum", v.getFloat32(0, true));
  }
}

function legacyPeriodic(out: Collector, bytes: Uint8Array, from: number, to: number, devices: Record<string, LegacyDevice>, keyOf: (device: string) => string) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let p = from; p + PERIODIC_SIZE <= to; p += PERIODIC_SIZE) {
    const t = v.getUint32(p, true) / 1e3;
    const id = v.getUint16(p + 4, true);
    const data = bytes.slice(p + 6, p + 14);
    const device = String(id & 0x3f);
    const d = devices[device];
    if (!d?.model || !d.firmware || ((id >> 10) & 0x3f) !== LEGACY_PERIODIC_API_CLASS) continue;
    const index = (id >> 6) & 0xf;
    const key = keyOf(device);
    out.put(`${key}/PeriodicFrame/${index}`, "raw", t, data);
    legacyFrame(out, key, t, data, index, d);
  }
}

const firmwareText = (d: LegacyDevice) => `${d.firmware!.major}.${d.firmware!.minor}.${d.firmware!.build}`;

function revision2(log: LogData, key: string, out: Collector) {
  const e = log.entry(key)!;
  const root = key.slice(0, key.length - "Raw/Periodic".length);
  for (let r = 0; r < e.count; r++) {
    const timestamp = log.times(e.key)[r];
    const value = log.decode(e.key, r);
    if (!(value instanceof Uint8Array)) continue;
    const devices: Record<string, LegacyDevice> = {};
    for (const [id, alias] of Object.entries(aliases(log, `${root}Raw/Aliases`, timestamp))) devices[id] = { alias: String(alias) };
    const persistent = rawAt(log, `${root}Raw/Persistent`, timestamp);
    if (!persistent) continue;
    readPersistentLegacy(persistent, 0, persistent.length, devices);
    const nameOf = (id: string) => devices[id].alias ?? `${devices[id].model}-${id}`;
    for (const id of Object.keys(devices)) if (devices[id].model && devices[id].firmware) out.put(`${root}${nameOf(id)}/Firmware`, "string", timestamp, firmwareText(devices[id]));
    legacyPeriodic(out, value, 0, value.length, devices, (id) => root + nameOf(id));
  }
}

function revision1(log: LogData, key: string, out: Collector) {
  const e = log.entry(key)!;
  for (let r = 0; r < e.count; r++) {
    const timestamp = log.times(e.key)[r];
    const value = log.decode(e.key, r);
    if (!(value instanceof Uint8Array) || value.length < 8) continue;
    const v = new DataView(value.buffer, value.byteOffset, value.byteLength);
    const persistentCount = v.getUint32(0, true),
      periodicCount = v.getUint32(4, true);
    const devices: Record<string, LegacyDevice> = {};
    const periodicStart = 8 + persistentCount * PERSISTENT_SIZE;
    readPersistentLegacy(value, 8, Math.min(value.length, periodicStart), devices);
    for (const id of Object.keys(devices)) if (devices[id].model && devices[id].firmware) out.put(`${key}/${devices[id].model}-${id}/Firmware`, "string", timestamp, firmwareText(devices[id]));
    legacyPeriodic(out, value, periodicStart, Math.min(value.length, periodicStart + periodicCount * PERIODIC_SIZE), devices, (id) => `${key}/${devices[id].model}-${id}`);
  }
}

/** Every URCL entry of a log, decoded into signals by name (time-sorted). Empty when the log has none. */
export function decodeURCL(log: LogData): Map<string, URCLSeries> {
  const out = new Collector();
  for (const e of log.entries) {
    if (!URCL_TYPES.has(e.type) || !e.count) continue;
    try {
      if (e.type === "URCLr3_periodic") {
        if (e.name.endsWith("Raw/Periodic")) revision3(log, e.key, out);
      } else if (e.type === "URCLr2_periodic") {
        if (e.name.endsWith("Raw/Periodic")) revision2(log, e.key, out);
      } else revision1(log, e.key, out);
    } catch {
      // A malformed URCL record ends that entry's decoding; what was decoded before it stays.
    }
  }
  for (const s of out.series.values()) {
    const order = s.t.map((_, i) => i).sort((a, b) => s.t[a] - s.t[b] || a - b);
    s.t = order.map((i) => s.t[i]);
    s.v = order.map((i) => s.v[i]);
  }
  return out.series;
}
