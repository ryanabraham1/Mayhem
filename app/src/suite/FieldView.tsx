import { memo, useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { createStore, useStore, type StoreApi } from "zustand";
import {
  AlertTriangle,
  CircleDot,
  ClipboardCopy,
  Copy,
  Maximize2,
  Minus,
  Navigation,
  Pencil,
  Plus,
  RotateCcw,
  RotateCw,
  Route,
  Trash2,
  ZoomIn,
} from "lucide-react";
import { copyText, openContextMenu, type MenuItem } from "./ContextMenu";
import { useTrackpadZoom } from "./trackpad";
import { routeSegments, routeWarnings } from "./core/routes.ts";
import { FieldArt } from "./FieldArt";
import { seasonOf, type Season } from "./core/seasons.ts";
import { PATH_DEFAULTS, type AutoRoutine, type SuiteProject, type Pose } from "./core/model.ts";
import { isIntermediate } from "./core/runtime.ts";
import { SKETCH_DEFAULTS, simplifyStroke, type Point } from "./core/sketch.ts";
export type FieldTool = "select" | "pose" | "translation" | "handoff" | "draw";
interface View {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Drag {
  kind: "position" | "heading";
  id: string;
  x: number;
  y: number;
  heading: number;
}
/** Legacy planner / Choreo convention: red (slow) through yellow to green (fast). */
export const speedColor = (fraction: number) =>
  `hsl(${Math.round(Math.max(0, Math.min(1, fraction)) * 120)}, 85%, 45%)`;
const SPEED_BUCKETS = 24;
type SpeedPoint = { x: number; y: number; speed: number; node?: string };
/**
 * Split a route into polylines of one speed color each (few SVG nodes, smooth
 * joins). Points driven toward a step outside `live` become ghost runs.
 */
export function speedRunsFor(path: SpeedPoint[], maxSpeed: number, live?: Set<string>) {
  const runs: { color: string; ghost: boolean; points: [number, number][] }[] = [];
  let bucket = -1,
    ghost = false;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1],
      b = path[i];
    if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-6 && runs.length) continue;
    const next = Math.round(
      (Math.max(0, Math.min(1, (a.speed + b.speed) / 2 / Math.max(1e-6, maxSpeed)))) * SPEED_BUCKETS,
    );
    const nextGhost = !!live && !!b.node && !live.has(b.node);
    if (next !== bucket || nextGhost !== ghost || !runs.length) {
      bucket = next;
      ghost = nextGhost;
      runs.push({ color: speedColor(next / SPEED_BUCKETS), ghost, points: [[a.x, a.y]] });
    }
    runs[runs.length - 1].points.push([b.x, b.y]);
  }
  return runs;
}

/** The field itself, behind everything that moves: on its own layer, so moving those doesn't repaint it. */
const FieldBackdrop = memo(function FieldBackdrop({
  viewBox,
  season,
  width,
  height,
  wash,
}: {
  viewBox: string;
  season: Season;
  width: number;
  height: number;
  /** Fade the field art, so the focused leg is the only thing that pops. */
  wash: boolean;
}) {
  return (
    <svg className="mx-field-backdrop" viewBox={viewBox} aria-hidden="true">
      <g
        transform={`translate(0 ${height}) scale(${width / season.field.length} ${-height / season.field.width})`}
        aria-label={`${season.name} vector field`}
      >
        <FieldArt field={season.field} />
      </g>
      {wash && <rect x={-1} y={-1} width={width + 2} height={height + 2} fill="var(--mx-stage)" opacity=".6" />}
      {Array.from({ length: Math.floor(width) + 1 }, (_, i) => (
        <text key={i} x={i} y={height + 0.32} textAnchor="middle" className="mx-field-tick">
          {i}
        </text>
      ))}
    </svg>
  );
});

/** The route colored by speed. */
const SpeedRoute = memo(function SpeedRoute({ runs, height }: { runs: ReturnType<typeof speedRunsFor>; height: number }) {
  return runs.map((run, i) => (
    <polyline
      key={i}
      className="mx-speed-path"
      points={run.points.map(([x, y]) => `${x},${height - y}`).join(" ")}
      fill="none"
      stroke={run.ghost ? "var(--mx-muted)" : run.color}
      strokeWidth={run.ghost ? ".035" : ".09"}
      opacity={run.ghost ? 0.4 : undefined}
      strokeLinecap="round"
      strokeLinejoin="round"
      pointerEvents="none"
    />
  ));
});

/** Where the pointer is on the field: outside React state, so moving it redraws only what shows it. */
type Hover = StoreApi<{ at: Point | null }>;

function HoverReadout({ hover }: { hover: Hover }) {
  const at = useStore(hover, (h) => h.at);
  return at && (
    <div className="mx-field-readout" aria-hidden="true">
      {`${at.x.toFixed(2)}, ${at.y.toFixed(2)} m`}
    </div>
  );
}

/** A faint goal under the pointer while a placement tool is on. */
function PlacementGhost({ hover, height }: { hover: Hover; height: number }) {
  const at = useStore(hover, (h) => h.at);
  return at && (
    <g transform={`translate(${at.x},${height - at.y})`} pointerEvents="none" opacity=".4">
      <circle r=".16" fill="var(--mx-path)" />
      <rect x="-.42" y="-.42" width=".84" height=".84" fill="none" stroke="var(--mx-path)" strokeWidth=".025" />
    </g>
  );
}

export function FieldView({
  project,
  routine,
  pose,
  selected,
  tool,
  select,
  inspect,
  move,
  moveStart,
  rotate,
  place,
  sketch,
  remove,
  duplicate,
  resetStart,
  trail = [],
  speedPath,
  maxSpeed = 1,
  focus,
  overlay,
}: {
  project: SuiteProject;
  routine: AutoRoutine;
  pose: Pose;
  selected: string;
  tool: FieldTool;
  select: (id: string) => void;
  inspect: (id: string) => void;
  move: (id: string, x: number, y: number) => void;
  moveStart: (pose: Pose) => void;
  rotate: (id: string, heading: number) => void;
  /** Add a goal at a field point; `kind` overrides the active tool (used by the context menu). */
  place: (x: number, y: number, kind?: Exclude<FieldTool, "select" | "draw">) => void;
  /** Add goals along a stroke drawn with the draw tool; Shift on release keeps the heading. */
  sketch?: (stroke: Point[], keepHeading: boolean) => void;
  remove: (id: string) => void;
  duplicate: (id: string) => void;
  /** Clear the routine's own start so it follows the robot default. Omit when there is none. */
  resetStart?: () => void;
  /** Poses already driven in the preview, drawn behind the robot. */
  trail?: Pose[];
  /** The whole previewed route with speed (m/s); drawn colored by speed instead of the trail. */
  speedPath?: SpeedPoint[];
  /** Speed drawn fully green. */
  maxSpeed?: number;
  /** Pose steps of the leg being edited; everything else is drawn as an unclickable ghost. */
  focus?: string[];
  /** Extra field-coordinate SVG drawn above the route and below the robot (y is flipped). */
  overlay?: ReactNode;
}) {
  const focusKey = focus?.join(",");
  const live = useMemo(() => (focus ? new Set(focus) : undefined), [focusKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const isGhost = (id: string) => !!live && !live.has(id);
  const speedRuns = useMemo(
    () => speedRunsFor(speedPath ?? [], maxSpeed, live),
    [speedPath, maxSpeed, live],
  );
  const svg = useRef<SVGSVGElement>(null);
  const { width, height } = project.field;
  const season = seasonOf(project.field);
  const fit = (): View => ({
    x: -0.7,
    y: -0.7,
    w: width + 1.4,
    h: height + 1.4,
  });
  const [view, setView] = useState(fit),
    [drag, setDrag] = useState<Drag | null>(null);
  const viewBox = `${view.x} ${view.y} ${view.w} ${view.h}`;
  const dragStart = useRef({ x: 0, y: 0 });
  const pan = useRef<{ sx: number; sy: number; view: View } | null>(null);
  const [hover] = useState<Hover>(() => createStore(() => ({ at: null })));
  const [stroke, setStroke] = useState<Point[] | null>(null);
  const strokeDots = useMemo(() => (stroke ? simplifyStroke(stroke) : []), [stroke]);
  // Goals stacked under one click, spread out on a ring so each can be picked.
  const [fan, setFan] = useState<{ x: number; y: number; ids: string[] } | null>(null);
  const fromFan = useRef(false);
  const cycle = useRef({ key: "", i: 0 });
  const segments = useMemo(
    () => routeSegments(project, routine),
    [project, routine],
  );
  const warnings = useMemo(
    () => routeWarnings(project, routine),
    [project, routine],
  );
  const start =
    drag?.id === "@start" ? drag : (routine.start ?? project.robot.start);
  const goals = routine.nodes.filter((n) => n.kind === "pose" && n.goal);
  const positions = goals.map((n) =>
    drag?.id === n.id ? { ...n.goal!, ...drag } : n.goal!,
  );
  const poseOf = (id: string): Pose =>
    id === "@start" ? start : positions[goals.findIndex((n) => n.id === id)];
  const nameOf = (id: string) =>
    id === "@start" ? "Start" : (goals.find((n) => n.id === id)?.name ?? id);
  const numberOf = (id: string) =>
    id === "@start" ? "S" : String(routine.nodes.findIndex((n) => n.id === id) + 1);
  /** Live goals (and the start) close enough to `id` that they hide each other. */
  const stackAt = (id: string) => {
    const p = poseOf(id),
      reach = Math.max(0.55, view.w / 32);
    return ["@start", ...goals.filter((n) => !isGhost(n.id)).map((n) => n.id)].filter((other) => {
      const q = poseOf(other);
      return Math.hypot(q.x - p.x, q.y - p.y) < reach;
    });
  };
  useEffect(() => setFan(null), [routine.id, focusKey]);
  useEffect(() => {
    if (!fan) return;
    const close = (e: KeyboardEvent) => e.key === "Escape" && setFan(null);
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [fan]);
  // Frame the focused leg, including the segment that leads into it.
  useEffect(() => {
    if (!live) {
      setView(fit());
      return;
    }
    const pts = segments.filter((s) => live.has(s.toId)).flatMap((s) => [s.from, s.to]);
    if (!pts.length) return;
    const xs = pts.map((p) => p.x),
      ys = pts.map((p) => p.y),
      pad = 1.1,
      ratio = (width + 1.4) / (height + 1.4);
    let w = Math.max(4, Math.max(...xs) - Math.min(...xs) + 2 * pad),
      h = Math.max(...ys) - Math.min(...ys) + 2 * pad;
    if (w / h < ratio) w = h * ratio;
    else h = w / ratio;
    const cx = (Math.max(...xs) + Math.min(...xs)) / 2,
      cy = height - (Math.max(...ys) + Math.min(...ys)) / 2;
    setView({ x: cx - w / 2, y: cy - h / 2, w, h });
  }, [focusKey, routine.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const svgPoint = (e: { clientX: number; clientY: number }) => {
    const matrix = svg.current?.getScreenCTM();
    if (!matrix) return null;
    return new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
  };
  const fieldPoint = (e: { clientX: number; clientY: number }) => {
    const p = svgPoint(e);
    return (
      p && {
        x: Math.max(0, Math.min(width, p.x)),
        y: Math.max(0, Math.min(height, height - p.y)),
      }
    );
  };
  const startGoalDrag = (
    event: PointerEvent<SVGGElement>,
    id: string,
    kind: Drag["kind"],
    goal: Pose,
  ) => {
    // The draw tool strokes over goals; the field handles it.
    if (event.button !== 0 || tool === "draw") return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStart.current = { x: event.clientX, y: event.clientY };
    select(id);
    setDrag({ kind, id, ...goal });
  };
  // Pinch or Cmd/Ctrl + wheel zooms around the cursor; a two-finger scroll pans the field.
  useTrackpadZoom(svg, {
    zoomAt: (factor, clientX, clientY) => {
      const p = svgPoint({ clientX, clientY });
      if (!p) return;
      setView((v) => {
        const w = Math.max(2, Math.min(width * 3, v.w / factor));
        const ratio = w / v.w;
        return { x: p.x - (p.x - v.x) * ratio, y: p.y - (p.y - v.y) * ratio, w, h: v.h * ratio };
      });
    },
    pan: (dx, dy) => {
      const k = view.w / (svg.current?.clientWidth || 1);
      setView((v) => ({ ...v, x: v.x + dx * k, y: v.y + dy * k }));
    },
  });
  const zoom = (factor: number) =>
    setView((v) => ({
      x: v.x + (v.w * (1 - factor)) / 2,
      y: v.y + (v.h * (1 - factor)) / 2,
      w: v.w * factor,
      h: v.h * factor,
    }));
  return (
    <div className="mx-field-wrap">
      {warnings.length > 0 && (
        <details className="mx-field-warnings">
          <summary>
            <AlertTriangle size={14} />
            {warnings.length} clearance {warnings.length === 1 ? "warning" : "warnings"}
          </summary>
          <div>
            {warnings.map((w, i) => (
              <button key={i} onClick={() => inspect(w.nodeId)}>
                {w.message}
              </button>
            ))}
            <p>
              Straight-segment checks against field structures. The preview
              does not simulate contact.
            </p>
          </div>
        </details>
      )}
      <FieldBackdrop viewBox={viewBox} season={season} width={width} height={height} wash={!!live} />
      <svg
        ref={svg}
        className="mx-field"
        viewBox={viewBox}
        aria-label="Autonomous field editor"
        style={{
          cursor:
            tool === "select"
              ? pan.current
                ? "grabbing"
                : "grab"
              : "crosshair",
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          setFan(null);
          if (tool === "draw") {
            const p = fieldPoint(e);
            if (!p) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            setStroke([p]);
            return;
          }
          if (tool !== "select") {
            const p = fieldPoint(e);
            if (p) place(p.x, p.y);
            return;
          }
          e.currentTarget.setPointerCapture(e.pointerId);
          pan.current = { sx: e.clientX, sy: e.clientY, view: { ...view } };
        }}
        onPointerMove={(e) => {
          const p = fieldPoint(e);
          if (p) hover.setState({ at: p });
          if (stroke && p) {
            const last = stroke[stroke.length - 1];
            if (Math.hypot(p.x - last.x, p.y - last.y) >= SKETCH_DEFAULTS.sampleMeters)
              setStroke([...stroke, p]);
          } else if (drag && p) {
            if (drag.kind === "position") setDrag({ ...drag, ...p });
            else {
              let heading = Math.atan2(p.y - drag.y, p.x - drag.x);
              if (e.shiftKey)
                heading = (Math.round(heading / (Math.PI / 12)) * Math.PI) / 12;
              setDrag({ ...drag, heading });
            }
          } else if (pan.current) {
            const matrix = svg.current?.getScreenCTM();
            if (!matrix) return;
            setView({
              ...pan.current.view,
              x: pan.current.view.x - (e.clientX - pan.current.sx) / matrix.a,
              y: pan.current.view.y - (e.clientY - pan.current.sy) / matrix.d,
            });
          }
        }}
        onPointerUp={(e) => {
          if (stroke) {
            const p = fieldPoint(e);
            sketch?.(p ? [...stroke, p] : stroke, e.shiftKey);
            setStroke(null);
          }
          if (drag) {
            let nextFan: typeof fan = null;
            if (
              Math.hypot(
                e.clientX - dragStart.current.x,
                e.clientY - dragStart.current.y,
              ) < 3
            ) {
              const stack =
                drag.kind === "position" && !fromFan.current ? stackAt(drag.id) : [];
              if (stack.length < 2) inspect(drag.id);
              else if (e.altKey) {
                // Alt-click steps down through the stack without opening the ring.
                const key = stack.join(",");
                cycle.current = { key, i: cycle.current.key === key ? cycle.current.i + 1 : 1 };
                inspect(stack[(stack.indexOf(drag.id) + cycle.current.i) % stack.length]);
              } else {
                const ps = stack.map(poseOf);
                nextFan = {
                  x: ps.reduce((sum, p) => sum + p.x, 0) / ps.length,
                  y: ps.reduce((sum, p) => sum + p.y, 0) / ps.length,
                  ids: stack,
                };
              }
            } else if (drag.id === "@start")
              moveStart({ x: drag.x, y: drag.y, heading: drag.heading });
            else if (drag.kind === "position") move(drag.id, drag.x, drag.y);
            else rotate(drag.id, drag.heading);
            setDrag(null);
            setFan(nextFan);
            fromFan.current = false;
          }
          pan.current = null;
        }}
        onPointerCancel={() => {
          setStroke(null);
          setDrag(null);
          pan.current = null;
        }}
        onPointerLeave={() => hover.setState({ at: null })}
        onContextMenu={(e) => {
          const p = fieldPoint(e);
          if (!p) return;
          const at = `${p.x.toFixed(2)}, ${p.y.toFixed(2)} m`;
          openContextMenu(
            e,
            [
              { label: "Add pose goal here", icon: Navigation, onSelect: () => place(p.x, p.y, "pose") },
              { label: "Add translation here", icon: CircleDot, onSelect: () => place(p.x, p.y, "translation") },
              { label: "Add handoff here", icon: Route, onSelect: () => place(p.x, p.y, "handoff") },
              "separator",
              {
                label: "Move start here",
                icon: Navigation,
                onSelect: () => moveStart({ ...start, x: p.x, y: p.y }),
              },
              {
                label: "Copy coordinates",
                icon: ClipboardCopy,
                onSelect: () => void copyText(`${p.x.toFixed(3)}, ${p.y.toFixed(3)}`),
              },
              "separator",
              {
                label: "Zoom in here",
                icon: ZoomIn,
                onSelect: () =>
                  setView((v) => {
                    const pt = { x: p.x, y: height - p.y };
                    return { x: pt.x - (v.w * 0.6) / 2, y: pt.y - (v.h * 0.6) / 2, w: v.w * 0.6, h: v.h * 0.6 };
                  }),
              },
              { label: "Fit field", icon: Maximize2, onSelect: () => setView(fit()) },
            ],
            at,
          );
        }}
        onDoubleClick={(e) => {
          if (tool === "select") {
            const p = fieldPoint(e);
            if (p) place(p.x, p.y);
          }
        }}
      >
        {segments.map((segment) => {
          const from = segment.fromId
            ? (positions[goals.findIndex((n) => n.id === segment.fromId)] ??
              segment.from)
            : start;
          const to =
            positions[goals.findIndex((n) => n.id === segment.toId)] ??
            segment.to;
          const d = `M${from.x},${height - from.y} L${to.x},${height - to.y}`;
          if (isGhost(segment.toId))
            return speedRuns.length ? null : (
              <path
                key={`${segment.fromId ?? "start"}:${segment.toId}`}
                d={d}
                className="mx-ghost-route"
                pointerEvents="none"
              />
            );
          return (
            <g
              key={`${segment.fromId ?? "start"}:${segment.toId}`}
              pointerEvents="none"
            >
              <path
                d={d}
                fill="none"
                stroke="var(--mx-halo)"
                strokeWidth=".11"
              />
              <path
                d={d}
                fill="none"
                stroke="var(--mx-path)"
                strokeWidth=".05"
                strokeLinecap="round"
              />
            </g>
          );
        })}
        <g
          role="button"
          tabIndex={0}
          aria-label="Select starting pose"
          aria-pressed={selected === "@start"}
          onDoubleClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => {
            select("@start");
            openContextMenu(
              e,
              [
                { label: "Edit starting pose", icon: Pencil, onSelect: () => inspect("@start") },
                { label: "Copy pose", icon: ClipboardCopy, onSelect: () => void copyText(poseText(start)) },
                ...turnItems(start, (heading) => moveStart({ x: start.x, y: start.y, heading })),
                "separator",
                resetStart && {
                  label: "Use robot default start",
                  icon: RotateCcw,
                  onSelect: resetStart,
                },
              ],
              "Starting pose",
            );
          }}
          onPointerDown={(e) => startGoalDrag(e, "@start", "position", start)}
          onKeyDown={(e) => {
            if (e.key === "Enter") inspect("@start");
          }}
          transform={`translate(${start.x},${height - start.y})`}
          style={{ cursor: "grab" }}
        >
          <g transform={`rotate(${(-start.heading * 180) / Math.PI})`}>
            <rect
              x={-project.robot.length / 2}
              y={-project.robot.width / 2}
              width={project.robot.length}
              height={project.robot.width}
              rx=".07"
              fill="var(--mx-start-soft)"
              stroke="var(--mx-start)"
              strokeWidth=".035"
            />
            <path d="M0,0 H.78" stroke="var(--mx-start)" strokeWidth=".03" />
            <circle
              r=".15"
              fill="var(--mx-start)"
              stroke="var(--mx-halo)"
              strokeWidth=".03"
            />
            <g
              role="button"
              tabIndex={0}
              aria-label="Rotate starting pose"
              onPointerDown={(e) =>
                startGoalDrag(e, "@start", "heading", start)
              }
            >
              <circle cx=".78" r=".19" fill="transparent" />
              <circle
                cx=".78"
                r=".085"
                fill="var(--mx-halo)"
                stroke="var(--mx-start)"
                strokeWidth=".035"
              />
            </g>
          </g>
          <text y=".7" textAnchor="middle" className="mx-goal-label">
            Start
          </text>
        </g>
        {goals
          .map((node, i) => ({ node, i, ghost: isGhost(node.id) }))
          .sort((a, b) => Number(b.ghost) - Number(a.ghost))
          .map(({ node, i, ghost }) => {
          const goal = positions[i],
            active = node.id === selected,
            translationOnly = node.goal?.headingMode === "free",
            // The circle the robot must enter: handoff radius for pass-through
            // points, end tolerance where the path stops.
            ringRadius = isIntermediate(routine, node)
              ? goal.handoffRadius > 0
                ? goal.handoffRadius
                : (node.constraints?.handoffRadius ?? node.generatedConstraints?.handoffRadius ?? routine.constraints?.handoffRadius ?? project.robot.constraints.handoffRadius ?? PATH_DEFAULTS.handoffRadius)
              : goal.translationTolerance;
          // Other legs shrink to a dot; inside the focused leg only the selection stays bold.
          if (ghost)
            return (
              <circle
                key={node.id}
                cx={goal.x}
                cy={height - goal.y}
                r=".07"
                className="mx-ghost-goal"
                pointerEvents="none"
              />
            );
          const quiet = !!live && !active;
          return (
            <g
              key={node.id}
              role="button"
              tabIndex={0}
              aria-label={`Select goal ${node.name}`}
              aria-pressed={active}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  select(node.id);
                }
                if (e.key === "Delete" || e.key === "Backspace") {
                  e.preventDefault();
                  e.stopPropagation();
                  remove(node.id);
                }
              }}
              onPointerDown={(e) => startGoalDrag(e, node.id, "position", goal)}
              onDoubleClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => {
                select(node.id);
                openContextMenu(
                  e,
                  [
                    { label: "Edit details", icon: Pencil, onSelect: () => inspect(node.id) },
                    { label: "Duplicate goal", icon: Copy, onSelect: () => duplicate(node.id) },
                    { label: "Copy pose", icon: ClipboardCopy, onSelect: () => void copyText(poseText(goal)) },
                    ...turnItems(goal, (heading) => rotate(node.id, heading)),
                    "separator",
                    { label: "Delete goal", icon: Trash2, danger: true, hint: "Del", onSelect: () => remove(node.id) },
                  ],
                  node.name,
                );
              }}
              className={`mx-goal${quiet ? " is-quiet" : ""}`}
            >
              <circle
                cx={goal.x}
                cy={height - goal.y}
                r={Math.max(translationOnly ? 0.18 : 0.24, ringRadius)}
                fill={active ? "var(--mx-path-soft)" : "transparent"}
                stroke="var(--mx-path)"
                strokeWidth=".018"
                strokeDasharray=".05 .05"
              />
              {translationOnly ? (
                <circle
                  cx={goal.x}
                  cy={height - goal.y}
                  r=".13"
                  fill="var(--mx-path)"
                  stroke="var(--mx-halo)"
                  strokeWidth=".035"
                />
              ) : (
              <g
                transform={`translate(${goal.x},${height - goal.y}) rotate(${(-goal.heading * 180) / Math.PI})`}
              >
                <rect
                  x={-project.robot.length / 2}
                  y={-project.robot.width / 2}
                  width={project.robot.length}
                  height={project.robot.width}
                  fill={active ? "var(--mx-path-soft)" : "transparent"}
                  stroke="var(--mx-path)"
                  strokeWidth=".025"
                  rx=".04"
                />
                <path
                  d="M0,0 H.78"
                  stroke="var(--mx-path)"
                  strokeWidth=".035"
                />
                <circle
                  r=".16"
                  fill="var(--mx-path)"
                  stroke="var(--mx-halo)"
                  strokeWidth=".035"
                />
                <g
                  role="button"
                  tabIndex={0}
                  aria-label={`Rotate goal ${node.name}`}
                  onPointerDown={(e) =>
                    startGoalDrag(e, node.id, "heading", goal)
                  }
                  onKeyDown={(e) => {
                    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                      e.preventDefault();
                      e.stopPropagation();
                      rotate(
                        node.id,
                        goal.heading +
                          ((e.key === "ArrowLeft" ? 1 : -1) * Math.PI) / 36,
                      );
                    }
                  }}
                  style={{ cursor: "crosshair" }}
                >
                  <circle cx=".78" r=".19" fill="transparent" />
                  <circle
                    cx=".78"
                    r=".085"
                    fill="var(--mx-halo)"
                    stroke="var(--mx-path)"
                    strokeWidth=".035"
                  />
                </g>
              </g>
              )}
              <text
                x={goal.x}
                y={height - goal.y - (translationOnly ? 0.36 : 0.63)}
                textAnchor="middle"
                className={`mx-goal-label${active && !live ? "" : " is-hover-only"}`}
              >
                {active && !live
                  ? `${routine.nodes.indexOf(node) + 1} · ${node.name.length > 22 ? `${node.name.slice(0, 21)}…` : node.name}`
                  : routine.nodes.indexOf(node) + 1}
              </text>
            </g>
          );
        })}
        {tool !== "select" && !drag && <PlacementGhost hover={hover} height={height} />}
        <SpeedRoute runs={speedRuns} height={height} />
        {!speedRuns.length && trail.length > 1 && (
          <polyline
            className="mx-trail"
            points={trail.map((p) => `${p.x},${height - p.y}`).join(" ")}
            fill="none"
            stroke="var(--mx-trail)"
            strokeWidth=".09"
            strokeLinecap="round"
            strokeLinejoin="round"
            pointerEvents="none"
          />
        )}
        {overlay}
        {stroke && (
          <g className="mx-sketch" pointerEvents="none">
            <polyline
              points={stroke.map((p) => `${p.x},${height - p.y}`).join(" ")}
              fill="none"
              stroke="var(--mx-halo)"
              strokeWidth=".12"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points={stroke.map((p) => `${p.x},${height - p.y}`).join(" ")}
              fill="none"
              stroke="var(--mx-path)"
              strokeWidth=".05"
              strokeDasharray=".14 .1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {strokeDots.map((p, i) => (
              <circle key={i} cx={p.x} cy={height - p.y} r=".09" fill="var(--mx-path)" stroke="var(--mx-halo)" strokeWidth=".03" />
            ))}
          </g>
        )}
        <g
          transform={`translate(${pose.x},${height - pose.y}) rotate(${(-pose.heading * 180) / Math.PI})`}
          style={{ pointerEvents: "none" }}
        >
          <rect
            x={-project.robot.length / 2}
            y={-project.robot.width / 2}
            width={project.robot.length}
            height={project.robot.width}
            rx=".1"
            fill="var(--mx-path-soft)"
            stroke="var(--mx-path)"
            strokeWidth=".04"
          />
          <path
            d="M-.12,-.17 L.15,0 L-.12,.17"
            fill="none"
            stroke="var(--mx-path)"
            strokeWidth=".055"
          />
          <path
            d={`M${project.robot.length / 2},${-project.robot.width / 2 + 0.1} V${project.robot.width / 2 - 0.1}`}
            stroke="var(--mx-path)"
            strokeWidth=".08"
          />
        </g>
        {fan && (() => {
          const radius = 0.55 + 0.12 * fan.ids.length,
            cx = fan.x,
            cy = height - fan.y;
          return (
            <g className="mx-fan" aria-label="Stacked goals">
              <circle
                cx={cx}
                cy={cy}
                r={radius + 0.4}
                className="mx-fan-backdrop"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setFan(null);
                }}
              />
              {fan.ids.map((id, k) => {
                const angle = -Math.PI / 2 + (2 * Math.PI * k) / fan.ids.length,
                  fx = cx + radius * Math.cos(angle),
                  fy = cy + radius * Math.sin(angle),
                  p = poseOf(id),
                  name = nameOf(id);
                if (!p) return null;
                return (
                  <g
                    key={id}
                    role="button"
                    tabIndex={0}
                    aria-label={`Pick ${name}`}
                    aria-pressed={id === selected}
                    className={`mx-fan-item${id === "@start" ? " is-start" : ""}${id === selected ? " is-active" : ""}`}
                    onPointerDown={(e) => {
                      fromFan.current = true;
                      startGoalDrag(e, id, "position", p);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        inspect(id);
                        setFan(null);
                      }
                    }}
                  >
                    <line x1={p.x} y1={height - p.y} x2={fx} y2={fy} />
                    <circle cx={p.x} cy={height - p.y} r=".06" />
                    <circle cx={fx} cy={fy} r=".27" />
                    <text x={fx} y={fy + 0.085} textAnchor="middle" className="mx-fan-num">
                      {numberOf(id)}
                    </text>
                    <text x={fx} y={fy + 0.56} textAnchor="middle" className="mx-goal-label">
                      {name.length > 16 ? `${name.slice(0, 15)}…` : name}
                    </text>
                  </g>
                );
              })}
            </g>
          );
        })()}
      </svg>
      <div className="mx-field-zoom">
        <button aria-label="Zoom in" onClick={() => zoom(0.8)}>
          <Plus size={15} />
        </button>
        <button aria-label="Zoom out" onClick={() => zoom(1.2)}>
          <Minus size={15} />
        </button>
        <button aria-label="Fit field" onClick={() => setView(fit())}>
          <Maximize2 size={14} />
        </button>
      </div>
      <HoverReadout hover={hover} />
    </div>
  );
}

const poseText = (p: Pose) =>
  `${p.x.toFixed(3)}, ${p.y.toFixed(3)}, ${((p.heading * 180) / Math.PI).toFixed(1)}°`;

/** Quick heading tweaks: turn 90° either way, or snap to face an alliance wall. */
function turnItems(p: Pose, set: (heading: number) => void): MenuItem[] {
  const wrap = (h: number) => Math.atan2(Math.sin(h), Math.cos(h));
  return [
    "separator",
    { label: "Turn 90° left", icon: RotateCcw, onSelect: () => set(wrap(p.heading + Math.PI / 2)) },
    { label: "Turn 90° right", icon: RotateCw, onSelect: () => set(wrap(p.heading - Math.PI / 2)) },
    { label: "Face 0° (red wall)", onSelect: () => set(0) },
    { label: "Face 180° (blue wall)", onSelect: () => set(Math.PI) },
  ];
}
