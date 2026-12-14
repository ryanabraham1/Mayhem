/** The log worker's "add logs" job: converts and indexes the new files, lines each up with the open log, and
 * writes one merged WPILOG. Pure (no DOM), so it runs in the worker and in tests alike. */
import { indexWPILog, type LogIndex } from "./wpilog.ts";
import { toWPILog, type LogFile } from "./convert.ts";
import { logOf, mergeOffset, writeMerged, type MergePart } from "./merge.ts";
import { expandEmbedded } from "./embedded.ts";

export interface MergeSource {
  name: string;
  /** `/Log1`…, or "" for the log that keeps its own names. */
  prefix: string;
  /** Seconds added to its timestamps to line it up. */
  offset: number;
}

export interface MergeRequest {
  /** The log already open (as WPILOG), kept under its own names; absent when several files open at once. */
  base?: { name: string; buffer: ArrayBuffer; sources: MergeSource[]; shift: number };
  /** Each new log: its files (a .dslog with its .dsevents, or one file). */
  logs: LogFile[][];
}

export interface MergeResult {
  buffer: ArrayBuffer;
  index: LogIndex;
  sources: MergeSource[];
  /** Seconds every timestamp was moved later to keep them all at or after zero. */
  shift: number;
}

export function mergeLogs(req: MergeRequest): MergeResult {
  const parts: MergePart[] = [];
  const sources: MergeSource[] = [];
  let target: ReturnType<typeof logOf> | null = null;
  let next = 0;
  let baseShift = 0;
  if (req.base) {
    const index = indexWPILog(req.base.buffer);
    parts.push({ name: req.base.name, buffer: req.base.buffer, index, prefix: "", offset: 0 });
    sources.push(...(req.base.sources.length ? req.base.sources : [{ name: req.base.name, prefix: "", offset: 0 }]));
    target = logOf(req.base.name, req.base.buffer, index);
    // AdvantageScope numbers added logs after the ones already open: the first log is Log0 (unprefixed here).
    next = Math.max(1, ...sources.map((s) => Number(/\d+$/.exec(s.prefix)?.[0] ?? 0) + 1));
    baseShift = req.base.shift;
  }
  for (const files of req.logs) {
    const converted = toWPILog(files);
    const { buffer, index } = expandEmbedded(converted.buffer, indexWPILog(converted.buffer));
    const log = logOf(files[0].name, buffer, index);
    const offset = target ? mergeOffset(target, log) : 0;
    const prefix = `/Log${next++}`;
    parts.push({ name: files[0].name, buffer, index, prefix, offset });
    // Offsets are reported against the first log's original clock.
    sources.push({ name: files[0].name, prefix, offset: offset - baseShift });
    target ??= log;
  }
  const { buffer, shift } = writeMerged(parts);
  return { buffer, index: indexWPILog(buffer), sources, shift: baseShift + shift };
}
