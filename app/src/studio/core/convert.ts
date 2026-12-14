/** Every log format Studio opens, recognised by content where the format has a signature and by file extension
 * otherwise. Formats other than WPILOG are converted to a WPILOG buffer (in the log worker), so every view works
 * on them unchanged. */
import { isWPILog } from "./wpilog.ts";
import { convertDSLog, dsVersion } from "./dslog.ts";
import { convertCSV } from "./csvlog.ts";
import { convertRLOG, isRLog } from "./rlog.ts";
import { convertREVLOG, isRevLog } from "./revlog.ts";
import { convertRoadRunner, isRoadRunnerLog } from "./roadrunner.ts";

export type LogFormat = "wpilog" | "dslog" | "dsevents" | "csv" | "rlog" | "revlog" | "hoot" | "wpilogxz" | "roadrunner" | "unknown";

/** The `accept` list for log file pickers. */
export const LOG_FILE_ACCEPT = ".wpilog,.gz,.dslog,.dsevents,.csv,.rlog,.revlog,.hoot,.wpilogxz,.xz,.log";

export const FORMAT_LABEL: Record<LogFormat, string> = {
  wpilog: "WPILOG",
  dslog: "Driver Station log",
  dsevents: "Driver Station events",
  csv: "CSV",
  rlog: "AdvantageKit RLOG",
  revlog: "REVLOG",
  hoot: "CTRE Hoot",
  wpilogxz: "xz-compressed WPILOG",
  roadrunner: "Road Runner log",
  unknown: "unknown",
};

/** The file name without a trailing `.gz`, lower case. */
const bare = (name: string) => name.toLowerCase().replace(/\.gz$/, "");
const extension = (name: string) => {
  const b = bare(name);
  const dot = b.lastIndexOf(".");
  return dot < 0 ? "" : b.slice(dot + 1);
};

export const isGzip = (bytes: Uint8Array) => bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
/** xz's magic bytes, FD 37 7A 58 5A 00: a .wpilogxz (the log worker decompresses it before reading). */
export const isXz = (bytes: Uint8Array) => bytes.length >= 6 && bytes[0] === 0xfd && bytes[1] === 0x37 && bytes[2] === 0x7a && bytes[3] === 0x58 && bytes[4] === 0x5a && bytes[5] === 0;

/** The format of a (decompressed) file. */
export function detectFormat(name: string, bytes: Uint8Array): LogFormat {
  if (isWPILog(bytes)) return "wpilog";
  if (isXz(bytes)) return "wpilogxz";
  if (isRoadRunnerLog(bytes)) return "roadrunner";
  switch (extension(name)) {
    case "wpilog":
      return "wpilog";
    case "dslog":
      return "dslog";
    case "dsevents":
      return "dsevents";
    case "csv":
      return "csv";
    case "rlog":
      return "rlog";
    case "revlog":
      return "revlog";
    case "hoot":
      return "hoot";
    case "wpilogxz":
      return "wpilogxz";
    case "log":
      return "roadrunner";
  }
  if (isRLog(bytes)) return "rlog";
  if (isRevLog(bytes)) return "revlog";
  if (dsVersion(bytes) === 4) return new TextDecoder().decode(bytes.subarray(40, 52)) === "<TagVersion>" ? "dsevents" : "dslog";
  if (/^﻿?timestamp,/i.test(new TextDecoder().decode(bytes.subarray(0, 16)))) return "csv";
  return "unknown";
}

/** The other half of a Driver Station log pair: `x.dslog` ↔ `x.dsevents`. */
export function dsPartner(name: string): string | null {
  const m = /^(.*)\.(dslog|dsevents)$/i.exec(name);
  return m ? `${m[1]}.${m[2].toLowerCase() === "dslog" ? "dsevents" : "dslog"}` : null;
}

export interface LogFile {
  name: string;
  bytes: Uint8Array;
}

/** Why a file can't be opened, in words for the user. */
function unsupported(format: LogFormat, name: string): string {
  switch (format) {
    case "hoot":
      // The store converts Hoot logs through the host first (studio/hoot.ts); this is reached only without one.
      return `${name} is a CTRE Hoot log. Studio reads Hoot logs with CTRE's owlet converter, which runs in the Mayhem desktop app: open the log there, or export it to WPILOG first (owlet "${name}" out.wpilog -f wpilog) and open the .wpilog.`;
    case "wpilogxz":
      return `${name} is an xz-compressed WPILOG, but Studio couldn't read a WPILOG inside it.`;
    default:
      return `Studio can't tell what kind of log ${name} is. It opens WPILOG (.wpilog, .wpilog.gz, .wpilogxz), Driver Station (.dslog, .dsevents), CSV, AdvantageKit RLOG, REVLOG, Road Runner (.log) and CTRE Hoot files.`;
  }
}

/** The file set as one WPILOG buffer: a WPILOG is returned as it is; any other format is converted. A .dslog and
 * .dsevents in the set are merged into one log, as AdvantageScope does; other extra files are ignored. */
export function toWPILog(files: LogFile[]): { buffer: ArrayBuffer; format: LogFormat } {
  if (!files.length) throw new Error("No log to open.");
  const typed = files.map((f) => ({ ...f, format: detectFormat(f.name, f.bytes) }));
  const dslog = typed.find((f) => f.format === "dslog");
  const dsevents = typed.find((f) => f.format === "dsevents");
  const primary = typed[0];
  if (primary.format === "dslog" || primary.format === "dsevents") return { buffer: convertDSLog(dslog?.bytes ?? null, dsevents?.bytes ?? null), format: primary.format };
  const { bytes, name, format } = primary;
  switch (format) {
    case "wpilog": {
      const b = bytes.buffer as ArrayBuffer;
      return { buffer: bytes.byteOffset === 0 && bytes.byteLength === b.byteLength ? b : (b.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer), format };
    }
    case "csv":
      return { buffer: convertCSV(bytes), format };
    case "rlog":
      return { buffer: convertRLOG(bytes), format };
    case "revlog":
      return { buffer: convertREVLOG(bytes), format };
    case "roadrunner":
      return { buffer: convertRoadRunner(bytes), format };
    default:
      throw new Error(unsupported(format, name));
  }
}

/** Which of several picked or dropped files to open: the first file, plus, when it is half of a Driver Station
 * log, the other half (the file with the same base name, else any file of the other kind). Returns indexes. */
export function chooseLogFiles(names: string[]): { primary: number; extra: number[] } {
  const kind = (n: string) => (/\.dslog$/i.test(n) ? "dslog" : /\.dsevents$/i.test(n) ? "dsevents" : null);
  const first = kind(names[0] ?? "");
  if (!first) return { primary: 0, extra: [] };
  const partner = dsPartner(names[0])!.toLowerCase();
  let other = names.findIndex((n) => n.toLowerCase() === partner);
  if (other < 0) other = names.findIndex((n) => kind(n) !== null && kind(n) !== first);
  return { primary: 0, extra: other < 0 ? [] : [other] };
}
