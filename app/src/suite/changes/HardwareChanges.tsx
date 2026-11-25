import type { DeviceChange } from "../core/review/hardware.ts";

/** Changed devices as "what · before → after" rows; devices of one subsystem that changed alike share a row. */
export function hardwareRows(changes: DeviceChange[]) {
  const rows: { subsystem: string; names: string[]; what: string; before?: string; after?: string }[] = [];
  for (const c of changes) {
    const diffs =
      c.kind === "changed"
        ? c.fields.map((f) => ({ what: f.field, before: f.before ?? "—", after: f.after ?? "—" }))
        : [{ what: c.kind === "added" ? "New device" : "Removed", before: undefined, after: c.after?.fields["CAN ID"] && `CAN ${c.after.fields["CAN ID"]}` }];
    for (const d of diffs) {
      const same = rows.find((r) => r.subsystem === c.subsystem && r.what === d.what && r.before === d.before && r.after === d.after);
      if (same) same.names.push(c.name);
      else rows.push({ subsystem: c.subsystem, names: [c.name], ...d });
    }
  }
  return rows;
}

export function HardwareChanges({ changes }: { changes: DeviceChange[] }) {
  return (
    <ul className="mx-diff-rows" aria-label="Hardware changes">
      {hardwareRows(changes).map((r) => (
        <li key={`${r.subsystem}:${r.what}:${r.names.join()}`}>
          <span>
            <strong>{r.subsystem}</strong>
            <small>
              {r.names.length > 3 ? `${r.names.length} devices` : r.names.join(", ")} · {r.what}
            </small>
          </span>
          <span className="mx-diff-values">
            {r.before !== undefined && <s>{r.before}</s>}
            {r.after && <b>{r.after}</b>}
          </span>
        </li>
      ))}
    </ul>
  );
}
