import { create } from "zustand";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type SetStateAction } from "react";
import { ChevronDown, ChevronRight, CloudAlert, CloudCheck, CloudDownload, CloudOff, CloudUpload, Command, Download, FilePlus2, FileText, FolderOpen, Keyboard, Link2, Lock, MoreHorizontal, PanelLeft, PanelRight, PictureInPicture2, Plus, Radio, Search, Settings, TriangleAlert, Unplug, Users, X } from "lucide-react";
import { useStudio, warmLogReader } from "./store";
import { activeDashboard, duplicateDashboard, MENU_KINDS, PANE_LABEL, viewLabel, PALETTE, parseWorkspace, type Dashboard } from "./core/layout.ts";
import { EntryBrowser } from "./EntryBrowser";
import { DashboardView, notePanePositions, PANE_ICON } from "./Tiles";
import { Timeline } from "./Timeline";
import { LiveSessions } from "./LiveSessions";
import { CommandPalette } from "./CommandPalette";
import { MenuHost, openMenu, openMenuAt, type MenuItem } from "./Menu";
import { Notice } from "./Notice";
import { useStudioCommands, type StudioHost } from "./commands";
import { addFiles, openFiles } from "./actions";
import { addLibraryLog, OpenLogTools } from "./LogTools";
import { FolderGroupedList } from "./LibraryFolders";
import { CloudSync, cloudReachable, copyLink, dashboardShare, deleteRow, isDirty, openRow, shareForLink, shareRow, stopSyncing, syncDashboard, teamLink, useCloud, type CloudHost, type CloudRow } from "./CloudDashboards";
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
import { MOTION, usePresence } from "../motion";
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
  return MENU_KINDS.map((k) => {
    const Icon = PANE_ICON[k];
    const key = NEW_VIEW_KEYS.find(([, kind]) => kind === k)?.[2];
    return { label: viewLabel(k), icon: <Icon size={15} />, hint: key ? `${ALT}+${key}` : undefined, run: () => useStudio.getState().addPane(k) };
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

/** One tab per dashboard, grouped by folder; right-click or ⋯ for rename, lock, folder, color, delete; drag to reorder.
 *  With 3256 Tools, a Cloud section follows: a tab dragged into it syncs, dragged back out it stops. */
function DashboardTabs({ editing, setEditing, importDashboards, cloud }: { editing: string | null; setEditing: (id: string | null) => void; importDashboards: () => void; cloud?: CloudHost }) {
  const workspace = useStudio((s) => s.workspace);
  const hasLog = useStudio((s) => !!s.log);
  const links = useCloud((c) => c.links);
  const rows = useCloud((c) => c.rows);
  const cloudError = useCloud((c) => c.error);
  const cloudBusy = useCloud((c) => c.busy);
  const cloudOffline = useCloud((c) => c.offline);
  const notice = useCloud((c) => c.notice);
  const s = useStudio.getState;
  const ordered = useMemo(() => [...workspace.dashboards].sort((a, b) => (a.folder ?? "").localeCompare(b.folder ?? "")), [workspace]);
  const synced = (d: Dashboard) => !!cloud && !!links[d.id];
  const local = ordered.filter((d) => !synced(d));
  const inCloud = ordered.filter(synced);
  // Cloud dashboards with no tab here: yours from another device, or shared by a teammate.
  const remote = cloud ? rows.filter((r) => !workspace.dashboards.some((d) => links[d.id]?.id === r.id)) : [];
  // Dragging a tab moves it before or after the tab it is dropped on (into that tab's folder and section).
  const [drag, setDrag] = useState<{ id: string; over?: string; after?: boolean } | null>(null);
  const [overCloud, setOverCloud] = useState<"cloud" | "local" | null>(null);
  const moveSection = (id: string, toCloud: boolean) => {
    if (!cloud || !!links[id] === toCloud) return;
    if (toCloud) void syncDashboard(cloud.request, id);
    else void stopSyncing(cloud.request, id);
  };
  const dropTab = (target: Dashboard, after: boolean) => {
    const id = drag?.id;
    setDrag(null);
    setOverCloud(null);
    if (!id || id === target.id) return;
    moveSection(id, synced(target));
    const st = s();
    if ((st.workspace.dashboards.find((x) => x.id === id)?.folder ?? undefined) !== (target.folder ?? undefined)) st.changeDashboard((x) => ({ ...x, folder: target.folder }), id);
    const rest = s().workspace.dashboards.filter((x) => x.id !== id);
    const at = rest.findIndex((x) => x.id === target.id);
    s().moveDashboard(id, at + (after ? 1 : 0));
  };
  const zone = (toCloud: boolean) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!drag || !e.dataTransfer.types.includes(DASHBOARD_MIME)) return;
      e.preventDefault();
      const want = toCloud ? "cloud" : "local";
      if (overCloud !== want) setOverCloud(want);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setOverCloud(null);
    },
    onDrop: (e: React.DragEvent) => {
      if (!drag) return;
      e.preventDefault();
      setDrag(null);
      setOverCloud(null);
      moveSection(drag.id, toCloud);
    },
  });
  const rename = (d: Dashboard, name: string) => s().setWorkspace({ ...s().workspace, dashboards: s().workspace.dashboards.map((x) => (x.id === d.id ? { ...x, name } : x)) });
  const cloudItems = (d: Dashboard): MenuItem[] => {
    if (!cloud) return [];
    if (!links[d.id]) return [{ label: "Sync to cloud", run: () => void syncDashboard(cloud.request, d.id) }, { separator: true }];
    const row = rows.find((r) => r.id === links[d.id].id);
    return [
      ...(row ? [{ label: row.shared ? "Make private" : "Share with team", run: () => void shareRow(cloud.request, row) }] : []),
      ...(row?.shared ? [{ label: "Copy team link", run: () => void copyLink(cloud.site, row) }] : []),
      { label: "Stop syncing", run: () => void stopSyncing(cloud.request, d.id) },
      { separator: true },
    ];
  };
  const menu = (d: Dashboard, x: number, y: number) => {
    const folders = [...new Set(workspace.dashboards.map((x) => x.folder).filter(Boolean))] as string[];
    const items: MenuItem[] = [
      { label: "Rename", run: () => setEditing(d.id) },
      { label: d.locked ? "Unlock" : "Lock", run: () => s().changeDashboard((x) => ({ ...x, locked: !d.locked }), d.id) },
      { label: "Duplicate", run: () => s().setWorkspace({ ...s().workspace, dashboards: [...s().workspace.dashboards, duplicateDashboard(d)] }) },
      { label: "Export…", run: () => download(`${d.name}.dashboard.json`, JSON.stringify({ version: 1, dashboards: [d], active: d.id }, null, 2)) },
      { separator: true },
      ...cloudItems(d),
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
  const remoteMenu = (row: CloudRow, x: number, y: number) => {
    if (!cloud) return;
    const items: MenuItem[] = [{ label: row.mine ? "Open" : "Open a copy", run: () => void openRow(cloud.request, row.id) }];
    if (row.mine) items.push({ label: row.shared ? "Make private" : "Share with team", run: () => void shareRow(cloud.request, row) });
    if (row.shared) items.push({ label: "Copy team link", run: () => void copyLink(cloud.site, row) });
    if (row.mine) items.push({ separator: true }, { label: "Delete from cloud", danger: true, run: () => void deleteRow(cloud.request, row) });
    openMenu(x, y, items);
  };
  const tab = (d: Dashboard, list: Dashboard[], i: number) => {
    const folderStart = d.folder && d.folder !== list[i - 1]?.folder;
    const row = synced(d) ? rows.find((r) => r.id === links[d.id].id) : undefined;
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
          e.stopPropagation();
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          const after = e.clientX > r.left + r.width / 2;
          if (drag.over !== d.id || drag.after !== after) setDrag({ ...drag, over: d.id, after });
          const want = synced(d) ? "cloud" : "local";
          if (overCloud !== want) setOverCloud(want);
        }}
        onDrop={(e) => {
          if (!drag) return;
          e.preventDefault();
          e.stopPropagation();
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          dropTab(d, e.clientX > r.left + r.width / 2);
        }}
        onDragEnd={() => {
          setDrag(null);
          setOverCloud(null);
        }}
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
            title={`${d.folder ? `${d.folder} / ${d.name}` : d.name}${row ? (row.shared ? " · synced, shared with team" : " · synced, private") : ""}`}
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
            {row?.shared && <Users size={11} aria-label="Shared with team" />}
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
  };
  const dirty = inCloud.some((d) => isDirty(d, links));
  const offline = !cloudError && !cloudBusy && cloudOffline;
  const CloudIcon = cloudError ? CloudAlert : offline ? CloudOff : cloudBusy || dirty ? CloudUpload : CloudCheck;
  const cloudStatus = cloudError || notice || (offline ? `Not connected to 3256 Tools: ${cloudOffline}` : cloudBusy || dirty ? "Syncing…" : inCloud.length ? "Synced with 3256 Tools" : "Drag a dashboard tab here to sync it with 3256 Tools");
  return (
    <div className="st-tabs">
      <div className={`st-tab-list ${overCloud === "local" && drag && links[drag.id] ? "is-drop-zone" : ""}`} role="tablist" aria-label="Dashboards" {...(cloud ? zone(false) : {})}>
        {local.map((d, i) => tab(d, local, i))}
      </div>
      {cloud && (
        <div className={`st-cloud-zone ${overCloud === "cloud" && drag && !links[drag.id] ? "is-drop-zone" : ""} ${cloudError ? "is-error" : ""}`} role="group" aria-label="Cloud" {...zone(true)}>
          <span className="st-cloud-label" role="status" aria-label={`Cloud: ${cloudStatus}`} title={cloudStatus}>
            <CloudIcon size={14} aria-hidden /> Cloud
          </span>
          <div className="st-tab-list" role="tablist" aria-label="Cloud dashboards">
            {inCloud.map((d, i) => tab(d, inCloud, i))}
            {remote.map((row) => (
              <button
                key={row.id}
                role="tab"
                aria-selected={false}
                className="st-tab is-remote"
                title={row.mine ? `${row.name} · in the cloud, not on this device. Click to open.` : `${row.name} · shared by your team. Click to open a copy.`}
                onClick={() => void openRow(cloud.request, row.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  remoteMenu(row, e.clientX, e.clientY);
                }}
              >
                {row.mine ? <CloudDownload size={12} aria-hidden /> : <Users size={12} aria-hidden />}
                <span>{row.name}</span>
              </button>
            ))}
            {!inCloud.length && !remote.length && <span className="st-cloud-empty">{offline ? "Sign in to sync" : "Drag a tab here to sync"}</span>}
          </div>
        </div>
      )}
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

/** The Live robot section's open/closed state, kept while it moves between panels. */
const useRobotUi = create<{ settingsOpen: boolean; userOpen: boolean | null }>(() => ({ settingsOpen: false, userOpen: null }));
/** The open log and the logs it can switch to: the app's library, plus whatever the host adds (team cloud). */
const ROBOT_KEY = "mayhem.studio.robot";
/** Live NetworkTables: where to connect, the connection's state, and saving what was recorded. */
function RobotSection({ defaultAddress, setRobot, simRunning }: { defaultAddress?: string; setRobot?: (address: string) => void; simRunning?: boolean }) {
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
  // Kept outside the section: it moves from the open-a-log panel to above the signals when data arrives.
  const settingsOpen = useRobotUi((u) => u.settingsOpen);
  const setSettingsOpen = (settingsOpen: boolean) => useRobotUi.setState({ settingsOpen });
  const changed = useLiveSettingsSummary();
  const insecure = typeof location !== "undefined" && location.protocol === "https:";
  const source = usePrefs((p) => p.liveSource);
  const connect = () => {
    if (source === "ds") return useStudio.getState().connectLive("localhost", { source });
    const a = address.trim() || defaultAddress || "sim";
    if (setRobot) setRobot(a);
    else
      try {
        localStorage.setItem(ROBOT_KEY, a);
      } catch {
        /* storage blocked */
      }
    useStudio.getState().connectLive(a, { source });
  };
  // The app's own simulation: connecting to it leaves the robot address (the real robot's) as it is.
  const connectSim = () => useStudio.getState().connectLive("sim", { source: "nt" });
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
  const userOpen = useRobotUi((u) => u.userOpen);
  const setUserOpen = (userOpen: boolean | null) => useRobotUi.setState({ userOpen });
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
      {!live && simRunning && !insecure && (
        <div className="st-lib-sim" role="group" aria-label="Mayhem's simulation">
          <p className="st-lib-note">Mayhem's simulation is running on this computer.</p>
          <button type="button" className="st-btn st-btn-sm st-btn-primary" onClick={connectSim} title="Stream the simulated robot's NetworkTables (127.0.0.1:5810)">
            <Radio size={13} /> Connect to the sim
          </button>
        </div>
      )}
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
          {source === "ds" ? (
            <p className="st-lib-note">The FIRST Driver Station on this computer</p>
          ) : (
            <label className="st-search st-lib-address">
              <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder={defaultAddress || "Team, address or sim"} aria-label="Robot address" title="Enter a team number, an address, or sim for a local simulator" spellCheck={false} />
            </label>
          )}
          <button type="submit" className={simRunning ? "st-btn st-btn-sm" : "st-btn st-btn-sm st-btn-primary"}>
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

/**
 * "Copy link": a team-site link that opens this log in this dashboard in Studio on the web. What the link needs first,
 * Studio asks before doing: uploading the log to the team, syncing and sharing the dashboard.
 */
async function copyViewLink(host: StudioHost) {
  const st = useStudio.getState();
  const team = host.teamLog?.();
  if (!team) return;
  if ("reason" in team) return st.notify(team.reason);
  const dash = activeDashboard(st.workspace);
  // Signed out of 3256 Tools (or offline), the link still opens the log, in the teammate's own dashboard.
  const cloud = host.dashboards && (await cloudReachable(host.dashboards.request)) ? host.dashboards : undefined;
  const share = cloud && dash ? dashboardShare(dash.id) : undefined;
  const steps = [
    ...("upload" in team ? [`upload ${team.name} to the team`] : []),
    ...(share?.state === "local" ? [`sync the dashboard “${dash!.name}” to the cloud and share it with the team`] : share?.state === "private" ? [`share the dashboard “${dash!.name}” with the team`] : []),
  ];
  if (steps.length && !window.confirm(`For teammates to see this log in this dashboard, Studio will:\n• ${steps.join("\n• ")}\n\nDo that and copy the link?`)) return;
  try {
    if ("upload" in team) st.notify(`Uploading ${team.name} to the team…`);
    const log = "upload" in team ? await team.upload() : team;
    const dashboard = !share ? undefined : share.state === "shared" ? share.row : await shareForLink(cloud!.request, dash!.id);
    const url = teamLink(log.site, { log: log.id, dashboard });
    const said = dashboard ? "It opens this log in this dashboard in Studio on the team site." : "It opens this log in Studio on the team site. Sign in to 3256 Tools to include this dashboard.";
    try {
      await navigator.clipboard.writeText(url);
      st.notify(`Link copied. ${said}`);
    } catch {
      st.notify(`Copy this link: ${url}`);
    }
  } catch (e) {
    st.notify(`Couldn't make the link: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** The open log first: its name, size, and the ways to open, add or export a log. Hidden while live. */
function CurrentLogSection({ host, openFilePicker }: { host: StudioHost; openFilePicker: () => void }) {
  const log = useStudio((s) => s.log);
  const status = useStudio((s) => s.status);
  const live = useStudio((s) => s.live);
  return (
    <section className="st-lib-section" aria-label="Current log" hidden={!!live}>
      <div className="st-lib-head">
        <h2>Current log</h2>
        {log && host.teamLog && (
          <button className="st-icon-btn" aria-label="Copy link to this view" title="Copy a link that opens this log in this dashboard for teammates (Studio on the team site)" onClick={() => void copyViewLink(host)}>
            <Link2 size={15} />
          </button>
        )}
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
                  ...(host.teamLog ? [{ label: "Copy link to this view", run: () => void copyViewLink(host) }] : []),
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

/** The right-hand panel before a log is open (DogLog's): where data comes from, a file or a robot. Once a log is
 * open the panel lists its signals. */
function SourcePanel({ host, openFilePicker }: { host: StudioHost; openFilePicker: () => void }) {
  const status = useStudio((s) => s.status);
  const live = useStudio((s) => s.live);
  return (
    <aside className="st-entries st-source" aria-label="Signals">
      <div className="st-entries-title">
        <h2>Signals</h2>
      </div>
      {!live && (
        <section className="st-lib-section" aria-label="Open a log">
          <p className="st-lib-note">{status === "loading" ? "Opening…" : "No log open. Open one, or connect to a robot."}</p>
          <button className="st-btn st-source-btn" onClick={openFilePicker} disabled={status === "loading"}>
            <FolderOpen size={14} aria-hidden /> Open log…
          </button>
        </section>
      )}
      <RobotSection defaultAddress={host.robot} setRobot={host.setRobot} simRunning={host.simRunning} />
      <LiveSessions />
    </aside>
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
      <CurrentLogSection host={host} openFilePicker={openFilePicker} />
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
              <FolderGroupedList
                items={shown!}
                filtering={!!filter.trim()}
                storageKey="mayhem.studio.library-folders.v1"
                otherLabel="Not in a team folder"
                item={(l) => (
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
                )}
              />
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
  // Start the log reader now, so the first log opened doesn't wait for its worker to load.
  useEffect(() => {
    warmLogReader();
  }, []);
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
  // Never chosen: open only when it holds logs. Opening a file, connecting to a robot and the live session's
  // status are in the right-hand panel.
  const libraryLogs = host.library?.()?.length ?? 0;
  // Open by default only when it has logs to pick from (the app's library, or the team site's).
  const library = libraryChoice ?? (!autoClosed && (libraryLogs > 0 || !!libraryExtra));
  // Opened on a laptop where it would squeeze the views, it lies over them and Escape or a click outside closes it.
  const overlay = libraryChoice === true && autoClosed;
  const setLibrary = (open: boolean) => (setLibraryChoice(open), remember(LIBRARY_KEY, open));
  const libraryNow = useRef(library);
  libraryNow.current = library;
  const [entries, setEntries] = useState(true);
  // Side panels slide away before they go (motion.css, .st-work[data-leaving]).
  const libraryPanel = usePresence(library, MOTION.slow);
  const entriesPanel = usePresence(entries, MOTION.slow);
  const reveal = useSignalTree((t) => t.reveal);
  useEffect(() => {
    if (reveal) setEntries(true);
  }, [reveal]);
  const [maximized, setMaximizedState] = useState<string | null>(null);
  const maximizedNow = useRef(maximized);
  maximizedNow.current = maximized;
  // Panes note where they are first, so the one maximized or restored grows or shrinks from there.
  const setMaximized = useCallback((next: SetStateAction<string | null>) => {
    const value = typeof next === "function" ? next(maximizedNow.current) : next;
    if (value === maximizedNow.current) return;
    notePanePositions();
    setMaximizedState(value);
  }, []);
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
        {host.dashboards && <CloudSync request={host.dashboards.request} />}
        <DashboardTabs editing={editing} setEditing={setEditing} importDashboards={() => importInput.current?.click()} cloud={host.dashboards} />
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
      <div className="st-work" data-leaving={[libraryPanel.leaving && "library", entriesPanel.leaving && "entries"].filter(Boolean).join(" ") || undefined}>
        {libraryPanel.shown && <LibraryPanel host={host} extra={libraryExtra} openFilePicker={() => fileInput.current?.click()} overlay={overlay} close={() => setLibrary(false)} />}
        {libraryPanel.shown && overlay && <div className="st-library-scrim" aria-hidden onPointerDown={() => setLibrary(false)} />}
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
          {/* A dashboard with views shows them before a log is open too, so a layout can be seen (and changed). */}
          {log || status === "loading" || d.root ? (
            <DashboardView key={d.id} d={d} maximized={maximized} setMaximized={setMaximized} />
          ) : (
            <div className="st-welcome">
              <div className="st-welcome-card">
                <span className="st-welcome-icon">
                  <FilePlus2 size={22} />
                </span>
                <h1>Open a robot log</h1>
                <p>Drop a log here, open one, or connect to a robot to watch it live.</p>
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
        {entriesPanel.shown && (log ? <EntryBrowser top={<RobotSection defaultAddress={host.robot} setRobot={host.setRobot} simRunning={host.simRunning} />} /> : <SourcePanel host={host} openFilePicker={() => fileInput.current?.click()} />)}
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
