/** Signals that are the same thing somewhere else: the same name in another log opened beside this one, or
 * AdvantageKit's real and replayed copies of one output (AdvantageScope's related fields). */
import { MERGE_PREFIX_RE, removeMergePrefix } from "./mergePrefix.ts";
import type { LogData } from "./source.ts";

/** A name with everything that differs between its copies taken off: the merge prefix, `NT:`, a hoot replay's
 * folder, and Real/Replay before Outputs. */
export function canonicalName(name: string): string {
  return removeMergePrefix(name)
    .replace(/^\/?NT:?(?=\/)/, "")
    .replace(/^\//, "")
    .replace(/^hoot_replay\//, "")
    .replace(/^AdvantageKit\//, "")
    .replace(/^(RealOutputs|ReplayOutputs)(?=\/|$)/, "Outputs");
}

const logNumber = (name: string) => Number(MERGE_PREFIX_RE.exec(name)?.[0].replace(/\D+/g, "") ?? -1);

/** The names of every entry by canonical name, built once per log and again when a live log gains entries. */
const indexes = new WeakMap<LogData, { count: number; byName: Map<string, LogData["entries"][number][]> }>();
function index(log: LogData) {
  let ix = indexes.get(log);
  if (!ix || ix.count !== log.entries.length) {
    ix = { count: log.entries.length, byName: new Map() };
    for (const e of log.entries) {
      const name = canonicalName(e.name);
      const list = ix.byName.get(name);
      if (list) list.push(e);
      else ix.byName.set(name, [e]);
    }
    indexes.set(log, ix);
  }
  return ix.byName;
}

/** The signals related to `id` (an entry, or a field in one as `entry#path`), the ones in the same log first. */
export function relatedSignals(log: LogData, id: string): string[] {
  const hash = id.indexOf("#");
  const key = hash < 0 ? id : id.slice(0, hash);
  const path = hash < 0 ? "" : id.slice(hash);
  const entry = log.entry(key);
  if (!entry) return [];
  const own = logNumber(entry.name);
  const seen = new Set([entry.name]);
  return (index(log).get(canonicalName(entry.name)) ?? [])
    // A field exists in the other entry only when both hold the same type.
    .filter((e) => !seen.has(e.name) && (!path || e.type === entry.type) && !!seen.add(e.name))
    .sort((a, b) => Number(logNumber(a.name) !== own) - Number(logNumber(b.name) !== own) || logNumber(a.name) - logNumber(b.name) || a.name.localeCompare(b.name))
    .map((e) => e.key + path);
}
