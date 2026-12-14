import { Eye, EyeOff, X } from "lucide-react";
import { formatValue } from "../core/source.ts";
import { PALETTE, type Axis, type FieldRole, type Pane, type PaneSignal } from "../core/layout.ts";
import { useStudio } from "../store";
import { openMenu } from "../Menu";

export const shortName = (id: string) => {
  const [key, path] = id.split("#");
  const parts = key.split("\u0000")[0].split("/").filter(Boolean);
  const base = parts.slice(-2).join("/") || key;
  return path ? `${base}.${path.replace(/\//g, ".")}` : base;
};

const AXES: Axis[] = ["left", "right", "discrete"];
const ROLES: FieldRole[] = ["robot", "ghost", "trajectory", "vision", "points", "heatmap"];

/** The signals in a pane: color, name, value at the cursor; click to show or hide, right-click for options. */
export function SignalChips({ pane, roles, compact }: { pane: Pane; roles?: boolean; compact?: boolean }) {
  const log = useStudio((s) => s.log);
  const time = useStudio((s) => s.hover ?? s.time);
  const update = (sig: PaneSignal, patch: Partial<PaneSignal>) =>
    useStudio.getState().updatePane(pane.id, (p) => ({ ...p, signals: p.signals.map((x) => (x === sig || (x.id === sig.id && x.role === sig.role) ? { ...x, ...patch } : x)) }));
  if (!pane.signals.length) return null;
  return (
    <div className={`st-chips ${compact ? "is-compact" : ""}`} role="list" aria-label="Signals in this pane">
      {pane.signals.map((sig) => {
        const value = log ? log.valueAt(sig.id, time) : undefined;
        const text = value === undefined ? "–" : formatValue(value, 3);
        return (
          <span
            key={`${sig.id}:${sig.role ?? ""}`}
            role="listitem"
            className={`st-chip ${sig.hidden ? "is-hidden" : ""}`}
            title={`${sig.id.replace("\u0000", " ")}${sig.role ? ` · ${sig.role}` : ""}\n${text}`}
            onContextMenu={(e) => {
              e.preventDefault();
              openMenu(e.clientX, e.clientY, [
                ...(roles
                  ? ROLES.map((r) => ({ label: `Show as ${r}`, checked: (sig.role ?? "robot") === r, run: () => update(sig, { role: r }) }))
                  : AXES.map((a) => ({ label: `${a[0].toUpperCase()}${a.slice(1)} axis`, checked: (sig.axis ?? "left") === a, run: () => update(sig, { axis: a }) }))),
                { separator: true },
                ...PALETTE.slice(0, 8).map((c) => ({ label: "Color", swatch: c, checked: sig.color === c, run: () => update(sig, { color: c }) })),
                { separator: true },
                { label: "Remove", run: () => useStudio.getState().removeSignal(pane.id, sig.id) },
              ]);
            }}
          >
            <button className="st-chip-main" onClick={() => update(sig, { hidden: !sig.hidden })} aria-label={`${sig.hidden ? "Show" : "Hide"} ${shortName(sig.id)}`}>
              <i style={{ background: sig.color }} />
              <span className="st-chip-name">{shortName(sig.id)}</span>
              {!compact && <span className="st-chip-value">{text.length > 40 ? `${text.slice(0, 40)}…` : text}</span>}
              {sig.hidden ? <EyeOff size={12} /> : <Eye size={12} className="st-chip-eye" />}
            </button>
            {(roles || sig.axis) && <span className="st-chip-tag">{roles ? (sig.role ?? "robot") : sig.axis === "right" ? "R" : sig.axis === "discrete" ? "D" : "L"}</span>}
            <button className="st-chip-x" aria-label={`Remove ${shortName(sig.id)}`} onClick={() => useStudio.getState().removeSignal(pane.id, sig.id)}>
              <X size={12} />
            </button>
          </span>
        );
      })}
    </div>
  );
}
