/** Data a WPILOG carries inside other entries, turned into signals of their own when the log is opened:
 *
 * - Embedded vendor logs (AdvantageScope's "universal logging"): a `log:<format>` raw entry whose records,
 *   joined, are a whole log file (`log:hoot`, `log:revlog`, `log:wpilog`, …). Its signals go under the entry's
 *   name, lined up with the parent log as "Add log" does (AdvantageScope's HistoricalDataSource.openRaw and
 *   Log.mergeWith). The entry stays, so "Export original log" can save the file back out.
 * - URCL raw CAN frames, decoded into SPARK signals (urcl.ts).
 *
 * Pure (no DOM), so it runs in the log worker and in tests alike. */
import { indexWPILog, type LogIndex } from "./wpilog.ts";
import { logOf, mergeOffset, writeMerged, type MergePart } from "./merge.ts";
import { toWPILog } from "./convert.ts";
import { WPILogWriter } from "./logwriter.ts";
import { decodeURCL, URCL_TYPES } from "./urcl.ts";
import { readHeader } from "./wpilog.ts";

export interface Expanded {
  buffer: ArrayBuffer;
  index: LogIndex;
  /** Embedded logs Studio could not open, in words for the user. */
  notes: string[];
  /** Entries holding a CTRE Hoot log, which only the host can convert (the store sends them back converted, or
   * says where to open them; see hootChildNote). */
  hoot: string[];
}

export interface ExpandOptions {
  /** Embedded logs already converted to WPILOG, by entry name: only these are attached when given. */
  converted?: Map<string, ArrayBuffer>;
  /** Decode URCL entries (default true). */
  urcl?: boolean;
}

/** The records of an entry joined into one file. */
function joined(bytes: Uint8Array, records: Uint32Array, count: number) {
  let size = 0;
  for (let i = 0; i < count; i++) size += readHeader(bytes, records[i]).size;
  const out = new Uint8Array(size);
  let at = 0;
  for (let i = 0; i < count; i++) {
    const h = readHeader(bytes, records[i]);
    out.set(bytes.subarray(h.payload, h.payload + h.size), at);
    at += h.size;
  }
  return out;
}

/** The log with its embedded logs and URCL frames decoded into signals. Returns the input unchanged (no copy)
 * when it has neither. `depth` stops a log that embeds itself. */
export function expandEmbedded(buffer: ArrayBuffer, index: LogIndex, opts: ExpandOptions = {}, depth = 0): Expanded {
  const children = index.entries.filter((e) => e.type.startsWith("log:") && e.count && (!opts.converted || opts.converted.has(e.name)));
  const hasURCL = opts.urcl !== false && index.entries.some((e) => URCL_TYPES.has(e.type) && e.count);
  const hoot: string[] = [];
  if ((!children.length && !hasURCL) || depth > 2) return { buffer, index, notes: [], hoot };
  const bytes = new Uint8Array(buffer);
  const parent = logOf("log", buffer, index);
  const parts: MergePart[] = [{ name: "log", buffer, index, prefix: "", offset: 0 }];
  const notes: string[] = [];
  for (const e of children) {
    const extension = e.type.slice(4).toLowerCase();
    try {
      let child = opts.converted?.get(e.name);
      if (!child) {
        if (extension === "hoot") {
          hoot.push(e.name);
          continue;
        }
        const file = joined(bytes, e.records, e.count);
        child = toWPILog([{ name: `${e.name.split("/").pop() || "child"}.${extension}`, bytes: file }]).buffer;
      }
      const inner = expandEmbedded(child, indexWPILog(child), {}, depth + 1);
      notes.push(...inner.notes);
      const offset = mergeOffset(parent, logOf(e.name, inner.buffer, inner.index));
      parts.push({ name: e.name, buffer: inner.buffer, index: inner.index, prefix: e.name, offset });
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      notes.push(`${e.name} holds a ${extension} log Studio could not open: ${why}`);
    }
  }
  if (hasURCL) {
    const series = decodeURCL(parent);
    if (series.size) {
      const w = new WPILogWriter("URCL", 1 << 16);
      for (const [name, s] of series) {
        const entry = w.entry(name, s.type, s.metadata);
        for (let i = 0; i < s.t.length; i++) {
          const t = s.t[i] * 1e6,
            v = s.v[i];
          if (s.type === "double") w.double(entry, t, v as number);
          else if (s.type === "boolean") w.boolean(entry, t, v as boolean);
          else if (s.type === "string") w.string(entry, t, v as string);
          else w.bytes(entry, t, v as Uint8Array);
        }
      }
      const urcl = w.finish();
      parts.push({ name: "URCL", buffer: urcl, index: indexWPILog(urcl), prefix: "", offset: 0 });
    }
  }
  if (parts.length === 1) return { buffer, index, notes, hoot };
  const merged = writeMerged(parts).buffer;
  const mergedIndex = indexWPILog(merged);
  // The parent's header and truncation note are the log's own.
  mergedIndex.header = index.header;
  if (index.truncated) mergedIndex.truncated = index.truncated;
  return { buffer: merged, index: mergedIndex, notes, hoot };
}

/** What to tell the person about embedded Hoot logs Studio can't convert here (the web build). */
export const hootChildNote = (names: string[]) =>
  `${names.join(", ")} ${names.length === 1 ? "holds a CTRE Hoot log" : "hold CTRE Hoot logs"}. Studio reads Hoot logs with CTRE's owlet converter in the Mayhem desktop app; to look at ${names.length === 1 ? "it" : "them"} here, right-click the entry, choose “Export original log” and open the saved file in the desktop app.`;
