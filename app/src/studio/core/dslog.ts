/** FRC Driver Station logs (.dslog, .dsevents), converted to WPILOG with AdvantageScope's field names, so a log
 * reads the same in Studio as in AdvantageScope:
 *
 *   /DSLog/TripTimeMS, /DSLog/PacketLoss, /DSLog/BatteryVoltage, /DSLog/CPUUtilization, /DSLog/CANUtilization,
 *   /DSLog/Status/{Brownout,Watchdog,DSTeleop,DSDisabled,RobotTeleop,RobotAuto,RobotDisabled},
 *   /DSLog/PowerDistributionCurrents (amps per channel), and /DSEvents (event messages).
 *
 * Times are seconds from the start of each file (a .dslog record every 20 ms). Format (version 4, big-endian):
 * AdvantageScope src/hub/dataSources/dslog, https://frcture.readthedocs.io/en/latest/driverstation/logging.html */
import { WPILogWriter } from "./logwriter.ts";

const HEADER = 4 + 8 + 8;
const PERIOD_US = 20_000;
/** Seconds from 1904-01-01 (LabVIEW's epoch) to 1970-01-01, UTC. */
const LABVIEW_EPOCH = 2_082_844_800;
const PD_REV = 33;
const PD_CTRE = 25;

/** The file's version number (Studio reads version 4, written since 2016). */
export const dsVersion = (bytes: Uint8Array) => (bytes.length >= 4 ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(0) : -1);

/** LabVIEW time (whole seconds since 1904, then a 64-bit binary fraction) at `at`, as Unix seconds. */
function labviewTime(v: DataView, at: number) {
  const seconds = Number(v.getBigInt64(at));
  return seconds - LABVIEW_EPOCH + v.getUint32(at + 8) / 2 ** 32 + v.getUint32(at + 12) / 2 ** 64;
}

function check(bytes: Uint8Array, what: string) {
  const version = dsVersion(bytes);
  if (bytes.length < HEADER) throw new Error(`This ${what} file is too short to be a Driver Station log.`);
  if (version !== 4) throw new Error(`This ${what} file is version ${version}; Studio reads Driver Station logs of version 4 (2016 and later).`);
}

/** Header text recording where the log came from and when it started. */
function headerText(dslog: Uint8Array | null, dsevents: Uint8Array | null) {
  const first = dslog ?? dsevents!;
  const start = labviewTime(new DataView(first.buffer, first.byteOffset, first.byteLength), 4);
  const from = dslog && dsevents ? ".dslog + .dsevents" : dslog ? ".dslog" : ".dsevents";
  const when = Number.isFinite(start) && start > 0 ? `, started ${new Date(start * 1000).toISOString()}` : "";
  return `Driver Station log (${from})${when}`;
}

function writeDSLog(w: WPILogWriter, bytes: Uint8Array) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const d = bytes;
  const n = bytes.length;
  const tripTime = w.entry("/DSLog/TripTimeMS", "double"),
    packetLoss = w.entry("/DSLog/PacketLoss", "double"),
    battery = w.entry("/DSLog/BatteryVoltage", "double"),
    cpu = w.entry("/DSLog/CPUUtilization", "double"),
    brownout = w.entry("/DSLog/Status/Brownout", "boolean"),
    watchdog = w.entry("/DSLog/Status/Watchdog", "boolean"),
    dsTeleop = w.entry("/DSLog/Status/DSTeleop", "boolean"),
    dsDisabled = w.entry("/DSLog/Status/DSDisabled", "boolean"),
    robotTeleop = w.entry("/DSLog/Status/RobotTeleop", "boolean"),
    robotAuto = w.entry("/DSLog/Status/RobotAuto", "boolean"),
    robotDisabled = w.entry("/DSLog/Status/RobotDisabled", "boolean"),
    can = w.entry("/DSLog/CANUtilization", "double"),
    currents = w.entry("/DSLog/PowerDistributionCurrents", "double[]");
  const rev = new Float64Array(24),
    ctre = new Float64Array(16),
    none = new Float64Array(0);
  let lastBattery = 0;
  let p = HEADER;
  for (let i = 0; p + 14 <= n; i++) {
    const pdType = d[p + 13];
    // A record cut off at the end of the file is dropped whole.
    if (p + 14 + (pdType === PD_REV ? 33 : pdType === PD_CTRE ? 25 : 0) > n) break;
    const t = i * PERIOD_US;
    const mask = d[p + 5];
    let volts = v.getUint16(p + 2) / 256;
    // The battery voltage sometimes jumps at the end of a log; keep the last real value.
    if (volts > 20) volts = lastBattery;
    else lastBattery = volts;
    w.double(tripTime, t, d[p] * 0.5);
    w.double(packetLoss, t, Math.min(Math.max(v.getInt8(p + 1) * 0.04, 0), 1));
    w.double(battery, t, volts);
    w.double(cpu, t, d[p + 4] * 0.005);
    w.boolean(brownout, t, (mask & 0x80) === 0);
    w.boolean(watchdog, t, (mask & 0x40) === 0);
    w.boolean(dsTeleop, t, (mask & 0x20) === 0);
    w.boolean(dsDisabled, t, (mask & 0x08) === 0);
    w.boolean(robotTeleop, t, (mask & 0x04) === 0);
    w.boolean(robotAuto, t, (mask & 0x02) === 0);
    w.boolean(robotDisabled, t, (mask & 0x01) === 0);
    w.double(can, t, d[p + 6] * 0.005);
    // Wi-Fi signal and bandwidth (bytes 7-9) are not recorded by the Driver Station, so they are skipped.
    p += 14;
    if (pdType === PD_REV) {
      // CAN id, then 27 bytes of 10-bit currents (three per 32 bits, LSB first), then 4 small channels.
      const base = p + 1;
      for (let c = 0; c < 20; c++) {
        const bit = Math.floor(c / 3) * 32 + (c % 3) * 10;
        const at = base + (bit >> 3);
        const word = d[at] | (d[at + 1] << 8) | (d[at + 2] << 16);
        rev[c] = ((word >> (bit & 7)) & 0x3ff) / 8;
      }
      for (let c = 0; c < 4; c++) rev[20 + c] = d[base + 27 + c] / 16;
      w.doubles(currents, t, rev);
      p += 33;
    } else if (pdType === PD_CTRE) {
      // CAN id, then 21 bytes of currents. Read as AdvantageScope reads them (8 bits of each 10-bit field,
      // LSB first), so the two tools show the same numbers.
      const base = p + 1;
      for (let c = 0; c < 16; c++) {
        const bit = Math.floor(c / 6) * 64 + (c % 6) * 10;
        const at = base + (bit >> 3);
        const word = d[at] | (d[at + 1] << 8);
        ctre[c] = ((word >> (bit & 7)) & 0xff) / 8;
      }
      w.doubles(currents, t, ctre);
      p += 25;
    } else {
      w.doubles(currents, t, none);
    }
  }
}

const TAGS = ["<TagVersion>", "<time>", "<count>", "<flags>", "<Code>", "<location>", "<stack>"];

/** An event's text with the Driver Station's tags and bookkeeping fields removed, as AdvantageScope shows it. */
export function cleanEventText(raw: string) {
  let text = raw;
  for (const tag of TAGS) {
    let i = text.indexOf(tag);
    while (i >= 0) {
      const next = text.indexOf("<", i + 1);
      text = next < 0 ? text.slice(0, i) : text.slice(0, i) + text.slice(next);
      i = text.indexOf(tag);
    }
  }
  return text.replaceAll("<message> ", "").replaceAll("<details> ", "").trim();
}

function writeDSEvents(w: WPILogWriter, bytes: Uint8Array) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const events = w.entry("/DSEvents", "string");
  const start = labviewTime(v, 4);
  let p = HEADER;
  while (p + 20 <= bytes.length) {
    const time = labviewTime(v, p);
    const length = v.getInt32(p + 16);
    p += 20;
    if (length < 0 || p + length > bytes.length) break;
    const text = cleanEventText(decoder.decode(bytes.subarray(p, p + length)));
    p += length;
    w.string(events, (time - start) * 1e6, text, false);
  }
}

/** Converts a .dslog, a .dsevents, or both (merged into one log) to a WPILOG file. */
export function convertDSLog(dslog: Uint8Array | null, dsevents: Uint8Array | null): ArrayBuffer {
  if (!dslog && !dsevents) throw new Error("No Driver Station log to open.");
  if (dslog) check(dslog, ".dslog");
  if (dsevents) check(dsevents, ".dsevents");
  // About 13 records per 20 ms cycle, most of them repeats that are dropped.
  const w = new WPILogWriter(headerText(dslog, dsevents), (dslog?.length ?? 0) * 4 + (dsevents?.length ?? 0) * 2);
  if (dslog) writeDSLog(w, dslog);
  if (dsevents) writeDSEvents(w, dsevents);
  return w.finish();
}
