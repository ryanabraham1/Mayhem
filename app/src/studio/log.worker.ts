import { indexWPILog } from "./core/wpilog.ts";
import { isGzip, toWPILog, type LogFile } from "./core/convert.ts";
import { mergeLogs, type MergeSource } from "./core/mergeJob.ts";
import { exportBuffer, type ExportOptions } from "./core/export.ts";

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
}

const gunzip = async (buffer: ArrayBuffer) => new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();

async function file(name: string, buffer: ArrayBuffer): Promise<LogFile> {
  const bytes = new Uint8Array(buffer);
  return { name, bytes: isGzip(bytes) ? new Uint8Array(await gunzip(buffer)) : bytes };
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
    const { buffer, format } = toWPILog(files);
    const index = indexWPILog(buffer);
    const ms = performance.now() - started;
    (self as unknown as Worker).postMessage({ id, index, buffer, ms, format }, [buffer, ...index.entries.map((e) => e.records.buffer as ArrayBuffer)]);
  } catch (error) {
    (self as unknown as Worker).postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
