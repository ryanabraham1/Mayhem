import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Command, FilePlus2, FolderOpen, LayoutGrid, Lock, MoreHorizontal, PanelLeft, PanelRight, Plus, TriangleAlert, Upload, X } from "lucide-react";
import { useStudio } from "./store";
import { activeDashboard, PANE_KINDS, PANE_LABEL, PALETTE, parseWorkspace, type Dashboard } from "./core/layout.ts";
import { EntryBrowser } from "./EntryBrowser";
import { DashboardView, PANE_ICON } from "./Tiles";
import { Timeline } from "./Timeline";
import { CommandPalette } from "./CommandPalette";
import { MenuHost, openMenu, type MenuItem } from "./Menu";
import { useStudioCommands, type StudioHost } from "./commands";
import { openFile } from "./actions";
import { formatTime } from "./views/canvas";
import "./studio.css";

function download(name: string, text: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function DashboardList({ editing, setEditing }: { editing: string | null; setEditing: (id: string | null) => void }) {
  const workspace = useStudio((s) => s.workspace);
  const s = useStudio.getState;
  const groups = useMemo(() => {
    const map = new Map<string, Dashboard[]>();
    for (const d of workspace.dashboards) {
      const key = d.folder ?? "";
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(d);
    }
    return [...map.entries()].sort(([a], [b]) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b)));
  }, [workspace]);
  const menu = (d: Dashboard, x: number, y: number) => {
    const folders = [...new Set(workspace.dashboards.map((x) => x.folder).filter(Boolean))] as string[];
    const items: MenuItem[] = [
      { label: "Rename", run: () => setEditing(d.id) },
      { label: d.locked ? "Unlock" : "Lock", run: () => s().setWorkspace({ ...s().workspace, dashboards: s().workspace.dashboards.map((x) => (x.id === d.id ? { ...x, locked: !d.locked } : x)) }) },
      { label: "Duplicate", run: () => s().setWorkspace({ ...s().workspace, dashboards: [...s().workspace.dashboards, { ...structuredClone(d), id: `dash-${Date.now().toString(36)}`, name: `${d.name} copy`, locked: false }] }) },
      { label: "Export…", run: () => download(`${d.name}.dashboard.json`, JSON.stringify({ version: 1, dashboards: [d], active: d.id }, null, 2)) },
      { separator: true },
      ...folders.filter((f) => f !== d.folder).map((f) => ({ label: `Move to ${f}`, run: () => s().changeDashboard((x) => ({ ...x, folder: f }), d.id) })),
      {
        label: "Move to new folder",
        run: () => {
          const used = new Set(folders);
          let name = "Folder";
          for (let i = 2; used.has(name); i++) name = `Folder ${i}`;
          s().changeDashboard((x) => ({ ...x, folder: name }), d.id);
        },
      },
      ...(d.folder ? [{ label: "Remove from folder", run: () => s().changeDashboard((x) => ({ ...x, folder: undefined }), d.id) }] : []),
      { separator: true },
      ...PALETTE.slice(0, 8).map((c) => ({ label: "Color", swatch: c, checked: d.color === c, run: () => s().changeDashboard((x) => ({ ...x, color: c }), d.id) })),
      { separator: true },
      { label: "Delete", danger: true, run: () => s().deleteDashboard(d.id) },
    ];
    openMenu(x, y, items);
  };
  return (
    <nav className="st-dashboards" aria-label="Dashboards">
      {groups.map(([folder, list]) => (
        <div key={folder || "-"} className="st-dash-group">
          {folder && <div className="st-dash-folder">{folder}</div>}
          {list.map((d) =>
            editing === d.id ? (
              <input
                key={d.id}
                className="st-dash-edit"
                defaultValue={d.name}
                autoFocus
                aria-label="Dashboard name"
                onFocus={(e) => e.target.select()}
                onBlur={(e) => {
                  const name = e.target.value.trim();
                  if (name) s().setWorkspace({ ...s().workspace, dashboards: s().workspace.dashboards.map((x) => (x.id === d.id ? { ...x, name } : x)) });
                  setEditing(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                  if (e.key === "Escape") setEditing(null);
                }}
              />
            ) : (
              <button
                key={d.id}
                className={`st-dash ${d.id === workspace.active ? "is-active" : ""}`}
                aria-current={d.id === workspace.active ? "page" : undefined}
                onClick={() => s().selectDashboard(d.id)}
                onDoubleClick={() => setEditing(d.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  menu(d, e.clientX, e.clientY);
                }}
              >
                <i style={{ background: d.color ?? "var(--faint)" }} />
                <span>{d.name}</span>
                {d.locked && <Lock size={11} aria-label="Locked" />}
                <span
                  className="st-dash-more"
                  role="button"
                  tabIndex={-1}
                  aria-label={`${d.name} options`}
                  onClick={(e) => {
                    e.stopPropagation();
                    menu(d, e.clientX, e.clientY);
                  }}
                >
                  <MoreHorizontal size={13} />
                </span>
              </button>
            ),
          )}
        </div>
      ))}
    </nav>
  );
}

export function StudioApp({ host = {}, brand, extraSidebar }: { host?: StudioHost; brand?: ReactNode; extraSidebar?: ReactNode }) {
  useStudioCommands(host);
  const log = useStudio((s) => s.log);
  const status = useStudio((s) => s.status);
  const error = useStudio((s) => s.error);
  const loadMs = useStudio((s) => s.loadMs);
  const workspace = useStudio((s) => s.workspace);
  const d = activeDashboard(workspace);
  const [palette, setPalette] = useState(false);
  const [sidebar, setSidebar] = useState(true);
  const [entries, setEntries] = useState(true);
  const [maximized, setMaximized] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const importInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = target.closest("input, textarea, select, [contenteditable=true]");
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey || palette) return;
      const s = useStudio.getState();
      switch (e.key) {
        case " ":
          if (target.closest("button")) return;
          s.setPlaying(!s.playing);
          break;
        case "ArrowLeft":
          s.seek(s.time - (e.shiftKey ? 5 : 0.02));
          break;
        case "ArrowRight":
          s.seek(s.time + (e.shiftKey ? 5 : 0.02));
          break;
        case "Home":
          if (s.log) s.seek(s.log.start);
          break;
        case "End":
          if (s.log) s.seek(s.log.end);
          break;
        case "b":
        case "B":
          if (s.log) s.addBookmark(s.time);
          break;
        case "f":
        case "F":
          if (s.focused) setMaximized((m) => (m ? null : s.focused));
          break;
        case "Escape":
          if (s.selection) s.setSelection(null);
          else setMaximized(null);
          break;
        case "[":
          s.setSpeed(s.speed / 2);
          break;
        case "]":
          s.setSpeed(s.speed * 2);
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [palette]);

  const open = async (file: File | undefined) => {
    if (!file) return;
    try {
      await openFile(file);
    } catch {
      /* shown in the error banner from the store */
    }
  };

  const addMenu = (e: React.MouseEvent) =>
    openMenu(
      e.clientX,
      e.clientY,
      PANE_KINDS.map((k) => ({ label: PANE_LABEL[k], run: () => useStudio.getState().addPane(k) })),
    );

  return (
    <div
      className={`st-app ${dragging ? "is-dropping" : ""}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.relatedTarget === null || !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        void open(e.dataTransfer.files[0]);
      }}
    >
      <MenuHost />
      <CommandPalette open={palette} close={() => setPalette(false)} />
      <input ref={fileInput} type="file" accept=".wpilog,.wpilog.gz,.gz" hidden aria-label="Open log file" onChange={(e) => (void open(e.target.files?.[0]), (e.target.value = ""))} />
      <input
        ref={importInput}
        type="file"
        accept=".json"
        hidden
        aria-label="Import dashboards"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          try {
            const w = parseWorkspace(JSON.parse(await f.text()));
            if (!w) return;
            const s = useStudio.getState();
            const ids = new Set(s.workspace.dashboards.map((x) => x.id));
            s.setWorkspace({ ...s.workspace, dashboards: [...s.workspace.dashboards, ...w.dashboards.filter((x) => !ids.has(x.id))], active: w.dashboards[0].id });
          } catch {
            /* not a dashboard file */
          }
        }}
      />
      {sidebar && (
        <aside className="st-side" aria-label="Studio sidebar">
          {brand}
          <div className="st-log-card">
            {log ? (
              <>
                <strong title={log.name}>{log.name}</strong>
                <span>
                  {formatTime(log.duration, 0)} · {log.entries.length.toLocaleString()} signals · {(log.sizeBytes / 1e6).toFixed(1)} MB
                </span>
                {loadMs !== undefined && <span className="st-muted">Opened in {loadMs < 1000 ? `${Math.round(loadMs)} ms` : `${(loadMs / 1000).toFixed(2)} s`}</span>}
              </>
            ) : (
              <span className="st-muted">{status === "loading" ? "Opening…" : "No log open"}</span>
            )}
            <div className="st-log-actions">
              <button className="st-btn st-btn-primary" onClick={() => fileInput.current?.click()}>
                <FolderOpen size={14} /> Open log
              </button>
              {log && (
                <button className="st-icon-btn" aria-label="Close log" title="Close log" onClick={() => useStudio.getState().closeLog()}>
                  <X size={14} />
                </button>
              )}
            </div>
          </div>
          {extraSidebar}
          <div className="st-side-head">
            <span>Dashboards</span>
            <button
              className="st-icon-btn"
              aria-label="New dashboard"
              title="New dashboard"
              onClick={(e) =>
                openMenu(e.clientX, e.clientY, [
                  { label: "Empty dashboard", run: () => setEditing(useStudio.getState().newDashboard().id) },
                  { label: "Built from this log", disabled: !log, run: () => useStudio.getState().newDashboard(undefined, true) },
                  { separator: true },
                  { label: "Import dashboards…", run: () => importInput.current?.click() },
                  { label: "Export all dashboards", run: () => download("mayhem-dashboards.json", JSON.stringify(useStudio.getState().workspace, null, 2)) },
                ])
              }
            >
              <Plus size={14} />
            </button>
          </div>
          <DashboardList editing={editing} setEditing={setEditing} />
        </aside>
      )}
      <div className="st-main">
        <div className="st-toolbar">
          <button className={`st-icon-btn ${sidebar ? "is-on" : ""}`} aria-label={sidebar ? "Hide sidebar" : "Show sidebar"} title="Sidebar" onClick={() => setSidebar((v) => !v)}>
            <PanelLeft size={15} />
          </button>
          <h2 className="st-dash-title">
            {d.color && <i style={{ background: d.color }} />}
            {d.name}
            {d.locked && <Lock size={12} aria-label="Locked" />}
          </h2>
          <div className="st-toolbar-views" role="toolbar" aria-label="Add a view">
            {(["graph", "field2d", "field3d", "table", "stats", "swerve", "console"] as const).map((k) => {
              const Icon = PANE_ICON[k];
              return (
                <button key={k} className="st-icon-btn" aria-label={`Add ${PANE_LABEL[k].toLowerCase()}`} title={`Add ${PANE_LABEL[k].toLowerCase()}`} disabled={d.locked} onClick={() => useStudio.getState().addPane(k)}>
                  <Icon size={15} />
                </button>
              );
            })}
            <button className="st-icon-btn" aria-label="More views" title="More views" disabled={d.locked} onClick={addMenu}>
              <LayoutGrid size={15} />
            </button>
          </div>
          <button className="st-palette-btn" onClick={() => setPalette(true)} aria-label="Open command palette">
            <Command size={13} /> <span>Search</span> <kbd>⌘K</kbd>
          </button>
          <button className={`st-icon-btn ${entries ? "is-on" : ""}`} aria-label={entries ? "Hide signals" : "Show signals"} title="Signals" onClick={() => setEntries((v) => !v)}>
            <PanelRight size={15} />
          </button>
        </div>
        {error && error !== dismissed && (
          <div className="st-banner" role="alert">
            <TriangleAlert size={15} />
            <span>{error}</span>
            <button className="st-icon-btn" aria-label="Dismiss" onClick={() => setDismissed(error)}>
              <X size={13} />
            </button>
          </div>
        )}
        {log?.truncated && (
          <div className="st-banner is-warn" role="status">
            <TriangleAlert size={15} />
            <span>{log.truncated}</span>
          </div>
        )}
        <div className="st-body">
          {log || status === "loading" ? (
            <DashboardView d={d} maximized={maximized} setMaximized={setMaximized} />
          ) : (
            <div className="st-welcome">
              <div className="st-welcome-card">
                <span className="st-welcome-icon">
                  <FilePlus2 size={22} />
                </span>
                <h1>Open a robot log</h1>
                <p>Drop a .wpilog here, or open one. Logs open in a moment, even large ones, and nothing leaves this computer.</p>
                <div className="st-empty-actions">
                  <button className="st-btn st-btn-primary" onClick={() => fileInput.current?.click()}>
                    <Upload size={14} /> Open log
                  </button>
                  <button className="st-btn" onClick={() => setPalette(true)}>
                    <Command size={14} /> Commands
                  </button>
                </div>
                <dl className="st-shortcuts">
                  <dt>Space</dt>
                  <dd>Play / pause</dd>
                  <dt>← →</dt>
                  <dd>Step (Shift: 5 s)</dd>
                  <dt>Drag in a graph</dt>
                  <dd>Measure a span</dd>
                  <dt>Scroll</dt>
                  <dd>Zoom time</dd>
                  <dt>⌘K</dt>
                  <dd>Search anything</dd>
                </dl>
              </div>
            </div>
          )}
          {status === "loading" && (
            <div className="st-loading" role="status">
              <span className="st-spinner" /> Opening log…
            </div>
          )}
        </div>
        <Timeline />
      </div>
      {entries && <EntryBrowser />}
      {dragging && <div className="st-dropzone">Drop to open</div>}
    </div>
  );
}
