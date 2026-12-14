import { indexWPILog } from "./core/wpilog.ts";
import { toWPILog, type LogFile } from "./core/convert.ts";
import { mergeLogs, type MergeSource } from "./core/mergeJob.ts";
import { exportBuffer, type ExportOptions } from "./core/export.ts";
import { expandEmbedded } from "./core/embedded.ts";
import { unpackLog } from "./core/unpack.ts";

interface Request {
  id: number;
  buffer: ArrayBuffer;
  /** The file name, which picks the format when the content has no signature (.dslog, .csv, …). */
  name?: string;
  gzip?: boolean;
  /** Files opened together with this one: the other half of a .dslog/.dsevents pair. */
  extra?: { name: string; buffer: ArrayBuffer }[];
  /** "Add log": merge these logs (each a list of files) into `base` (the open log), or into one another. */
  /** "Export data": a copy of the open log, written out as the options say. */
  exportJob?: { name: string; buffer: ArrayBuffer; options: ExportOptions };
  merge?: { base?: { name: string; buffer: ArrayBuffer; sources: MergeSource[]; shift: number }; logs: { name: string; buffer: ArrayBuffer }[][] };
  /** Embedded logs the host converted (CTRE Hoot, which only the desktop app reads): attach them to the open log
   * under their entries' names. */
  embed?: { buffer: ArrayBuffer; children: { name: string; buffer: ArrayBuffer }[] };
}

async function file(name: string, buffer: ArrayBuffer): Promise<LogFile> {
  return { name, bytes: await unpackLog(new Uint8Array(buffer)) };
}

/** Converts a log to WPILOG when it is another format, indexes it off the main thread, and hands the bytes and
 * the index back without copying them. */
self.onmessage = async (event: MessageEvent<Request>) => {
  const { id, name = "log.wpilog", extra = [] } = event.data;
  try {
    if (event.data.exportJob) {
      const { name: logName, buffer, options } = event.data.exportJob;
      const result = exportBuffer(logName, buffer, options);
      (self as unknown as Worker).postMessage({ id, result }, typeof result === "string" ? [] : [result.buffer as ArrayBuffer]);
      return;
    }
    if (event.data.embed) {
      const started = performance.now();
      const { buffer: base, children } = event.data.embed;
      const { buffer, index, notes } = expandEmbedded(base, indexWPILog(base), { converted: new Map(children.map((c) => [c.name, c.buffer])), urcl: false });
      const ms = performance.now() - started;
      (self as unknown as Worker).postMessage({ id, index, buffer, ms, notes, format: "wpilog" }, [buffer, ...index.entries.map((e) => e.records.buffer as ArrayBuffer)]);
      return;
    }
    if (event.data.merge) {
      const started = performance.now();
      const { base, logs } = event.data.merge;
      const result = mergeLogs({ base, logs: await Promise.all(logs.map((files) => Promise.all(files.map((f) => file(f.name, f.buffer))))) });
      const ms = performance.now() - started;
      (self as unknown as Worker).postMessage({ id, ...result, ms, format: "wpilog" }, [result.buffer, ...result.index.entries.map((e) => e.records.buffer as ArrayBuffer)]);
      return;
    }
    const files = await Promise.all([file(name, event.data.buffer), ...extra.map((f) => file(f.name, f.buffer))]);
    const started = performance.now();
    const converted = toWPILog(files);
    const { buffer, index, notes, hoot } = expandEmbedded(converted.buffer, indexWPILog(converted.buffer));
    const ms = performance.now() - started;
    (self as unknown as Worker).postMessage({ id, index, buffer, ms, format: converted.format, notes, hoot }, [buffer, ...index.entries.map((e) => e.records.buffer as ArrayBuffer)]);
  } catch (error) {
    (self as unknown as Worker).postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
