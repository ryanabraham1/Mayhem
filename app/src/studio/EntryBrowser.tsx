import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Folder, Search, X } from "lucide-react";
import type { LogData } from "./core/source.ts";
import { PANE_LABEL, type PaneKind } from "./core/layout.ts";
import { useStudio } from "./store";
import { addSignalSmart } from "./actions";
import { openMenu } from "./Menu";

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
          if (c.entry && !isFolder) for (const child of log.children(c.entry.key)) out.push({ id: child.id, label: child.name, depth: depth + 1, type: child.type });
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
  const add = (id: string, kind?: PaneKind) => {
    try {
      addSignalSmart(id, kind ? { newPane: kind } : {});
    } catch {
      /* no log open */
    }
  };
  return (
    <aside className="st-entries" aria-label="Signals">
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
      </div>
      <div className="st-entries-list" ref={list} role="tree" aria-label="Signal list" onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}>
        <div style={{ height: rows.length * ROW, position: "relative" }}>
          {rows.slice(first, last).map((r, i) => {
            const index = first + i;
            return (
              <div
                key={`${r.id}:${index}`}
                role="treeitem"
                aria-expanded={r.expandable ? open.has(r.id) : undefined}
                aria-label={r.label}
                tabIndex={0}
                className={`st-entry ${r.folder ? "is-folder" : ""}`}
                style={{ top: index * ROW, paddingLeft: 8 + r.depth * 14 }}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(SIGNAL_MIME, r.id);
                  e.dataTransfer.setData("text/plain", r.id);
                  e.dataTransfer.effectAllowed = "copy";
                }}
                onClick={() => r.expandable && toggle(r.id)}
                onDoubleClick={() => !r.folder && add(r.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") add(r.id);
                  if (e.key === "ArrowRight" && r.expandable && !open.has(r.id)) toggle(r.id);
                  if (e.key === "ArrowLeft" && open.has(r.id)) toggle(r.id);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  openMenu(e.clientX, e.clientY, [
                    { label: "Add to dashboard", run: () => add(r.id), hint: "↵" },
                    { separator: true },
                    ...(["graph", "field2d", "field3d", "table", "stats", "swerve", "mechanism", "points", "console"] as PaneKind[]).map((k) => ({ label: `New ${PANE_LABEL[k].toLowerCase()}`, run: () => add(r.id, k) })),
                    { separator: true },
                    { label: "Copy name", run: () => void navigator.clipboard?.writeText(r.id.replace("\u0000", " ")) },
                  ]);
                }}
              >
                <span className="st-entry-caret">{r.expandable && <ChevronRight size={12} className={open.has(r.id) ? "is-open" : ""} />}</span>
                {r.folder && <Folder size={13} className="st-entry-folder" />}
                <span className="st-entry-name">{r.label}</span>
                {r.type && <span className="st-entry-type">{typeLabel(r.type)}</span>}
              </div>
            );
          })}
        </div>
        {!log && <div className="st-empty-hint is-static">Open a log to see its signals</div>}
        {log && !rows.length && <div className="st-empty-hint is-static">No signals match “{query}”</div>}
      </div>
    </aside>
  );
}
