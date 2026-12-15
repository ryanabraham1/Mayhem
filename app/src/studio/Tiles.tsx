import { lazy, Suspense, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CAMERAS, cameraOf } from "./views/cameraModes.ts";
import { Activity, Box, Camera, Columns2, Gamepad2, Info, ListChecks, Map as MapIcon, Maximize2, Minimize2, Rows2, ScatterChart, Settings, Sigma, Table2, Terminal, Video, Wrench, X, Move3d, Navigation2 } from "lucide-react";
import { activeDashboard, autoDashboard, isFieldKind, MENU_KINDS, PANE_LABEL, viewLabel, type Dashboard, type Pane, type PaneKind, type Side, type Tile } from "./core/layout.ts";
import { useStudio } from "./store";
import { SIGNAL_MIME } from "./EntryBrowser";
import { droppedSignals } from "./EntryExtras";
import { addSignalSmart, addToPane } from "./actions";
import { openMenu, openMenuAt, type MenuItem } from "./Menu";
import { popOut } from "./popout";
import { PaneErrorBoundary } from "./PaneErrorBoundary";
import { animateIn, flip } from "../motion";
import { MOD } from "./shortcuts";
import { LineGraph } from "./views/LineGraph";
import { Field2D, field2dMenu } from "./views/Field2D";
import { coordinateMenuItem, renderMenuItems } from "./views/fieldMenus.ts";
import { TableView } from "./views/TableView";
import { ConsoleView } from "./views/ConsoleView";
import { StatsView } from "./views/StatsView";
import { SwerveView } from "./views/SwerveView";
import { MechanismView } from "./views/MechanismView";
import { JoystickView } from "./views/JoystickView";
import { MetadataView } from "./views/MetadataView";
import { PointsView } from "./views/PointsView";
import { SEASONS } from "../suite/core/seasons.ts";

// The 3D field and video load only when a dashboard shows them, so the first paint (and the web build) stays small.
const Field3D = lazy(() => import("./views/Field3D"));
const VideoView = lazy(() => import("./views/VideoView").then((m) => ({ default: m.VideoView })));
const CamerasView = lazy(() => import("./views/CamerasView").then((m) => ({ default: m.CamerasView })));

export const PANE_ICON: Record<PaneKind, typeof Activity> = {
  graph: Activity,
  field2d: MapIcon,
  field3d: Move3d,
  table: Table2,
  console: Terminal,
  stats: Sigma,
  swerve: Navigation2,
  mechanism: Wrench,
  joysticks: Gamepad2,
  metadata: Info,
  video: Video,
  cameras: Camera,
  points: ScatterChart,
};

function PaneBody({ pane }: { pane: Pane }) {
  switch (pane.kind) {
    case "graph":
      return <LineGraph pane={pane} />;
    case "field2d":
      return <Field2D pane={pane} />;
    case "field3d":
      return (
        <Suspense fallback={<div className="st-empty-hint">Loading 3D…</div>}>
          <Field3D pane={pane} />
        </Suspense>
      );
    case "table":
      return <TableView pane={pane} />;
    case "console":
      return <ConsoleView pane={pane} />;
    case "stats":
      return <StatsView pane={pane} />;
    case "swerve":
      return <SwerveView pane={pane} />;
    case "mechanism":
      return <MechanismView pane={pane} />;
    case "joysticks":
      return <JoystickView pane={pane} />;
    case "metadata":
      return <MetadataView />;
    case "video":
      return (
        <Suspense fallback={<div className="st-empty-hint">Loading video…</div>}>
          <VideoView pane={pane} />
        </Suspense>
      );
    case "cameras":
      return (
        <Suspense fallback={<div className="st-empty-hint">Loading cameras…</div>}>
          <CamerasView pane={pane} />
        </Suspense>
      );
    case "points":
      return <PointsView pane={pane} />;
  }
}

const PANE_MIME = "application/x-mayhem-pane";

function sideOf(e: React.DragEvent, el: HTMLElement): Side | "center" {
  const r = el.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width,
    y = (e.clientY - r.top) / r.height;
  const edges: [Side, number][] = [
    ["left", x],
    ["right", 1 - x],
    ["top", y],
    ["bottom", 1 - y],
  ];
  const [side, d] = edges.sort((a, b) => a[1] - b[1])[0];
  return d < 0.22 ? side : "center";
}

function paneMenu(pane: Pane, maximize: () => void, maximized: boolean, rename: () => void, at: [number, number]): MenuItem[] {
  const s = useStudio.getState();
  const items: MenuItem[] = [
    { label: maximized ? "Restore" : "Maximize", run: maximize, hint: "F" },
    { label: "Rename", run: rename },
    {
      label: "Pop out into a window",
      hint: `${MOD}+Shift+T`,
      run: () => {
        // The dashboard on screen first: an older copy of a dashboard may share its pane ids.
        const shown = activeDashboard(s.workspace);
        const dash = shown.panes[pane.id] === pane ? shown : (s.workspace.dashboards.find((d) => d.panes[pane.id] === pane) ?? s.workspace.dashboards.find((d) => d.panes[pane.id]));
        if (dash) popOut(dash.id, pane.id, pane.title ?? PANE_LABEL[pane.kind]).catch((e) => useStudio.setState({ error: e instanceof Error ? e.message : String(e) }));
      },
    },
  ];
  if (pane.kind === "swerve") {
    // The tools row's rotate buttons, for panes too narrow to show them.
    const orientation = Number(pane.options?.orientation ?? 90);
    const rotate = (o: number) => s.updatePane(pane.id, (p) => ({ ...p, options: { ...p.options, orientation: o } }));
    items.push({ separator: true }, { label: "Rotate view counterclockwise", run: () => rotate((orientation + 90) % 360) }, { label: "Rotate view clockwise", run: () => rotate((orientation + 270) % 360) });
  }
  if (pane.kind === "field2d" || pane.kind === "field3d") {
    items.push({ separator: true });
    if (pane.kind === "field2d") items.push(...field2dMenu(pane, at));
    else for (const season of SEASONS) items.push({ label: `${season.year} field`, checked: String(pane.options?.season ?? SEASONS[0].year) === String(season.year), run: () => s.updatePane(pane.id, (p) => ({ ...p, options: { ...p.options, season: season.year } })) });
    if (pane.kind === "field3d") {
      items.push({ separator: true });
      for (const c of CAMERAS) items.push({ label: `Camera: ${c.label.toLowerCase()}`, checked: cameraOf(pane) === c.id, run: () => s.updatePane(pane.id, (p) => ({ ...p, options: { ...p.options, camera: c.id } })) });
      const sub = (list: MenuItem[]) => () => openMenu(at[0], at[1], list);
      items.push({ separator: true }, coordinateMenuItem(pane, sub), ...renderMenuItems(sub));
    }
  }
  items.push({ separator: true });
  items.push(
    ...MENU_KINDS.filter((k) => k !== "metadata" && k !== "cameras" && (isFieldKind(pane.kind) ? !isFieldKind(k) : k !== pane.kind)).map((k) => ({
      label: `Show as ${viewLabel(k).toLowerCase()}`,
      run: () => s.updatePane(pane.id, (p) => ({ ...p, kind: k })),
    })),
  );
  items.push({ separator: true }, { label: "Close pane", danger: true, run: () => s.removePane(pane.id) });
  return items;
}

/** Views with a sources and settings row above their drawing, which the header's sources button hides. */
const HAS_CONTROLS: ReadonlySet<PaneKind> = new Set(["graph", "field2d", "field3d", "table", "console", "stats", "swerve", "mechanism", "joysticks", "points"]);

/** The views a split adds beside a pane (DogLog's split buttons). */
function splitItems(target: string, side: Side): MenuItem[] {
  return MENU_KINDS.map((k) => {
    const Icon = PANE_ICON[k];
    return { label: viewLabel(k), icon: <Icon size={15} />, run: () => useStudio.getState().addPane(k, { target, side }) };
  });
}

/** Where each pane was just before a maximize or restore, so the pane that moved grows or shrinks from there. */
const notedPositions = new Map<string, DOMRect>();
let notedAt = -Infinity;
/** The panes each dashboard had when last drawn: a pane not among them was just added (split, Add view). */
const knownPanes = new Map<string, Set<string>>();

/** Call before maximizing or restoring a pane: notes where the panes are now. */
export function notePanePositions() {
  notedPositions.clear();
  notedAt = performance.now();
  for (const el of document.querySelectorAll<HTMLElement>(".st-pane[data-pane]")) notedPositions.set(el.dataset.pane!, el.getBoundingClientRect());
}
/** Positions noted for the change being drawn now (not one that never redrew the panes). */
const fresh = () => performance.now() - notedAt < 500;

function PaneFrame({ pane, maximized, setMaximized, locked, appear }: { pane: Pane; maximized: boolean; setMaximized: (id: string | null) => void; locked: boolean; appear: boolean }) {
  const focused = useStudio((s) => s.focused === pane.id);
  const [drop, setDrop] = useState<Side | "center" | null>(null);
  const [renaming, setRenaming] = useState(false);
  const frame = useRef<HTMLElement>(null);
  // A new pane settles in; after a maximize or restore the moved pane grows or shrinks from where it was and the
  // panes coming back fade in. Mount only: these never run while a pane draws.
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    const from = fresh() ? notedPositions.get(pane.id) : undefined;
    if (from) flip(el, from);
    else if (appear) animateIn(el, [{ opacity: 0, transform: "scale(0.98)" }, { opacity: 1, transform: "none" }]);
    else if (fresh() && notedPositions.size) animateIn(el, [{ opacity: 0 }, { opacity: 1 }]);
  }, []);
  const Icon = PANE_ICON[pane.kind];
  const toggleMax = () => setMaximized(maximized ? null : pane.id);
  // The accessible name keeps the kind ("2D field"); the header shows what the pane is ("Field", with 2D/3D beside it).
  const name = pane.title ?? PANE_LABEL[pane.kind];
  const shown = pane.title ?? viewLabel(pane.kind);
  const bare = !!pane.options?.bare && HAS_CONTROLS.has(pane.kind);
  return (
    <section
      ref={frame}
      className={`st-pane ${focused ? "is-focused" : ""} ${bare ? "is-bare" : ""}`}
      aria-label={pane.title ?? PANE_LABEL[pane.kind]}
      data-pane={pane.id}
      onPointerDownCapture={() => useStudio.getState().focus(pane.id)}
      onDragOver={(e) => {
        const types = e.dataTransfer.types;
        if (locked || (!types.includes(SIGNAL_MIME) && !types.includes(PANE_MIME))) return;
        e.preventDefault();
        setDrop(types.includes(PANE_MIME) ? sideOf(e, frame.current!) : "center");
      }}
      onDragLeave={(e) => {
        if (!frame.current?.contains(e.relatedTarget as Node)) setDrop(null);
      }}
      onDrop={(e) => {
        e.preventDefault();
        const side = drop;
        setDrop(null);
        // One signal, or several picked together in the sidebar.
        const signals = droppedSignals(e.dataTransfer, SIGNAL_MIME);
        const moving = e.dataTransfer.getData(PANE_MIME);
        const s = useStudio.getState();
        if (signals.length && s.log) {
          for (const signal of signals) addToPane(pane.id, signal);
        } else if (moving && side && side !== "center") s.movePane(moving, pane.id, side);
      }}
    >
      <header
        className="st-pane-head"
        draggable={!locked}
        onDragStart={(e) => {
          e.dataTransfer.setData(PANE_MIME, pane.id);
          e.dataTransfer.effectAllowed = "move";
        }}
        onDoubleClick={toggleMax}
        onContextMenu={(e) => {
          if ((e.target as HTMLElement).closest("input")) return;
          e.preventDefault();
          openMenu(e.clientX, e.clientY, paneMenu(pane, toggleMax, maximized, () => setRenaming(true), [e.clientX, e.clientY]));
        }}
      >
        <Icon size={14} aria-hidden />
        {renaming ? (
          <input
            className="st-pane-rename"
            autoFocus
            defaultValue={shown}
            aria-label="Pane name"
            onFocus={(e) => e.target.select()}
            onBlur={(e) => {
              const title = e.target.value.trim();
              useStudio.getState().updatePane(pane.id, (p) => ({ ...p, title: title && title !== PANE_LABEL[p.kind] && title !== viewLabel(p.kind) ? title : undefined }));
              setRenaming(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") setRenaming(false);
            }}
          />
        ) : (
          <h3>{shown}</h3>
        )}
        {isFieldKind(pane.kind) && (
          <span className="st-pane-seg" role="group" aria-label="Field view" onDoubleClick={(e) => e.stopPropagation()}>
            {(["field2d", "field3d"] as const).map((k) => (
              <button key={k} type="button" aria-pressed={pane.kind === k} title={k === "field2d" ? "Top-down 2D field" : "3D field"} onClick={() => pane.kind !== k && useStudio.getState().updatePane(pane.id, (p) => ({ ...p, kind: k }))}>
                {k === "field2d" ? "2D" : "3D"}
              </button>
            ))}
          </span>
        )}
        <span className="st-pane-actions" onDoubleClick={(e) => e.stopPropagation()}>
          {HAS_CONTROLS.has(pane.kind) && (
            <button
              className="st-icon-btn"
              aria-label={bare ? `Show ${name} sources` : `Hide ${name} sources`}
              aria-pressed={!bare}
              title={bare ? "Show sources and settings" : "Hide sources and settings, for more room"}
              onClick={() =>
                useStudio.getState().updatePane(pane.id, (p) => {
                  const { bare: _was, ...options } = p.options ?? {};
                  return { ...p, options: bare ? options : { ...options, bare: true } };
                })
              }
            >
              <ListChecks size={15} />
            </button>
          )}
          <button className="st-icon-btn" aria-label={`${name} options`} title="Settings" aria-haspopup="menu" onClick={(e) => openMenuAt(e.currentTarget, paneMenu(pane, toggleMax, maximized, () => setRenaming(true), [e.clientX, e.clientY]), "right")}>
            <Settings size={15} />
          </button>
          {!locked && !maximized && (
            <>
              <button className="st-icon-btn st-pane-split" aria-label={`Split ${name} left and right`} title="Split: add a view to the right" aria-haspopup="menu" onClick={(e) => openMenuAt(e.currentTarget, splitItems(pane.id, "right"), "right")}>
                <Columns2 size={15} />
              </button>
              <button className="st-icon-btn st-pane-split" aria-label={`Split ${name} top and bottom`} title="Split: add a view below" aria-haspopup="menu" onClick={(e) => openMenuAt(e.currentTarget, splitItems(pane.id, "bottom"), "right")}>
                <Rows2 size={15} />
              </button>
            </>
          )}
          <button className="st-icon-btn" aria-label={maximized ? "Restore pane" : "Maximize pane"} title={maximized ? "Restore (F)" : "Maximize (F)"} onClick={toggleMax}>
            {maximized ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
          {!locked && (
            <button className="st-icon-btn" aria-label={`Close ${name}`} title="Close" onClick={() => useStudio.getState().removePane(pane.id)}>
              <X size={15} />
            </button>
          )}
        </span>
      </header>
      <div className="st-pane-body">
        <PaneErrorBoundary resetKey={pane.kind}>
          <PaneBody pane={pane} />
        </PaneErrorBoundary>
      </div>
      {drop && <div className={`st-drop is-${drop}`} />}
    </section>
  );
}

function Split({ tile, path, d, render }: { tile: Tile; path: number[]; d: Dashboard; render: (pane: Pane) => ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  if (tile.type === "pane") {
    const pane = d.panes[tile.pane];
    return pane ? <>{render(pane)}</> : null;
  }
  const startResize = (i: number, e: React.PointerEvent) => {
    e.preventDefault();
    const el = ref.current!;
    const rect = el.getBoundingClientRect();
    const total = tile.dir === "row" ? rect.width : rect.height;
    const start = tile.dir === "row" ? e.clientX : e.clientY;
    const sizes = [...tile.sizes];
    const move = (ev: PointerEvent) => {
      const delta = ((tile.dir === "row" ? ev.clientX : ev.clientY) - start) / total;
      const a = Math.max(0.06, Math.min(sizes[i] + sizes[i + 1] - 0.06, sizes[i] + delta));
      const next = [...sizes];
      next[i + 1] = sizes[i] + sizes[i + 1] - a;
      next[i] = a;
      useStudio.getState().resize(path, next);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <div ref={ref} className={`st-split is-${tile.dir}`}>
      {tile.children.map((child, i) => (
        <div key={child.type === "pane" ? child.pane : `split-${i}`} className="st-split-cell" style={{ flexGrow: tile.sizes[i], flexBasis: 0 }}>
          <Split tile={child} path={[...path, i]} d={d} render={render} />
          {i < tile.children.length - 1 && (
            <div
              className="st-resizer"
              role="separator"
              aria-orientation={tile.dir === "row" ? "vertical" : "horizontal"}
              aria-label="Resize panes"
              onPointerDown={(e) => startResize(i, e)}
              onDoubleClick={() => useStudio.getState().resize(path, tile.sizes.map(() => 1 / tile.sizes.length))}
            />
          )}
        </div>
      ))}
    </div>
  );
}

export function DashboardView({ d, maximized, setMaximized }: { d: Dashboard; maximized: string | null; setMaximized: (id: string | null) => void }) {
  const log = useStudio((s) => s.log);
  const seen = knownPanes.get(d.id);
  // After the panes' own layout effects: they have read the noted positions and whether they are new.
  useLayoutEffect(() => {
    knownPanes.set(d.id, new Set(Object.keys(d.panes)));
    notedPositions.clear();
  });
  const render = (pane: Pane) => <PaneFrame key={pane.id} pane={pane} maximized={maximized === pane.id} setMaximized={setMaximized} locked={!!d.locked} appear={!!seen && !seen.has(pane.id)} />;
  if (maximized && d.panes[maximized]) return <div className="st-tiles">{render(d.panes[maximized])}</div>;
  if (!d.root)
    return (
      <div
        className="st-tiles is-empty"
        onDragOver={(e) => e.dataTransfer.types.includes(SIGNAL_MIME) && e.preventDefault()}
        onDrop={(e) => {
          if (log) for (const id of droppedSignals(e.dataTransfer, SIGNAL_MIME)) addSignalSmart(id);
        }}
      >
        <div className="st-empty">
          <Box size={22} />
          <strong>This dashboard is empty</strong>
          <span>Add a view, or drag a signal here.</span>
          <div className="st-empty-actions">
            {(["graph", "field2d", "table", "swerve", "console"] as PaneKind[]).map((k) => {
              const Icon = PANE_ICON[k];
              return (
                <button key={k} className="st-btn" onClick={() => useStudio.getState().addPane(k)}>
                  <Icon size={14} /> {viewLabel(k)}
                </button>
              );
            })}
            {log && !d.locked && (
              <button
                className="st-btn"
                onClick={() => {
                  const entries = log.entries.map((e) => ({ id: e.key, name: e.name, type: e.type }));
                  const { root, panes } = autoDashboard(entries);
                  useStudio.getState().changeDashboard((current) => ({ ...current, root, panes }), d.id);
                }}
              >
                Build from this log
              </button>
            )}
          </div>
        </div>
      </div>
    );
  return (
    <div className="st-tiles">
      <Split tile={d.root} path={[]} d={d} render={render} />
    </div>
  );
}
