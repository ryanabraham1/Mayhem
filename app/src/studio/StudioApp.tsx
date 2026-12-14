import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Command, Download, FilePlus2, FileText, FolderOpen, Keyboard, Lock, MoreHorizontal, PanelLeft, PanelRight, PictureInPicture2, Plus, Radio, Search, Settings, TriangleAlert, Unplug, X } from "lucide-react";
import { useStudio } from "./store";
import { activeDashboard, duplicateDashboard, PANE_KINDS, PANE_LABEL, PALETTE, parseWorkspace, type Dashboard } from "./core/layout.ts";
import { EntryBrowser } from "./EntryBrowser";
import { DashboardView, PANE_ICON } from "./Tiles";
import { Timeline } from "./Timeline";
import { LiveSessions } from "./LiveSessions";
import { CommandPalette } from "./CommandPalette";
import { MenuHost, openMenu, openMenuAt, type MenuItem } from "./Menu";
import { Notice } from "./Notice";
import { useStudioCommands, type StudioHost } from "./commands";
import { addFiles, openFiles } from "./actions";
import { addLibraryLog, OpenLogTools } from "./LogTools";
import { CloudDashboards } from "./CloudDashboards";
import { LiveOptions, useLiveSettingsSummary } from "./LiveOptions";
import { openExportDialog } from "./ExportDialog";
import { useSignalTree } from "./signalTree";
import { usePrefs } from "./prefs";
import { ExportDialog } from "./ExportDialog";
import { LOG_FILE_ACCEPT } from "./core/convert.ts";
import { setHootConverter } from "./hoot";
import { HootNotice } from "./HootNotice";
import { formatTime } from "./views/canvas";
import { ALT, MOD, NEW_VIEW_KEYS, useShortcuts, useShortcutCommands, type ShortcutHost } from "./shortcuts";
import { ShortcutsHelp } from "./ShortcutsHelp";
import { closeDashboard, reopenDashboard } from "./DashboardHistory";
import { ComputedEditorHost } from "./ComputedEditor";
import { popOut, setWindowOpener, useHubSync } from "./popout";
import { setVideoHost } from "./video/videoHost";
import { setCameraHost } from "./video/cameraHost";
import "./studio.css";

function download(name: string, text: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

const LIBRARY_KEY = "mayhem.studio.library";
/** An open or closed sidebar the person chose (null: never chose, so Studio picks by the window). */
const remembered = (key: string): boolean | null => {
  try {
    const v = localStorage.getItem(key);
    return v === null ? null : v === "open";
  } catch {
    return null;
  }
};
/** Below this window width a dashboard of side-by-side views starts with the library closed, so each view keeps its room. */
const LAPTOP = 1360;
const useNarrow = () => {
  const query = `(max-width: ${LAPTOP - 1}px)`;
  const [narrow, setNarrow] = useState(() => typeof matchMedia !== "undefined" && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia === "undefined") return;
    const m = matchMedia(query);
    const change = () => setNarrow(m.matches);
    m.addEventListener("change", change);
    return () => m.removeEventListener("change", change);
  }, [query]);
  return narrow;
};
/** Whether a dashboard puts views side by side (a row split anywhere in it). */
const sideBySide = (d: Dashboard) => {
  const walk = (t: Dashboard["root"]): boolean => !!t && t.type === "split" && (t.dir === "row" || t.children.some(walk));
  return walk(d.root);
};

/** The views to add, with their icons and AdvantageScope's Alt+letter shortcuts. */
export function addViewItems(): MenuItem[] {
  return PANE_KINDS.map((k) => {
    const Icon = PANE_ICON[k];
    const key = NEW_VIEW_KEYS.find(([, kind]) => kind === k)?.[2];
    return { label: PANE_LABEL[k], icon: <Icon size={15} />, hint: key ? `${ALT}+${key}` : undefined, run: () => useStudio.getState().addPane(k) };
  });
}
const remember = (key: string, open: boolean) => {
  try {
    localStorage.setItem(key, open ? "open" : "closed");
  } catch {
    /* storage blocked */
  }
};

const DASHBOARD_MIME = "application/x-mayhem-dashboard";

/** One tab per dashboard, grouped by folder; right-click or ⋯ for rename, lock, folder, color, delete; drag to reorder. */
function DashboardTabs({ editing, setEditing, importDashboards }: { editing: string | null; setEditing: (id: string | null) => void; importDashboards: () => void }) {
  const workspace = useStudio((s) => s.workspace);
  const hasLog = useStudio((s) => !!s.log);
  const s = useStudio.getState;
  const ordered = useMemo(() => [...workspace.dashboards].sort((a, b) => (a.folder ?? "").localeCompare(b.folder ?? "")), [workspace]);
  // Dragging a tab moves it before or after the tab it is dropped on (into that tab's folder).
  const [drag, setDrag] = useState<{ id: string; over?: string; after?: boolean } | null>(null);
  const dropTab = (target: Dashboard, after: boolean) => {
    const id = drag?.id;
    setDrag(null);
    if (!id || id === target.id) return;
    const st = s();
    if ((st.workspace.dashboards.find((x) => x.id === id)?.folder ?? undefined) !== (target.folder ?? undefined)) st.changeDashboard((x) => ({ ...x, folder: target.folder }), id);
    const rest = s().workspace.dashboards.filter((x) => x.id !== id);
    const at = rest.findIndex((x) => x.id === target.id);
    s().moveDashboard(id, at + (after ? 1 : 0));
  };
  const rename = (d: Dashboard, name: string) => s().setWorkspace({ ...s().workspace, dashboards: s().workspace.dashboards.map((x) => (x.id === d.id ? { ...x, name } : x)) });
  const menu = (d: Dashboard, x: number, y: number) => {
    const folders = [...new Set(workspace.dashboards.map((x) => x.folder).filter(Boolean))] as string[];
    const items: MenuItem[] = [
      { label: "Rename", run: () => setEditing(d.id) },
      { label: d.locked ? "Unlock" : "Lock", run: () => s().changeDashboard((x) => ({ ...x, locked: !d.locked }), d.id) },
      { label: "Duplicate", run: () => s().setWorkspace({ ...s().workspace, dashboards: [...s().workspace.dashboards, duplicateDashboard(d)] }) },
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
      { label: "Reopen closed dashboard", disabled: !s().closed.length, run: reopenDashboard },
      { label: "Delete", danger: true, disabled: workspace.dashboards.length < 2, run: () => closeDashboard(d.id) },
    ];
    openMenu(x, y, items);
  };
  return (
    <div className="st-tabs">
      <div className="st-tab-list" role="tablist" aria-label="Dashboards">
        {ordered.map((d, i) => {
          const folderStart = d.folder && d.folder !== ordered[i - 1]?.folder;
          return (
            <div
              key={d.id}
              className={`st-tab-wrap ${drag?.id === d.id ? "is-dragging" : ""} ${drag && drag.over === d.id && drag.id !== d.id ? (drag.after ? "is-drop-after" : "is-drop-before") : ""}`}
              draggable={editing !== d.id}
              onDragStart={(e) => {
                e.dataTransfer.setData(DASHBOARD_MIME, d.id);
                e.dataTransfer.effectAllowed = "move";
                setDrag({ id: d.id });
              }}
              onDragOver={(e) => {
                if (!drag || !e.dataTransfer.types.includes(DASHBOARD_MIME)) return;
                e.preventDefault();
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                const after = e.clientX > r.left + r.width / 2;
                if (drag.over !== d.id || drag.after !== after) setDrag({ ...drag, over: d.id, after });
              }}
              onDrop={(e) => {
                if (!drag) return;
                e.preventDefault();
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                dropTab(d, e.clientX > r.left + r.width / 2);
              }}
              onDragEnd={() => setDrag(null)}
            >
              {folderStart && <span className="st-tab-folder">{d.folder}</span>}
              {editing === d.id ? (
                <input
                  className="st-tab-edit"
                  defaultValue={d.name}
                  autoFocus
                  aria-label="Dashboard name"
                  onFocus={(e) => e.target.select()}
                  onBlur={(e) => {
                    const name = e.target.value.trim();
                    if (name) rename(d, name);
                    setEditing(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    if (e.key === "Escape") setEditing(null);
                  }}
                />
              ) : (
                <button
                  role="tab"
                  className="st-tab"
                  aria-selected={d.id === workspace.active}
                  title={d.folder ? `${d.folder} / ${d.name}` : d.name}
                  onClick={() => s().selectDashboard(d.id)}
                  onDoubleClick={() => setEditing(d.id)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    menu(d, e.clientX, e.clientY);
                  }}
                >
                  {d.color && <i style={{ background: d.color }} />}
                  <span>{d.name}</span>
                  {d.locked && <Lock size={11} aria-label="Locked" />}
                  <span
                    className="st-tab-more"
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
              )}
            </div>
          );
        })}
      </div>
      <button
        className="st-icon-btn"
        aria-label="New dashboard"
        title="New dashboard"
        onClick={(e) =>
          openMenu(e.clientX, e.clientY, [
            { label: "Empty dashboard", run: () => setEditing(useStudio.getState().newDashboard().id) },
            { label: "Built from this log", disabled: !hasLog, run: () => useStudio.getState().newDashboard(undefined, true) },
            { label: "Reopen closed dashboard", disabled: !useStudio.getState().closed.length, run: reopenDashboard },
            { separator: true },
            { label: "Import dashboards…", run: importDashboards },
            { label: "Export all dashboards", run: () => download("mayhem-dashboards.json", JSON.stringify(useStudio.getState().workspace, null, 2)) },
          ])
        }
      >
        <Plus size={15} />
      </button>
    </div>
  );
}

/** The open log and the logs it can switch to: the app's library, plus whatever the host adds (team cloud). */
const ROBOT_KEY = "mayhem.studio.robot";
/** Live NetworkTables: where to connect, the connection's state, and saving what was recorded. */
function RobotSection({ defaultAddress, setRobot }: { defaultAddress?: string; setRobot?: (address: string) => void }) {
  const live = useStudio((s) => s.live);
  const log = useStudio((s) => s.log);
  // In the app the robot address is the app's (the Robot page shows the same one); on its own Studio remembers one.
  const [address, setAddress] = useState(() => {
    if (setRobot) return defaultAddress ?? "";
    try {
      return localStorage.getItem(ROBOT_KEY) ?? defaultAddress ?? "";
    } catch {
      return defaultAddress ?? "";
    }
  });
  useEffect(() => {
    if (setRobot && defaultAddress !== undefined) setAddress(defaultAddress);
  }, [setRobot, defaultAddress]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const changed = useLiveSettingsSummary();
  const insecure = typeof location !== "undefined" && location.protocol === "https:";
  const connect = () => {
    const a = address.trim() || defaultAddress || "sim";
    if (setRobot) setRobot(a);
    else
      try {
        localStorage.setItem(ROBOT_KEY, a);
      } catch {
        /* storage blocked */
      }
    useStudio.getState().connectLive(a, { source: usePrefs.getState().liveSource });
  };
  const save = () => {
    const bytes = useStudio.getState().liveBytes();
    if (!bytes) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/octet-stream" }));
    a.download = `live_${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.wpilog`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  // Collapsed while a file is reviewed; open with nothing to show. An active connection or its error stays open.
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  // Once connected, it stays open after disconnecting: the person is using it.
  useEffect(() => {
    if (live) setUserOpen(true);
  }, [live]);
  const expanded = !!live || (userOpen ?? !log);
  const stateText = live ? (live.state === "connected" ? `Streaming from ${live.host}` : live.state === "connecting" ? `Connecting to ${live.host}…` : (live.detail ?? `Waiting for ${live.host}…`)) : "";
  return (
    <section className={`st-lib-section ${expanded ? "" : "is-collapsed"}`} aria-label="Live robot">
      <div className="st-lib-head">
        {live ? (
          <h2>
            <Radio size={14} aria-hidden /> Live robot
          </h2>
        ) : (
          <button type="button" className="st-lib-disclosure" aria-expanded={expanded} onClick={() => setUserOpen(!expanded)}>
            <Radio size={14} aria-hidden />
            <span>Live robot</span>
            <ChevronRight size={14} aria-hidden className="st-lib-chevron" />
          </button>
        )}
        {live && <span className={`st-live-dot is-${live.state}`} title={live.state} />}
        {expanded && (!insecure || live) && (
          <button
            className={settingsOpen ? "st-icon-btn is-on" : "st-icon-btn"}
            aria-label="Live data settings"
            title={changed.length ? `Live data settings: ${changed.join(", ")}` : "Live data settings"}
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen(!settingsOpen)}
          >
            <Settings size={15} />
          </button>
        )}
      </div>
      {live ? (
        <>
          <p className="st-lib-note" role="status">
            {stateText}
            {log && live.state === "connected" ? ` · ${log.entries.length.toLocaleString()} signals` : ""}
            {live.full ? ". The recording is full (1 GB), so new values aren't recorded: save it, then connect again to keep watching." : ""}
          </p>
          <div className="st-lib-buttons">
            <button className="st-btn st-btn-sm" disabled={!log} onClick={save} title="Save everything recorded so far as a .wpilog file">
              <Download size={13} /> Save log
            </button>
            <button className="st-btn st-btn-sm" onClick={() => useStudio.getState().disconnectLive()}>
              <Unplug size={13} /> Disconnect
            </button>
          </div>
        </>
      ) : !expanded ? null : insecure ? (
        <p className="st-lib-note">Live data needs the Mayhem desktop app: browsers block robot connections from secure pages.</p>
      ) : (
        <form
          className="st-lib-connect"
          onSubmit={(e) => {
            e.preventDefault();
            connect();
          }}
        >
          <label className="st-search st-lib-address">
            <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder={defaultAddress || "Team, address or sim"} aria-label="Robot address" title="Enter a team number, an address, or sim for a local simulator" spellCheck={false} />
          </label>
          <button type="submit" className="st-btn st-btn-sm st-btn-primary">
            <Radio size={13} /> Connect
          </button>
        </form>
      )}
      {expanded &&
        (settingsOpen ? (
          <>
            {!live && <p className="st-lib-note">Enter a team number, an address, or sim for a local simulator.</p>}
            <LiveOptions />
          </>
        ) : (
          changed.length > 0 && <p className="st-lib-note st-live-more-sum">Settings: {changed.join(" · ")}</p>
        ))}
    </section>
  );
}

/** The open log first: its name, size, and the ways to open, add or export a log. Hidden while live. */
function CurrentLogSection({ openFilePicker }: { openFilePicker: () => void }) {
  const log = useStudio((s) => s.log);
  const status = useStudio((s) => s.status);
  const live = useStudio((s) => s.live);
  return (
    <section className="st-lib-section" aria-label="Current log" hidden={!!live}>
      <div className="st-lib-head">
        <h2>Current log</h2>
        {log && (
          <button
            className="st-icon-btn"
            aria-label="Current log options"
            title="Options"
            aria-haspopup="menu"
            onClick={(e) =>
              openMenuAt(
                e.currentTarget,
                [
                  { label: "Export log…", run: openExportDialog },
                  { separator: true },
                  { label: "Close log", run: () => useStudio.getState().closeLog() },
                ],
                "right",
              )
            }
          >
            <MoreHorizontal size={15} />
          </button>
        )}
      </div>
      {log ? (
        <div className="st-lib-current">
          <strong title={log.name}>
            <FileText size={14} aria-hidden />
            <span>{log.name}</span>
          </strong>
          <span>
            {formatTime(log.duration, 1)} · {log.entries.length.toLocaleString()} signals · {(log.sizeBytes / 1e6).toFixed(1)} MB
          </span>
        </div>
      ) : (
        <p className="st-lib-note">{status === "loading" ? "Opening…" : "No log open."}</p>
      )}
      <OpenLogTools openFilePicker={openFilePicker} />
    </section>
  );
}

function LibraryPanel({ host, extra, openFilePicker, overlay, close }: { host: StudioHost; extra?: ReactNode; openFilePicker: () => void; overlay?: boolean; close?: () => void }) {
  const log = useStudio((s) => s.log);
  const [filter, setFilter] = useState("");
  const [opening, setOpening] = useState<string | null>(null);
  const library = host.library?.() ?? null;
  const live = useStudio((s) => s.live);
  const shown = library?.filter((l) => l.name.toLowerCase().includes(filter.trim().toLowerCase()));
  // The source in use first: a live connection while there is one, else the log being reviewed.
  return (
    <aside className={`st-library ${overlay ? "is-overlay" : ""}`} aria-label="Library" onKeyDown={(e) => overlay && e.key === "Escape" && close?.()}>
      {/* Keyed, so the Live robot section moves without losing its state (open after a disconnect). */}
      {(live ? ["live", "log"] : ["log", "live"]).map((k) => (k === "live" ? <RobotSection key={k} defaultAddress={host.robot} setRobot={host.setRobot} /> : <CurrentLogSection key={k} openFilePicker={openFilePicker} />))}
      <LiveSessions />
      {library && (
        <section className="st-lib-section is-grow">
          <div className="st-lib-head">
            <h2>Library</h2>
            <span className="st-lib-count">{library.length}</span>
          </div>
          {library.length > 6 && (
            <label className="st-search">
              <Search size={13} />
              <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter logs" aria-label="Filter library logs" />
            </label>
          )}
          {library.length === 0 ? (
            <p className="st-lib-note">
              Import a log in{" "}
              {host.openLogs ? (
                <button type="button" className="st-link-btn st-inline-link" onClick={host.openLogs}>
                  Logs
                </button>
              ) : (
                "Logs"
              )}{" "}
              to keep it here.
            </p>
          ) : (
            <ul className="st-lib-list">
              {shown!.map((l) => (
                <li key={l.id} className="st-lib-item-wrap">
                  <button
                    className="st-lib-item"
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openMenu(e.clientX, e.clientY, [
                        { label: "Open", run: () => void host.openLibraryLog?.(l.id).catch((err) => useStudio.setState({ error: err instanceof Error ? err.message : String(err) })) },
                        { label: "Add to the open log", disabled: !log || !!live || !host.readLibraryLog, run: () => void addLibraryLog(host, l.id).catch(() => undefined) },
                      ]);
                    }}
                    aria-current={log?.name === l.name ? "true" : undefined}
                    disabled={opening !== null}
                    onClick={async () => {
                      setOpening(l.id);
                      try {
                        await host.openLibraryLog?.(l.id);
                      } catch (e) {
                        // Opening can fail before the store sees the bytes (a missing file).
                        useStudio.setState({ error: e instanceof Error ? e.message : String(e) });
                      } finally {
                        setOpening(null);
                      }
                    }}
                  >
                    <span>{l.name}</span>
                    <em>{opening === l.id ? "Opening…" : l.duration !== undefined ? formatTime(l.duration, 0) : ""}</em>
                  </button>
                  {log && !live && host.readLibraryLog && log.name !== l.name && (
                    <button
                      className="st-icon-btn st-lib-add"
                      aria-label={`Add ${l.name} to the open log`}
                      title="Add to the open log, lined up in time"
                      disabled={opening !== null}
                      onClick={async () => {
                        setOpening(l.id);
                        try {
                          await addLibraryLog(host, l.id);
                        } catch {
                          /* shown in the error banner */
                        } finally {
                          setOpening(null);
                        }
                      }}
                    >
                      <Plus size={13} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {extra}
    </aside>
  );
}

export function StudioApp({ host = {}, brand, libraryExtra }: { host?: StudioHost; brand?: ReactNode; libraryExtra?: ReactNode }) {
  useStudioCommands(host);
  useEffect(() => {
    setHootConverter(host.convertHoot ?? null);
    return () => setHootConverter(null);
  }, [host.convertHoot]);
  const log = useStudio((s) => s.log);
  const status = useStudio((s) => s.status);
  const error = useStudio((s) => s.error);
  const workspace = useStudio((s) => s.workspace);
  const live = useStudio((s) => s.live);
  const d = activeDashboard(workspace);
  const [palette, setPalette] = useState(false);
  // The library: as the person last left it; never chosen, open unless a laptop-sized window shows a replay side by side.
  const narrow = useNarrow();
  const [libraryChoice, setLibraryChoice] = useState(() => remembered(LIBRARY_KEY));
  const autoClosed = narrow && !live && sideBySide(d);
  const library = libraryChoice ?? !autoClosed;
  // Opened on a laptop where it would squeeze the views, it lies over them and Escape or a click outside closes it.
  const overlay = libraryChoice === true && autoClosed;
  const setLibrary = (open: boolean) => (setLibraryChoice(open), remember(LIBRARY_KEY, open));
  const libraryNow = useRef(library);
  libraryNow.current = library;
  const [entries, setEntries] = useState(true);
  const reveal = useSignalTree((t) => t.reveal);
  useEffect(() => {
    if (reveal) setEntries(true);
  }, [reveal]);
  const [maximized, setMaximized] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const [help, setHelp] = useState(false);
  useHubSync();
  useEffect(() => {
    setWindowOpener(host.openWindow ?? null);
    return () => setWindowOpener(null);
  }, [host.openWindow]);
  useEffect(() => {
    setVideoHost(host.video ?? null);
    return () => setVideoHost(null);
  }, [host.video]);
  useEffect(() => {
    setCameraHost(host.cameras ?? null);
    return () => setCameraHost(null);
  }, [host.cameras]);
  const popOutFocused = () => {
    const st = useStudio.getState();
    const dash = activeDashboard(st.workspace);
    const pane = st.focused && dash.panes[st.focused] ? dash.panes[st.focused] : null;
    popOut(dash.id, pane?.id, pane ? (pane.title ?? PANE_LABEL[pane.kind]) : dash.name).catch((e) => useStudio.setState({ error: e instanceof Error ? e.message : String(e) }));
  };
  const shortcutHost = useMemo<ShortcutHost>(
    () => ({
      toggleSignals: () => setEntries((v) => !v),
      toggleLibrary: () => {
        const open = !libraryNow.current;
        setLibraryChoice(open);
        remember(LIBRARY_KEY, open);
      },
      toggleHelp: () => setHelp((v) => !v),
      openFile: () => fileInput.current?.click(),
      addViewMenu: () => {
        const button = document.querySelector(".st-add-view");
        if (button) openMenuAt(button, addViewItems(), "right");
        else openMenu(200, 60, addViewItems());
      },
      popOut: popOutFocused,
    }),
    [],
  );
  useShortcuts(shortcutHost, palette || help);
  useShortcutCommands(shortcutHost);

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
        case "ArrowRight":
          // One AdvantageKit cycle (or 20 ms), as AdvantageScope steps; Shift jumps 5 s.
          if (e.shiftKey) s.seek(s.time + (e.key === "ArrowRight" ? 5 : -5));
          else s.stepCycle(e.key === "ArrowRight");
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

  const open = async (files: FileList | null | undefined) => {
    if (!files?.length) return;
    try {
      await openFiles([...files]);
    } catch {
      /* shown in the error banner from the store */
    }
  };


  return (
    <div
      className={`st-app ${dragging ? "is-dropping" : ""} ${narrow ? "is-laptop" : ""}`}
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
        // With a log open, the drop zone offers "Add to this log" beside "Open".
        if ((e.target as HTMLElement).closest?.("[data-drop='add']")) void addFiles([...e.dataTransfer.files]).catch(() => undefined);
        else void open(e.dataTransfer.files);
      }}
    >
      <MenuHost />
      <Notice />
      <ComputedEditorHost />
      <CommandPalette open={palette} close={() => setPalette(false)} />
      {help && <ShortcutsHelp host={shortcutHost} close={() => setHelp(false)} />}
      <input ref={fileInput} type="file" accept={LOG_FILE_ACCEPT} multiple hidden aria-label="Open log file" onChange={(e) => (void open(e.target.files), (e.target.value = ""))} />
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
      <div className="st-toolbar">
        {brand}
        <button className={`st-icon-btn ${library ? "is-on" : ""}`} aria-label={library ? "Hide library" : "Show library"} aria-pressed={library} data-tip={`${library ? "Hide" : "Show"} library`} onClick={() => setLibrary(!library)}>
          <PanelLeft size={15} />
        </button>
        {host.dashboards && <CloudDashboards {...host.dashboards} />}
        <DashboardTabs editing={editing} setEditing={setEditing} importDashboards={() => importInput.current?.click()} />
        <button className="st-add-view" aria-haspopup="menu" disabled={d.locked} title={d.locked ? "This dashboard is locked" : `Add a view (${MOD}+T)`} onClick={(e) => openMenuAt(e.currentTarget, addViewItems(), "right")}>
          <Plus size={15} aria-hidden /> Add view <ChevronDown size={14} aria-hidden />
        </button>
        <span className="st-toolbar-sep" />
        <button className="st-icon-btn" aria-label="Pop out into a window" data-tip={`Pop out (${MOD}+Shift+T)`} title="Pop the focused pane (or this dashboard) out into its own window" onClick={popOutFocused}>
          <PictureInPicture2 size={15} />
        </button>
        <button className="st-icon-btn" aria-label="Keyboard shortcuts" data-tip="Keyboard shortcuts (?)" onClick={() => setHelp(true)}>
          <Keyboard size={15} />
        </button>
        <button className="st-palette-btn" onClick={() => setPalette(true)} aria-label="Commands" title={`Commands: views, signals, settings (${MOD}+K)`}>
          <Search size={14} aria-hidden /> <span>Commands</span> <kbd aria-hidden>{MOD === "⌘" ? "⌘ K" : "Ctrl K"}</kbd>
        </button>
        <button className={`st-icon-btn ${entries ? "is-on" : ""}`} aria-label={entries ? "Hide signals" : "Show signals"} aria-pressed={entries} data-tip={`${entries ? "Hide" : "Show"} signals`} onClick={() => setEntries((v) => !v)}>
          <PanelRight size={15} />
        </button>
      </div>
      <div className="st-work">
        {library && <LibraryPanel host={host} extra={libraryExtra} openFilePicker={() => fileInput.current?.click()} overlay={overlay} close={() => setLibrary(false)} />}
        {library && overlay && <div className="st-library-scrim" aria-hidden onPointerDown={() => setLibrary(false)} />}
        <div className="st-main">
        {error && error !== dismissed && (
          <div className="st-banner" role="alert">
            <TriangleAlert size={15} />
            <span>{error}</span>
            <button className="st-icon-btn" aria-label="Dismiss" onClick={() => setDismissed(error)}>
              <X size={13} />
            </button>
          </div>
        )}
        <HootNotice />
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
                <p>Drop a log here, pick one from the library, or connect to a robot to watch it live.</p>
                <div className="st-empty-actions">
                  <button className="st-btn st-btn-primary" onClick={() => fileInput.current?.click()}>
                    <FolderOpen size={14} /> Open file…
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
              <span className="st-spinner" /> {live ? (live.state === "connected" ? `Waiting for data from ${live.host}…` : `Connecting to ${live.host}…`) : "Opening log…"}
              {live && (
                <button className="st-btn st-btn-sm" onClick={() => useStudio.getState().disconnectLive()}>
                  Cancel
                </button>
              )}
            </div>
          )}
        </div>
          {(log || status === "loading") && <Timeline />}
        </div>
        {entries && log && <EntryBrowser />}
      </div>
      {dragging && (log && !live ? <SplitDropzone /> : <div className="st-dropzone">Drop to open</div>)}
      <ExportDialog />
    </div>
  );
}

/** Dropping files with a log open: open them instead, or add them to it (AdvantageScope's Add New Log). */
function SplitDropzone() {
  const [hot, setHot] = useState<"open" | "add">("open");
  return (
    <div className="st-dropzone is-split">
      <div className={`st-drop-target ${hot === "open" ? "is-hot" : ""}`} data-drop="open" onDragOver={() => setHot("open")}>
        Open
        <small>Replace the open log</small>
      </div>
      <div className={`st-drop-target ${hot === "add" ? "is-hot" : ""}`} data-drop="add" onDragOver={() => setHot("add")}>
        Add to this log
        <small>Lined up in time, under /Log1, /Log2…</small>
      </div>
    </div>
  );
}
