/** CSV logs, converted to WPILOG. Reads both formats AdvantageScope exports and opens
 * (src/hub/dataSources/csv/CSVDecoder.ts):
 *
 *   table: `Timestamp,<key>,<key>,…` then one row per time, a value per key;
 *   list:  `Timestamp,Key,Value` then one row per value.
 *
 * Timestamps are seconds. Values are read the way AdvantageScope writes them: JSON (numbers, booleans, quoted
 * strings), arrays as `[a; b; c]`, raw bytes as `0a-1b-ff` or `(empty)`. Objects become one signal per field
 * (`key/field`). Studio is more forgiving than AdvantageScope: empty cells are skipped, an unquoted value that
 * is not JSON is read as text, and quoted cells ("a, b") are allowed. */
import { encodeValue } from "./live.ts";
import { WPILogWriter } from "./logwriter.ts";

const RAW = /^([0-9a-f]{2}-)+[0-9a-f]{2}(-\.\.\.)?$/;
const BYTE = /^[0-9a-f]{2}$/;

/** Splits one CSV row. AdvantageScope writes JSON cells with no commas in them (`"text"` stays a JSON string),
 * so a plain split is tried first; CSV quoting ("a, b") is used only when that gives the wrong column count. */
function cells(row: string, columns = 0): string[] {
  const plain = row.split(",");
  if (!row.includes('"') || plain.length === columns) return plain;
  const out: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < row.length; i++) {
    const c = row[i];
    if (quoted) {
      if (c === '"' && row[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === ",") {
      out.push(cell);
      cell = "";
    } else cell += c;
  }
  out.push(cell);
  return out;
}

const hexBytes = (text: string) => Uint8Array.from(text.split("-").filter((b) => b !== "..."), (b) => parseInt(b, 16));

class CsvSink {
  /** The array type each key last had, for reading `[]` as the right kind of empty array. */
  private arrayType = new Map<string, string>();
  private w: WPILogWriter;
  constructor(w: WPILogWriter) {
    this.w = w;
  }

  put(key: string, t: number, raw: string) {
    const text = raw.trim();
    if (text === "") return;
    // Fast paths for the common cells, before the general JSON read.
    const c = text.charCodeAt(0);
    if ((c >= 48 && c <= 57) || c === 45) {
      const n = Number(text);
      if (!Number.isNaN(n)) return this.w.double(this.w.entry(key, "double"), t, n);
    } else if (text === "true" || text === "false") return this.w.boolean(this.w.entry(key, "boolean"), t, text === "true");
    else if (c === 34 && text.length > 1 && text.endsWith('"') && !text.includes("\\") && text.indexOf('"', 1) === text.length - 1)
      return this.w.string(this.w.entry(key, "string"), t, text.slice(1, -1));
    if (text === "(empty)") return this.w.bytes(this.w.entry(key, "raw"), t, new Uint8Array());
    if (RAW.test(text)) return this.w.bytes(this.w.entry(key, "raw"), t, hexBytes(text));
    if (text.startsWith("[") && text.endsWith("]")) {
      const inner = text.slice(1, -1);
      const parts = inner.length === 0 ? [] : inner.split(/;\s*/);
      if (parts.at(-1) === "...") parts.pop();
      try {
        return this.value(key, t, parts.map((p) => JSON.parse(p) as unknown));
      } catch {
        // Not JSON items: fall through and read the cell as a whole.
      }
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      if (BYTE.test(text)) return this.w.bytes(this.w.entry(key, "raw"), t, Uint8Array.of(parseInt(text, 16)));
      value = text;
    }
    this.value(key, t, value);
  }

  private value(key: string, t: number, value: unknown) {
    const w = this.w;
    if (value === null || value === undefined) return;
    if (typeof value === "number") return w.double(w.entry(key, "double"), t, value);
    if (typeof value === "boolean") return w.boolean(w.entry(key, "boolean"), t, value);
    if (typeof value === "string") return w.string(w.entry(key, "string"), t, value);
    if (Array.isArray(value)) {
      const every = (kind: string) => value.every((x) => typeof x === kind);
      const type = value.length === 0 ? (this.arrayType.get(key) ?? "double[]") : every("number") ? "double[]" : every("boolean") ? "boolean[]" : every("string") ? "string[]" : null;
      if (type) {
        this.arrayType.set(key, type);
        return w.bytes(w.entry(key, type), t, encodeValue(type, value)!);
      }
      // Mixed items: a length and one signal per item, as AdvantageScope stores them.
      w.double(w.entry(`${key}/length`, "double"), t, value.length);
      value.forEach((item, i) => this.value(`${key}/${i}`, t, item));
      return;
    }
    if (typeof value === "object") for (const [k, v] of Object.entries(value)) this.value(`${key}/${k}`, t, v);
  }
}

/** Converts AdvantageScope-style CSV text to a WPILOG file. */
export function convertCSV(bytes: Uint8Array): ArrayBuffer {
  const text = new TextDecoder().decode(bytes).replace(/^﻿/, "");
  const rows = text.split(/\r?\n/);
  const header = cells(rows[0] ?? "").map((c) => c.trim());
  if (header[0]?.toLowerCase() !== "timestamp" || header.length < 2)
    throw new Error('This CSV file is not a log Studio can read. Its first row must be "Timestamp,Key,Value" (one value per row) or "Timestamp,<signal>,<signal>,…" (a column per signal), as AdvantageScope exports.');
  const list = header.length === 3 && header[1].toLowerCase() === "key" && header[2].toLowerCase() === "value";
  const row = (r: number): [number, string[]] | null => {
    if (rows[r].trim() === "") return null;
    let c = cells(rows[r], header.length);
    if (list && c.length > 3) c = [c[0], c[1], c.slice(2).join(",")];
    if (c.length !== header.length) throw new Error(`Row ${r + 1} of the CSV file has ${c.length} columns; the header has ${header.length}.`);
    const t = Number.parseFloat(c[0]);
    if (!Number.isFinite(t)) throw new Error(`Row ${r + 1} of the CSV file has no timestamp ("${c[0]}").`);
    return [t, c];
  };
  const write = (order: Iterable<number>) => {
    const w = new WPILogWriter("Converted from CSV", bytes.length * 2);
    const sink = new CsvSink(w);
    let last = -Infinity;
    for (const r of order) {
      const parsed = row(r);
      if (!parsed) continue;
      const [t, c] = parsed;
      if (t < last) return null;
      last = t;
      const us = t * 1e6;
      if (list) sink.put(c[1], us, c[2]);
      else for (let i = 1; i < c.length; i++) sink.put(header[i], us, c[i]);
    }
    return w.finish();
  };
  const inFileOrder = Array.from({ length: rows.length - 1 }, (_, i) => i + 1);
  // Rows are normally in time order; when they aren't, they are written again sorted by time.
  const once = write(inFileOrder);
  if (once) return once;
  const times = inFileOrder.map((r) => row(r)?.[0] ?? 0);
  return write(inFileOrder.sort((a, b) => times[a - 1] - times[b - 1] || a - b))!;
}
