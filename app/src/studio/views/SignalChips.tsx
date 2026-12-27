import { useState } from "react";
import { Eye, EyeOff, X } from "lucide-react";
import { formatValue, type LogData } from "../core/source.ts";
import { PALETTE, type Axis, type FieldRole, type Pane, type PaneSignal } from "../core/layout.ts";
import { alertGroup } from "../core/graphData.ts";
import { useStudio } from "../store";
import { openMenu, type MenuItem } from "../Menu";
import { viewTime } from "../timeSelection";
import { revealSignal } from "../signalTree";
import { relatedPaneItems } from "../relatedMenu";
import { isMechanism } from "./fieldObjects";

const CHIP_MIME = "application/x-mayhem-chip";

/** A pane's signals with the one at `from` moved to `to` (indexes into the list). */
export function moveSignal(signals: PaneSignal[], from: number, to: number): PaneSignal[] {
  if (from === to || from < 0 || from >= signals.length) return signals;
  const next = [...signals];
  const [moved] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, to)), 0, moved);
  return next;
}

export const shortName = (id: string) => {
  const [key, path] = id.split("#");
  const parts = key.split("\u0000")[0].split("/").filter(Boolean);
  const base = parts.slice(-2).join("/") || key;
  return path ? `${base}.${path.replace(/\//g, ".")}` : base;
};

/** What the log says about a signal, for its tooltip: its type, how often it was logged, and its metadata. */
function about(log: LogData, id: string) {
  const entry = log.entry(id.split("#")[0]);
  if (!entry) return "";
  const type = log.signal(id)?.type ?? entry.type;
  return `\n${type} · ${entry.count.toLocaleString()} values${entry.metadata && entry.metadata !== "{}" ? `\n${entry.metadata}` : ""}`;
}

const AXES: Axis[] = ["left", "right", "discrete"];
const ROLES: FieldRole[] = ["robot", "ghost", "trajectory", "vision", "points", "heatmap"];

/**
 * The signals in a pane: color, name, value at the cursor; click to show or hide, right-click for options, drag
 * to reorder. A view can show its own value and name prefix (`display`) and add menu items (`extraMenu`).
 */
export function SignalChips({
  pane,
  roles,
  compact,
  display,
  extraMenu,
}: {
  pane: Pane;
  roles?: boolean;
  compact?: boolean;
  display?: (sig: PaneSignal, time: number) => { name?: string; text?: string };
  extraMenu?: (sig: PaneSignal) => MenuItem[];
}) {
  const log = useStudio((s) => s.log);
  const time = useStudio(viewTime);
  const live = useStudio((s) => !!s.live);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const update = (sig: PaneSignal, patch: Partial<PaneSignal>) =>
    useStudio.getState().updatePane(pane.id, (p) => ({ ...p, signals: p.signals.map((x) => (x === sig || (x.id === sig.id && x.role === sig.role) ? { ...x, ...patch } : x)) }));
  const move = (from: number, to: number) => useStudio.getState().updatePane(pane.id, (p) => ({ ...p, signals: moveSignal(p.signals, from, to) }));
  if (!pane.signals.length) return null;
  return (
    <div className={`st-chips ${compact ? "is-compact" : ""}`} role="list" aria-label="Signals in this pane">
      {pane.signals.map((sig, index) => {
        // A dashboard kept from another log can name signals this one lacks; a live robot may publish them later.
        const missing = !!log && !log.signal(sig.id) && !alertGroup(log, sig.id) && !isMechanism(log, sig.id);
        const shown = display?.(sig, time);
        const value = log && !missing && shown?.text === undefined ? log.valueAt(sig.id, time) : undefined;
        const text = missing ? (live ? "not published yet" : "not in this log") : shown?.text !== undefined ? shown.text : value === undefined ? "–" : formatValue(value, 3);
        const name = `${shown?.name ?? ""}${shortName(sig.id)}`;
        return (
          <span
            key={`${sig.id}:${sig.role ?? ""}`}
            role="listitem"
            className={`st-chip ${sig.hidden ? "is-hidden" : ""} ${missing ? "is-missing" : ""} ${dropAt === index ? "is-drop-before" : ""} ${dropAt === index + 1 && index === pane.signals.length - 1 ? "is-drop-after" : ""}`}
            title={`${sig.id.replace("\u0000", " ")}${sig.role ? ` · ${sig.role}` : ""}\n${text}${log && !missing ? about(log, sig.id) : ""}\nDrag to reorder; right-click for options.`}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(CHIP_MIME, `${pane.id}\n${index}`);
              e.dataTransfer.effectAllowed = "move";
            }}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes(CHIP_MIME)) return;
              e.preventDefault();
              e.stopPropagation();
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              setDropAt(e.clientX > r.left + r.width / 2 ? index + 1 : index);
            }}
            onDragLeave={() => setDropAt(null)}
            onDrop={(e) => {
              const raw = e.dataTransfer.getData(CHIP_MIME);
              if (!raw) return;
              e.preventDefault();
              e.stopPropagation();
              const [paneId, from] = raw.split("\n");
              const at = dropAt ?? index;
              setDropAt(null);
              if (paneId !== pane.id) return;
              const f = Number(from);
              move(f, f < at ? at - 1 : at);
            }}
            onDragEnd={() => setDropAt(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const extra = extraMenu?.(sig) ?? [];
              openMenu(e.clientX, e.clientY, [
                ...(roles
                  ? ROLES.map((r) => ({ label: `Show as ${r}`, checked: (sig.role ?? "robot") === r, run: () => update(sig, { role: r }) }))
                  : AXES.map((a) => ({ label: `${a[0].toUpperCase()}${a.slice(1)} axis`, checked: (sig.axis ?? "left") === a, run: () => update(sig, { axis: a }) }))),
                ...(extra.length ? [{ separator: true } as const, ...extra] : []),
                { separator: true },
                ...PALETTE.slice(0, 8).map((c) => ({ label: "Color", swatch: c, checked: sig.color === c, run: () => update(sig, { color: c }) })),
                { separator: true },
                { label: "Move left", disabled: index === 0, run: () => move(index, index - 1) },
                { label: "Move right", disabled: index === pane.signals.length - 1, run: () => move(index, index + 1) },
                ...relatedPaneItems(log, pane, sig),
                { separator: true },
                { label: "Reveal in Signals", run: () => revealSignal(sig.id) },
                { label: "Remove", run: () => useStudio.getState().removeSignal(pane.id, sig.id) },
                { label: "Clear all", danger: true, run: () => useStudio.getState().updatePane(pane.id, (p) => ({ ...p, signals: [] })) },
              ]);
            }}
          >
            <button className="st-chip-main" onClick={() => update(sig, { hidden: !sig.hidden })} aria-label={`${sig.hidden ? "Show" : "Hide"} ${name}`}>
              <i style={{ background: sig.color }} />
              <span className="st-chip-name">{name}</span>
              <span className="st-chip-full" aria-hidden>
                {sig.id.replace("\u0000", " ")}
              </span>
              {!compact && <span className="st-chip-value">{text.length > 40 ? `${text.slice(0, 40)}…` : text}</span>}
              {sig.hidden ? <EyeOff size={12} /> : <Eye size={12} className="st-chip-eye" />}
            </button>
            {(() => {
              // Only settings that differ from the default: a role other than robot, the right axis.
              const tag = missing ? text : roles ? (sig.role && sig.role !== "robot" ? sig.role : null) : sig.axis === "right" ? "right axis" : null;
              return tag && <span className="st-chip-tag">{tag}</span>;
            })()}
            <button className="st-chip-x" aria-label={`Remove ${shortName(sig.id)}`} onClick={() => useStudio.getState().removeSignal(pane.id, sig.id)}>
              <X size={12} />
            </button>
          </span>
        );
      })}
    </div>
  );
}
