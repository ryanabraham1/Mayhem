import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Copy, Folder, Search, SlidersHorizontal, X } from "lucide-react";
import { formatValue, kindOf, type Kind, type LogData } from "./core/source.ts";
import { PANE_LABEL, type PaneKind } from "./core/layout.ts";
import { useStudio } from "./store";
import { addSignalSmart } from "./actions";
import { openMenu } from "./Menu";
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
  /** For generated rows (struct fields, array elements): the value's kind. Entries take it from `type`. */
  kind?: Kind;
}

/** A row's value at a time, as AdvantageScope's sidebar shows it: numbers and text as text, booleans as a
 * boolean; null for anything else (structs, arrays, raw) or before the first record. */
function rowValue(log: LogData, id: string, kind: Kind, t: number): string | boolean | null {
  if (kind !== "number" && kind !== "boolean" && kind !== "string") return null;
  const v = log.valueAt(id, t);
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return formatValue(v, 3);
  return typeof v === "string" ? v : null;
}

/** The value beside a signal at the hovered (or selected) time. Each row subscribes to its own value, so moving the
 * time re-renders only rows whose value changed, and only rows on screen exist (the list is virtualised). */
const EntryValue = memo(function EntryValue({ log, id, kind, fallback }: { log: LogData; id: string; kind: Kind; fallback: string }) {
  const value = useStudio((s) => (s.log === log ? rowValue(log, id, kind, viewTime(s)) : null));
  if (value === null) return fallback ? <span className="st-entry-type">{fallback}</span> : null;
  if (typeof value === "boolean")
    return <span className={`st-entry-bool ${value ? "is-true" : "is-false"}`} role="img" aria-label={value ? "true" : "false"} title={value ? "true" : "false"} />;
  return (
    <span className="st-entry-value" title={value}>
      {value}
    </span>
  );
});

const typeLabel = (type: string) =>
  type === "double" || type === "float" || type === "int64"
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
    node.entry = { key: e.key, type: e.type, count: e.count };
  }
  return root;
}

const realFolderPath = (path: string) => path.replace(/^DS:\/?/, "DS:");

export function EntryBrowser() {
  const log = useStudio((s) => s.log);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<Set<string>>(() => new Set());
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
        if (q.every((part) => name.includes(part))) out.push({ id: e.key, label: e.name, depth: 0, type: e.type, count: e.count, expandable: /^struct:|\[\]$/.test(e.type) });
        if (out.length > 2000) break;
      }
      return out;
    }
    const walk = (node: Node, depth: number) => {
      const children = [...node.children.values()].sort((a, b) => Number(!!a.entry && !a.children.size) - Number(!!b.entry && !b.children.size) || a.name.localeCompare(b.name));
      for (const c of children) {
        const isFolder = c.children.size > 0;
        const id = c.entry?.key ?? realFolderPath(c.path);
        out.push({ id, label: c.name, depth, type: c.entry?.type ?? "", folder: isFolder, expandable: isFolder || /^struct:|\[\]$/.test(c.entry?.type ?? ""), count: c.entry?.count });
        if (open.has(id)) {
          if (c.entry && !isFolder) for (const child of log.children(c.entry.key)) out.push({ id: child.id, label: child.name, depth: depth + 1, type: child.type, kind: child.kind });
          if (isFolder) walk(c, depth + 1);
        }
      }
    };
    walk(tree, 0);
    return out;
  }, [log, tree, query, open]);
  const toggle = (id: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const ROW = 26;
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
  return (
    <aside className="st-entries" aria-label="Signals" style={{ "--st-entries-w": `${width}px` } as React.CSSProperties}>
      <ResizeHandle />
      <div className="st-entries-head">
        <label className="st-search">
          <Search size={13} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={log ? `Search ${log.entries.length.toLocaleString()} signals` : "Search signals"} aria-label="Search signals" disabled={!log} />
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
            const current = tune && log ? latestValue(log, r.id) : undefined;
            return (
              <div
                key={`${r.id}:${index}`}
                role="treeitem"
                aria-expanded={r.expandable ? open.has(r.id) : undefined}
                aria-label={r.label}
                tabIndex={0}
                aria-selected={selected.has(r.id)}
                className={`st-entry ${r.folder ? "is-folder" : ""} ${selected.has(r.id) ? "is-selected" : ""}`}
                style={{ top: index * ROW, paddingLeft: 8 + r.depth * 14 }}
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
                    { label: many ? `Add ${ids.length} signals to dashboard` : "Add to dashboard", run: () => addAll(ids), hint: "↵" },
                    { separator: true },
                    ...(["graph", "field2d", "field3d", "table", "stats", "swerve", "mechanism", "points", "console"] as PaneKind[]).map((k) => ({ label: `New ${PANE_LABEL[k].toLowerCase()}`, run: () => addAll(ids, k) })),
                    { separator: true },
                    { label: many ? "Copy names" : "Copy name", run: () => void navigator.clipboard?.writeText(ids.map((id) => id.replace("\u0000", " ")).join("\n")) },
                    ...(t && tuned.has(t.name) ? [{ label: "Stop sending this value", run: () => void sendTuned(t.name, t.ntType, null) }] : []),
                    ...(tuningOn ? [{ label: "Copy tuned values", run: copyTuned, disabled: !tuned.size }] : []),
                  ]);
                }}
              >
                <span className="st-entry-caret">{r.expandable && <ChevronRight size={12} className={open.has(r.id) ? "is-open" : ""} />}</span>
                {r.folder && <Folder size={13} className="st-entry-folder" />}
                <span className="st-entry-name">{r.label}</span>
                {tune ? (
                  tune.ntType === "boolean" ? (
                    <TuneBool name={tune.name} current={current} tuned={tuned.get(tune.name)} label={r.label} />
                  ) : (
                    <TuneInput name={tune.name} ntType={tune.ntType} current={current} tuned={tuned.get(tune.name)} label={r.label} />
                  )
                ) : log && !r.folder ? (
                  <EntryValue log={log} id={r.id} kind={r.kind ?? kindOf(r.type)} fallback={r.type ? typeLabel(r.type) : ""} />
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
    </aside>
  );
}
