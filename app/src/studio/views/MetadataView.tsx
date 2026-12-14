import { useMemo } from "react";
import { useStudio } from "../store";
import { formatTime } from "./canvas";

/** What the log says about itself: build info, git SHA, versions, header and entry metadata. */
export function MetadataView() {
  const log = useStudio((s) => s.log);
  const rows = useMemo(() => {
    if (!log) return [];
    const out: [string, string][] = [
      ["File", log.name],
      ["Size", `${(log.sizeBytes / 1e6).toFixed(1)} MB`],
      ["Duration", formatTime(log.duration, 1)],
      ["Entries", log.entries.length.toLocaleString()],
      ["Records", log.entries.reduce((n, e) => n + e.count, 0).toLocaleString()],
    ];
    if (log.header) out.push(["Header", log.header]);
    // AdvantageKit metadata and DogLog/WPILib build constants are plain string entries.
    for (const e of log.entries)
      if (e.type === "string" && /(^|\/)(Metadata|BuildConstants|Build)\//i.test(e.name)) {
        const v = log.decode(e.key, e.count - 1);
        out.push([e.name.replace(/^\/?(RealMetadata|ReplayMetadata|Metadata)\//, ""), String(v ?? "")]);
      }
    for (const e of log.entries) if (e.metadata && !/^\s*\{?\s*\}?\s*$/.test(e.metadata) && out.length < 400) out.push([`${e.name} (metadata)`, e.metadata]);
    return out;
  }, [log]);
  return (
    <div className="st-meta" role="table" aria-label="Log metadata">
      {rows.map(([k, v], i) => (
        <div role="row" key={i}>
          <span role="rowheader">{k}</span>
          <span role="cell">{v}</span>
        </div>
      ))}
    </div>
  );
}
