/** Log metadata as AdvantageScope's metadata tab reads it (MetadataController): AdvantageKit's /Metadata,
 * /RealMetadata and /ReplayMetadata keys (and their NT forms), with real and replay values side by side. */
import type { LogData } from "./source.ts";

export interface MetadataRow {
  key: string;
  generic: string | null;
  real: string | null;
  replay: string | null;
}

/** Where metadata lives; the kind is which column it fills. Anything before the prefix (a merged log's) stays in the key. */
const KEYS: { re: RegExp; kind: "generic" | "real" | "replay" }[] = [
  { re: /^(.*?)\/?(?:NT:)?\/(?:AdvantageKit\/)?RealMetadata\/(.+)$/, kind: "real" },
  { re: /^(.*?)\/?(?:NT:)?\/(?:AdvantageKit\/)?ReplayMetadata\/(.+)$/, kind: "replay" },
  { re: /^(.*?)\/?(?:NT:)?\/(?:Telemetry\/)?Metadata\/(.+)$/, kind: "generic" },
  // DogLog and WPILib projects log build constants as plain strings.
  { re: /^(.*?)\/?((?:BuildConstants|Build)\/.+)$/, kind: "generic" },
];

export function metadataRows(log: LogData): MetadataRow[] {
  const rows = new Map<string, MetadataRow>();
  for (const e of log.entries) {
    if (e.type !== "string" || !e.count) continue;
    for (const { re, kind } of KEYS) {
      const m = re.exec(e.name);
      if (!m) continue;
      const key = m[1] ? `${m[1]}/${m[2]}` : m[2];
      const row = rows.get(key) ?? { key, generic: null, real: null, replay: null };
      row[kind] = String(log.decode(e.key, e.count - 1) ?? "");
      rows.set(key, row);
      break;
    }
  }
  return [...rows.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/** Which value columns have anything in them. */
export function metadataColumns(rows: MetadataRow[]): ("generic" | "real" | "replay")[] {
  return (["generic", "real", "replay"] as const).filter((k) => rows.some((r) => r[k] !== null));
}
