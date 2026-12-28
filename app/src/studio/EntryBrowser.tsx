import { memo, useEffect, useMemo, useRef, useState } from "react";
import { MOTION } from "../motion";
import { ChevronRight, CircleAlert, Copy, Folder, GripVertical, Plus, Search, SlidersHorizontal, Sigma, TriangleAlert, X } from "lucide-react";
import { formatValue, isExpandableType, structuredType, type LogData } from "./core/source.ts";
import { saveFile } from "./saveFile";
import { signalUnit, unitLabel } from "./core/graphData.ts";
import { deleteDefinition, openComputedEditor } from "./ComputedEditor";
import { activeDashboard, PANE_LABEL, paneOrder, viewLabel, type PaneKind } from "./core/layout.ts";
import { toggleBranch, useSignalTree } from "./signalTree";
import { useStudio } from "./store";
import { AddLogButton } from "./LogTools";
import { addSignalSmart, takesSignals, toggleOnPane, unusableOn } from "./actions";
import { openMenu, openMenuAt, type MenuItem } from "./Menu";
import { relatedSidebarItems } from "./relatedMenu";
import { usePrefs } from "./prefs";
import { setSidebarWanted } from "./liveControl";
import { viewTime } from "./timeSelection";
import { EntryTipBody, latestValue, ResizeHandle, sendTuned, setDragCount, SIGNALS_MIME, TuneBool, TuneInput, tunable, tunedText, tuner, useCanTune, useHoverCard, useTuning } from "./EntryExtras";

export const SIGNAL_MIME = "application/x-mayhem-signal";

interface Row {
  id: string;
  label: string;
  depth: number;
  type: string;
  folder?: boolean;
  expandable?: boolean;
  count?: number;
}

const typeLabel = (type: string) =>
  /^(proto|photonstruct|log):|^(json|msgpack)$/.test(type)
    ? (structuredType(type) ?? type)
    : type === "double" || type === "float" || type === "int64"
    ? "num"
    : type === "boolean"
      ? "bool"
      : type === "string"
        ? "text"
        : type.startsWith("struct:")
          ? type.slice(7)
          : type === "field" || type === "element" || type === "length"
            ? ""
            : type;

interface Node {
  name: string;
  path: string;
  children: Map<string, Node>;
  entry?: { key: string; type: string; count: number };
}

function buildTree(log: LogData): Node {
  const root: Node = { name: "", path: "", children: new Map() };
  for (const e of log.entries) {
    // "DS:enabled" and "NT:/..." group under their prefix.
    const name = e.name.replace(/^(DS|NT):/, "$1:/");
    const parts = name.split("/").filter(Boolean);
    let node = root;
    let path = name.startsWith("/") ? "" : "";
    parts.forEach((part, i) => {
      path = i === 0 && !name.startsWith("/") ? part : `${path}/${part}`;
      let child = node.children.get(part);
      if (!child) node.children.set(part, (child = { name: part, path, children: new Map() }));
      node = child;
    });
    // A name logged with two types shows its first (AdvantageScope's choice); the warning sign says so.
    node.entry ??= { key: e.key, type: e.type, count: e.count };
  }
  return root;
}

/** A tree folder as the names under it start: "DS:joystick0", but the FIRST Driver Station's own "DS:/Dscomm". */
const realFolderPath = (path: string) => path.replace(/^DS:\/?(?!\/?Dscomm(\/|$))/, "DS:");

/** AdvantageScope's "Export Original Log": an embedded vendor log (`log:<format>` entry) saved as its own file. */
async function exportChildLog(log: LogData, key: string) {
  const file = log.childLogBytes(key);
  if (!file) return;
  const base = (log.entry(key)?.name ?? key).split("/").filter(Boolean).pop() ?? "log";
  await saveFile(`${base.replace(/[^\w.-]+/g, "_")}.${file.extension}`, file.bytes);
}

/** A value as short text for a signal-list row: numbers with their unit, struct fields in a row, array sizes. */
export function shortValue(log: LogData, id: string, value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "number") {
    const unit = unitLabel(signalUnit(log, id));
    const text = Math.abs(value) >= 1e5 || (value !== 0 && Math.abs(value) < 1e-3) ? value.toExponential(2) : formatValue(value, 3);
    return unit ? `${text} ${unit}` : text;
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return value.length > 3 || value.some((x) => typeof x === "object") ? `[${value.length} items]` : formatValue(value, 2);
  if (value instanceof Uint8Array) return `${value.length} bytes`;
  if (typeof value === "object") {
    const leaves: string[] = [];
    const walk = (v: unknown) => {
      if (v && typeof v === "object" && !(v instanceof Uint8Array)) Object.values(v).forEach(walk);
      else leaves.push(formatValue(v, 2));
    };
    walk(value);
    return `(${leaves.join(", ")})`;
  }
  return formatValue(value, 3);
}

const isStruct = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Uint8Array);

/** A row's value at a time as one string, so a row re-renders only when what it shows changes: a flag (t/f for a
 * boolean, o for a struct, - otherwise), then the short text, a tab, and the full value for the tooltip. */
function rowValue(log: LogData, id: string, t: number): string {
  const value = log.valueAt(id, t);
  const text = shortValue(log, id, value);
  if (!text) return "";
  return `${value === true ? "t" : value === false ? "f" : isStruct(value) ? "o" : "-"}${text}\t${formatValue(value)}`;
}

/** The signal's value at the hovered (or selected) time, as DogLog's entry list and AdvantageScope's sidebar show
 * it: numbers with units, text, struct fields, and booleans with a green/red dot. Each row subscribes to its own
 * value, so moving the time re-renders only rows whose value changed (and only rows on screen exist). */
const EntryValue = memo(function EntryValue({ log, id }: { log: LogData; id: string }) {
  const shown = useStudio((s) => (s.log === log ? rowValue(log, id, viewTime(s)) : ""));
  if (!shown) return null;
  const flag = shown[0];
  const [text, full] = shown.slice(1).split("\t");
  return (
    <span className={`st-entry-value ${flag === "t" ? "is-true" : flag === "f" ? "is-false" : ""} ${flag === "o" ? "is-struct" : ""}`} title={full} data-value>
      {(flag === "t" || flag === "f") && <i className="st-entry-bool" role="img" aria-label={flag === "t" ? "true" : "false"} />}
      {text}
    </span>
  );
});

/** The folder rows (and, for a struct field, the struct's row) to open so `id` shows in the tree. */
export function branchesTo(log: LogData, id: string): string[] {
  const key = id.split("#")[0];
  const entry = log.entries.find((e) => e.key === key);
  if (!entry) return [];
  const name = entry.name.replace(/^(DS|NT):/, "$1:/");
  const parts = name.split("/").filter(Boolean);
  const out: string[] = [];
  let path = "";
  parts.slice(0, -1).forEach((part, i) => {
    path = i === 0 && !name.startsWith("/") ? part : `${path}/${part}`;
    out.push(realFolderPath(path));
  });
  if (key !== id) out.push(key);
  return out;
}

const ADD_KINDS: PaneKind[] = ["graph", "field2d", "field3d", "table", "stats", "swerve", "mechanism", "points", "console"];

/** `top`: what sits above the list (the live robot section). */
export function EntryBrowser({ top }: { top?: React.ReactNode } = {}) {
  const log = useStudio((s) => s.log);
  const loadMs = useStudio((s) => s.loadMs);
  const [query, setQuery] = useState("");
  // Kept outside the sidebar, so hiding and showing it keeps the branches that were open.
  const open = useSignalTree((t) => t.open);
  const reveal = useSignalTree((t) => t.reveal);
  const [focusId, setFocusId] = useState<string | null>(null);
  const workspace = useStudio((s) => s.workspace);
  // The selected pane: each signal's checkbox shows whether it is on that pane, and checking one puts it there.
  // With no pane selected yet, the first one that takes signals.
  const target = useStudio((s) => {
    const d = activeDashboard(s.workspace);
    const p = s.focused ? d.panes[s.focused] : undefined;
    if (p) return takesSignals(p) ? p : null;
    return paneOrder(d.root).map((id) => d.panes[id]).find((x) => x && takesSignals(x)) ?? null;
  });
  const targetName = target ? (target.title ?? viewLabel(target.kind)) : "";
  const onTarget = useMemo(() => new Set(target?.signals.map((x) => x.id)), [target]);
  // Each signal's color where a view of this dashboard draws it, so the list matches the plots.
  const plotted = useMemo(() => {
    const out = new Map<string, string>();
    for (const pane of Object.values(activeDashboard(workspace).panes)) for (const sig of pane.signals) if (sig.color && !sig.hidden && !out.has(sig.id)) out.set(sig.id, sig.color);
    return out;
  }, [workspace]);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(400);
  const list = useRef<HTMLDivElement>(null);
  const width = usePrefs((p) => p.sidebarWidth);
  // Several signals can be picked (Ctrl/⌘-click, Shift-click) and dragged or added together.
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const anchor = useRef<number>(-1);
  const hover = useHoverCard();
  const canTune = useCanTune();
  const tuning = useTuning();
  const tuningOn = canTune && tuning.on;
  const tuned = tuningOn ? (tuner()?.tuned() ?? new Map()) : new Map();
  const tree = useMemo(() => (log ? buildTree(log) : null), [log]);
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const rows = useMemo(() => {
    const out: Row[] = [];
    if (!log || !tree) return out;
    const q = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (q.length) {
      for (const e of log.entries) {
        const name = e.name.toLowerCase();
        if (q.every((part) => name.includes(part))) out.push({ id: e.key, label: e.name, depth: 0, type: e.type, count: e.count, expandable: isExpandableType(e.type) });
        if (out.length > 2000) break;
      }
      return out;
    }
    const walk = (node: Node, depth: number) => {
      const children = [...node.children.values()].sort((a, b) => Number(!!a.entry && !a.children.size) - Number(!!b.entry && !b.children.size) || a.name.localeCompare(b.name));
      for (const c of children) {
        const isFolder = c.children.size > 0;
        const id = c.entry?.key ?? realFolderPath(c.path);
        out.push({ id, label: c.name, depth, type: c.entry?.type ?? "", folder: isFolder, expandable: isFolder || isExpandableType(c.entry?.type ?? ""), count: c.entry?.count });
        if (open.has(id)) {
          if (c.entry && !isFolder) for (const child of log.children(c.entry.key)) out.push({ id: child.id, label: child.name, depth: depth + 1, type: child.type });
          if (isFolder) walk(c, depth + 1);
        }
      }
    };
    walk(tree, 0);
    return out;
  }, [log, tree, query, open]);
  // The folder just opened: its rows drop in for a moment (motion.css, .is-revealed).
  const [revealed, setRevealed] = useState<string | null>(null);
  useEffect(() => {
    if (!revealed) return;
    const timer = setTimeout(() => setRevealed(null), MOTION.slow);
    return () => clearTimeout(timer);
  }, [revealed]);
  const revealedRows = useMemo(() => {
    const from = revealed ? rows.findIndex((r) => r.id === revealed) : -1;
    let to = from;
    if (from >= 0) while (to + 1 < rows.length && rows[to + 1].depth > rows[from].depth) to++;
    return [from, to] as const;
  }, [rows, revealed]);
  const toggle = (id: string) => {
    if (!open.has(id)) setRevealed(id);
    toggleBranch(id);
  };
  const ROW = 29;
  // Reveal in Signals (from a view's chip): clear the search, open its branches, select it, scroll it into view.
  const revealing = useRef<string | null>(null);
  useEffect(() => {
    if (!reveal || !log) return;
    setQuery("");
    useSignalTree.setState((t) => ({ open: new Set([...t.open, ...branchesTo(log, reveal.id)]) }));
    setSelected(new Set([reveal.id]));
    revealing.current = reveal.id;
  }, [reveal, log]);
  useEffect(() => {
    const id = revealing.current;
    if (!id || !list.current) return;
    const index = rows.findIndex((r) => r.id === id);
    if (index < 0) return;
    revealing.current = null;
    const el = list.current;
    el.scrollTop = Math.max(0, index * ROW - el.clientHeight / 2);
    setScrollTop(el.scrollTop);
    requestAnimationFrame(() => el.querySelector<HTMLElement>(`[data-row="${index}"]`)?.focus());
  });
  const first = Math.max(0, Math.floor(scrollTop / ROW) - 8);
  const last = Math.min(rows.length, first + Math.ceil(height / ROW) + 16);
  // Tunable signals on screen show the robot's value, so low-bandwidth mode receives them too.
  const shownTunable = tuningOn && log ? rows.slice(first, last).flatMap((r) => (r.folder ? [] : (tunable(log, r.id)?.name ?? []))) : [];
  const shownKey = shownTunable.join("\n");
  useEffect(() => {
    setSidebarWanted(shownKey ? shownKey.split("\n") : []);
  }, [shownKey]);
  useEffect(() => () => setSidebarWanted([]), []);
  const add = (id: string, kind?: PaneKind) => {
    try {
      addSignalSmart(id, kind ? { newPane: kind } : {});
    } catch {
      /* no log open */
    }
  };
  /** The signals an action on row `r` applies to: the selection when `r` is in it, else just `r`. */
  const targets = (r: Row) => (selected.has(r.id) && selected.size > 1 ? rows.filter((x) => selected.has(x.id) && !x.folder).map((x) => x.id) : [r.id]);
  const addAll = (ids: string[], kind?: PaneKind) => {
    if (!ids.length) return;
    if (kind) {
      // One new view with all of them.
      add(ids[0], kind);
      for (const id of ids.slice(1)) add(id);
    } else for (const id of ids) add(id);
  };
  const pick = (e: React.MouseEvent, r: Row, index: number) => {
    if (e.shiftKey && anchor.current >= 0) {
      const [a, b] = [Math.min(anchor.current, index), Math.max(anchor.current, index)];
      setSelected(new Set(rows.slice(a, b + 1).filter((x) => !x.folder).map((x) => x.id)));
      return true;
    }
    if (e.ctrlKey || e.metaKey) {
      setSelected((cur) => {
        const n = new Set(cur);
        if (n.has(r.id)) n.delete(r.id);
        else n.add(r.id);
        return n;
      });
      anchor.current = index;
      return true;
    }
    anchor.current = index;
    setSelected(r.folder ? new Set() : new Set([r.id]));
    return false;
  };
  const copyTuned = () => {
    const text = tunedText();
    if (text) void navigator.clipboard?.writeText(text);
  };
  const addMenu = (r: Row): MenuItem[] => {
    const ids = targets(r);
    return [
      { label: ids.length > 1 ? `Add ${ids.length} signals to dashboard` : "Add to dashboard", run: () => addAll(ids), hint: "↵" },
      { separator: true },
      ...ADD_KINDS.map((k) => ({ label: `New ${PANE_LABEL[k].toLowerCase()}`, run: () => addAll(ids, k) })),
    ];
  };
  return (
    <aside className="st-entries" aria-label="Signals" style={width === null ? undefined : ({ "--st-entries-w": `${width}px` } as React.CSSProperties)}>
      <ResizeHandle />
      <div className="st-entries-title">
        <h2>Signals</h2>
        {log && <span className="st-lib-count">{log.entries.length.toLocaleString()}</span>}
      </div>
      {log && (
        <p className="st-entries-log" role="status" title={loadMs === undefined ? log.name : `${log.name}\nOpened in ${loadMs < 1000 ? `${Math.round(loadMs)} ms` : `${(loadMs / 1000).toFixed(1)} s`}`} data-load-ms={loadMs === undefined ? undefined : Math.round(loadMs)}>
          {log.name}
        </p>
      )}
      {top}
      {target && (
        <p className="st-entries-target" role="status">
          Checked signals show in <strong>{targetName}</strong>
        </p>
      )}
      <div className="st-entries-head">
        <label className="st-search">
          <Search size={14} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search signals" aria-label="Search signals" disabled={!log} />
          {query && (
            <button className="st-icon-btn" aria-label="Clear search" onClick={() => setQuery("")}>
              <X size={12} />
            </button>
          )}
        </label>
        {canTune && (
          <button
            className={`st-icon-btn st-tune-toggle ${tuningOn ? "is-on" : ""}`}
            aria-label="Tuning mode"
            aria-pressed={tuningOn}
            title={tuningOn ? "Stop tuning (values already sent stay sent)" : "Tuning mode: set values on the robot from this list"}
            onClick={() => useTuning.getState().setOn(!tuning.on)}
            onContextMenu={(e) => {
              e.preventDefault();
              openMenu(e.clientX, e.clientY, [{ label: "Copy tuned values", run: copyTuned, disabled: !tuner()?.tuned().size }]);
            }}
          >
            <SlidersHorizontal size={14} />
          </button>
        )}
      </div>
      {tuningOn && (
        <div className="st-tune-banner" role="note">
          <span>
            <strong>Tuning:</strong> values you set are sent to the robot.{tuned.size ? ` ${tuned.size} set.` : ""}
          </span>
          <button className="st-btn" onClick={copyTuned} disabled={!tuned.size} title="Copy every value you set, one per line">
            <Copy size={11} /> Copy
          </button>
        </div>
      )}
      <div className="st-entries-list" ref={list} role="tree" aria-label="Signal list" onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}>
        <div style={{ height: rows.length * ROW, position: "relative" }}>
          {rows.slice(first, last).map((r, i) => {
            const index = first + i;
            const tune = tuningOn && log && !r.folder ? tunable(log, r.id) : null;
            const warning = log ? log.typeWarning(r.id) : null;
            const current = tune && log ? latestValue(log, r.id) : undefined;
            const computed = !r.folder && log ? log.computed.get(r.id) : undefined;
            const checked = !r.folder && onTarget.has(r.id);
            // Greyed out: the selected pane can't show it (one it already has stays, to uncheck).
            const unusable = target && log && !r.folder && !checked ? unusableOn(target, log, r.id) : null;
            return (
              <div
                key={`${r.id}:${index}`}
                data-row={index}
                role="treeitem"
                aria-expanded={r.expandable ? open.has(r.id) : undefined}
                aria-label={r.label}
                tabIndex={0}
                aria-selected={selected.has(r.id)}
                className={`st-entry ${index > revealedRows[0] && index <= revealedRows[1] ? "is-revealed" : ""} ${r.folder ? "is-folder" : ""} ${selected.has(r.id) ? "is-selected" : ""} ${computed?.problem ? "has-problem" : ""} ${unusable ? "is-unusable" : ""}`}
                style={{ top: index * ROW, paddingLeft: 6 + r.depth * 14 }}
                onFocus={() => setFocusId(r.id)}
                onBlur={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Element | null)) setFocusId((f) => (f === r.id ? null : f));
                }}
                draggable
                onDragStart={(e) => {
                  hover.leave();
                  const ids = targets(r);
                  e.dataTransfer.setData(SIGNAL_MIME, ids[0]);
                  if (ids.length > 1) e.dataTransfer.setData(SIGNALS_MIME, JSON.stringify(ids));
                  e.dataTransfer.setData("text/plain", ids.join("\n"));
                  e.dataTransfer.effectAllowed = "copy";
                  setDragCount(e, ids.length);
                }}
                onClick={(e) => {
                  if (pick(e, r, index)) return;
                  if (r.expandable) toggle(r.id);
                }}
                onDoubleClick={() => !r.folder && add(r.id)}
                onPointerEnter={(e) => hover.enter(e.currentTarget, r.id, r.label, r.type)}
                onPointerLeave={hover.leave}
                onKeyDown={(e) => {
                  if (e.key === "Enter") addAll(targets(r));
                  if (e.key === "Escape") setSelected(new Set());
                  if (e.key === " " && !r.folder) {
                    e.preventDefault();
                    pick({ ctrlKey: true } as React.MouseEvent, r, index);
                  }
                  if (e.key === "ArrowRight" && r.expandable && !open.has(r.id)) toggle(r.id);
                  if (e.key === "ArrowLeft" && open.has(r.id)) toggle(r.id);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  hover.leave();
                  const ids = targets(r);
                  const many = ids.length > 1;
                  const t = tuningOn && log && !many ? tunable(log, r.id) : null;
                  openMenu(e.clientX, e.clientY, [
                    ...addMenu(r),
                    ...(many || r.folder ? [] : relatedSidebarItems(log, r.id, (ids) => setSelected(new Set(ids)))),
                    { separator: true },
                    { label: many ? "Copy names" : "Copy name", run: () => void navigator.clipboard?.writeText(ids.map((id) => id.replace("\u0000", " ")).join("\n")) },
                    ...(!many && log?.entry(r.id)?.type.startsWith("log:") ? [{ label: "Export original log…", run: () => void exportChildLog(log, r.id) }] : []),
                    ...(computed && !many
                      ? [
                          { separator: true as const },
                          ...(computed.defined
                            ? [
                                { label: "Edit computed entry…", run: () => openComputedEditor({ name: computed.name, formula: computed.formula, unit: computed.unit }, computed.name) },
                                { label: "Delete computed entry", danger: true, run: () => void deleteDefinition(computed.name) },
                              ]
                            : []),
                          { label: "Copy as new computed entry…", run: () => openComputedEditor({ name: `${computed.name} copy`, formula: computed.formula, unit: computed.unit }) },
                        ]
                      : []),
                    ...(t && tuned.has(t.name) ? [{ label: "Stop sending this value", run: () => void sendTuned(t.name, t.ntType, null) }] : []),
                    ...(tuningOn ? [{ label: "Copy tuned values", run: copyTuned, disabled: !tuned.size }] : []),
                  ]);
                }}
              >
                <span className="st-entry-caret">{r.expandable && <ChevronRight size={13} className={open.has(r.id) ? "is-open" : ""} />}</span>
                {r.folder ? (
                  <Folder size={14} className="st-entry-folder" />
                ) : target ? (
                  <input
                    type="checkbox"
                    className="st-entry-check"
                    checked={checked}
                    disabled={!!unusable}
                    aria-label={`Show ${r.label} in ${targetName}`}
                    title={unusable ?? (checked ? `Remove from ${targetName}` : `Show in ${targetName}`)}
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => e.stopPropagation()}
                    onChange={() => toggleOnPane(target.id, r.id)}
                  />
                ) : (
                  <GripVertical size={12} className="st-entry-grip" aria-hidden />
                )}
                {!r.folder && plotted.has(r.id) && <i className="st-entry-dot" style={{ background: plotted.get(r.id) }} aria-hidden />}
                {computed && <Sigma size={12} className="st-entry-computed" aria-label={computed.defined ? "Computed entry defined in this dashboard" : "Computed entry"} />}
                <span className="st-entry-name">{r.label}</span>
                {warning && (
                  <span className="st-entry-warning" role="img" aria-label="Type warning" title={warning}>
                    <TriangleAlert size={12} />
                  </span>
                )}
                {computed?.problem && <CircleAlert size={13} className="st-entry-problem" aria-label={`Can't be calculated: ${computed.problem}`} />}
                {!tune && !r.folder && log && <EntryValue log={log} id={r.id} />}
                {!r.folder && focusId === r.id && (
                  <button
                    type="button"
                    className="st-entry-add"
                    aria-label={`Add ${r.label} to a view`}
                    aria-haspopup="menu"
                    title="Add to a view"
                    onClick={(e) => {
                      e.stopPropagation();
                      openMenuAt(e.currentTarget, addMenu(r), "right");
                    }}
                    onKeyDown={(e) => e.stopPropagation()}
                  >
                    <Plus size={13} /> Add
                  </button>
                )}
                {tune ? (
                  tune.ntType === "boolean" ? (
                    <TuneBool name={tune.name} current={current} tuned={tuned.get(tune.name)} label={r.label} />
                  ) : (
                    <TuneInput name={tune.name} ntType={tune.ntType} current={current} tuned={tuned.get(tune.name)} label={r.label} />
                  )
                ) : (
                  r.type && <span className="st-entry-type">{typeLabel(r.type)}</span>
                )}
              </div>
            );
          })}
        </div>
        {!log && <div className="st-empty-hint is-static">Open a log to see its signals</div>}
        {log && hover.card && (
          <div className="st-entry-tip" role="tooltip" style={{ left: hover.card.x, top: hover.card.y, width: hover.card.width }}>
            <EntryTipBody log={log} id={hover.card.id} label={hover.card.label} type={hover.card.type} />
          </div>
        )}
        {log && !rows.length && <div className="st-empty-hint is-static">No signals match “{query}”</div>}
      </div>
      <div className="st-entries-foot">
        {log && <p>Drag a signal to a view. Double-click to add it.</p>}
        <div className="st-entries-actions">
          <button className="st-btn st-btn-sm" aria-label="New computed entry" disabled={!log} onClick={() => openComputedEditor()} title="Calculate an entry from others with a formula, saved with this dashboard">
            <Plus size={12} /> Computed entry
          </button>
          <AddLogButton compact />
          {log && log.computed.size > 0 && <span className="st-lib-note">{log.computed.size} computed</span>}
        </div>
      </div>
    </aside>
  );
}
