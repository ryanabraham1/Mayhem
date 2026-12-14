import { useMemo } from "react";
import { useStudio } from "../store";
import { formatTime } from "./canvas";
import { metadataColumns, metadataRows } from "../core/metadata.ts";
import "../studio-nav.css";

const COLUMN = { generic: "Value", real: "Real", replay: "Replay" } as const;

/** What the log says about itself: the file, its header, AdvantageKit metadata (real and replay values side by
 * side, as AdvantageScope shows them), build constants, and entry metadata. */
export function MetadataView() {
  const log = useStudio((s) => s.log);
  const { summary, rows, columns, entryMeta } = useMemo(() => {
    if (!log) return { summary: [], rows: [], columns: [], entryMeta: [] };
    const summary: [string, string][] = [
      ["File", log.name],
      ["Size", `${(log.sizeBytes / 1e6).toFixed(1)} MB`],
      ["Duration", formatTime(log.duration, 1)],
      ["Entries", log.entries.length.toLocaleString()],
      ["Records", log.entries.reduce((n, e) => n + e.count, 0).toLocaleString()],
    ];
    if (log.header) summary.push(["Header", log.header]);
    const rows = metadataRows(log);
    const entryMeta: [string, string][] = [];
    for (const e of log.entries) if (e.metadata && !/^\s*\{?\s*\}?\s*$/.test(e.metadata) && entryMeta.length < 400) entryMeta.push([e.name, e.metadata]);
    return { summary, rows, columns: metadataColumns(rows), entryMeta };
  }, [log]);
  return (
    <div className="st-meta-table">
      <div className="st-meta" role="table" aria-label="Log metadata">
        {summary.map(([k, v]) => (
          <div role="row" key={k}>
            <span role="rowheader">{k}</span>
            <span role="cell">{v}</span>
          </div>
        ))}
      </div>
      {rows.length > 0 && (
        <table aria-label="Robot metadata">
          <thead>
            <tr>
              <th scope="col">Key</th>
              {columns.map((c) => (
                <th scope="col" key={c}>
                  {COLUMN[c]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className={r.real !== null && r.replay !== null && r.real !== r.replay ? "is-diff" : undefined}>
                <th scope="row">{r.key}</th>
                {columns.map((c) => (r[c] === null ? <td key={c} className="is-missing">not available</td> : <td key={c}>{r[c]}</td>))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {entryMeta.length > 0 && (
        <>
          <h5>Entry metadata</h5>
          <div className="st-meta" role="table" aria-label="Entry metadata">
            {entryMeta.map(([k, v]) => (
              <div role="row" key={k}>
                <span role="rowheader">{k}</span>
                <span role="cell">{v}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
