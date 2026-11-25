import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownToLine,
  CircleCheck,
  CircleDot,
  Gauge,
  GitBranch,
  Keyboard,
  MoreHorizontal,
  MousePointer2,
  Navigation,
  PanelRight,
  PenLine,
  Redo2,
  Route,
  TriangleAlert,
  Undo2,
} from "lucide-react";
import { FieldView } from "../FieldView";
import { routineLegs } from "../core/legs.ts";
import { resolveConstraints } from "../core/model.ts";
import { type PlaceTool, type SuiteState } from "../useSuiteProject";
import { seasonOf } from "../core/seasons.ts";
import { openMenuBelow } from "../ContextMenu";
import { cppExportState, downloadCpp } from "../cppExport";
import { StatesPage } from "../states/StatesPage";
import { Badge, IconButton, Segmented } from "../ui";
import { AutoInspector } from "./AutoInspector";
import { LegStrip } from "./LegStrip";
import { PreviewBar } from "./PreviewBar";
import { PathConstraints } from "./PathConstraints";
import { RoutineList, StepStrip } from "./RoutineRail";
import { ShortcutSheet } from "./ShortcutSheet";

const tools = [
  {
    value: "select",
    label: "Select",
    icon: MousePointer2,
    title: "Select and move (V)",
  },
  {
    value: "pose",
    label: "Pose",
    icon: Navigation,
    title: "Place a pose goal (W)",
  },
  {
    value: "translation",
    label: "Any heading",
    icon: CircleDot,
    title: "Place a goal the robot reaches at any heading (T)",
  },
  {
    value: "handoff",
    label: "Pass through",
    icon: Route,
    title: "Place a point the robot drives through without stopping (G)",
  },
  {
    value: "draw",
    label: "Draw",
    icon: PenLine,
    title: "Draw the route freehand; it becomes a few pass-through points and a pose (D)",
  },
] as const;
type EditorTool = PlaceTool | "draw";

const toolHints: Record<EditorTool, string> = {
  select: "Click a goal to edit it · double-click the field to add one",
  pose: "Click the field to place a pose · Esc when done",
  translation: "Click to place a goal with any heading · Esc when done",
  handoff: "Click to place a pass-through point · Esc when done",
  draw: "Drag along the route to add it after the selected step · hold Shift on release to keep the heading",
};

export function AutosPage({ s }: { s: SuiteState }) {
  const [tool, setTool] = useState<EditorTool>("select");
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<"step" | "path">("step");
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [issuesOpen, setIssuesOpen] = useState(false);
  const [legsOpen, setLegsOpen] = useState(false);
  // The routine drawn as a state machine, instead of on the field.
  const [asGraph, setAsGraph] = useState(false);
  const [, refreshExport] = useState(0);
  const create = () => {
    if (s.createRoutine()) setTool("pose");
  };
  const inspect = (id: string) => {
    s.setSelected(id);
    setInspectorOpen(true);
    setInspectorTab("step");
  };
  const legs = useMemo(
    () => routineLegs(s.project, s.routine),
    [s.project, s.routine],
  );
  const [focusLeg, setFocusLeg] = useState<string | null>(null);
  const leg = legs.find((l) => l.id === focusLeg);
  useEffect(() => setFocusLeg(null), [s.routine.id]);
  // Selecting a goal elsewhere (rail, inspector, keys) brings its leg into focus.
  useEffect(() => {
    if (!leg || leg.nodeIds.includes(s.selected)) return;
    const owner = legs.find((l) => l.nodeIds.includes(s.selected));
    if (owner) setFocusLeg(owner.id);
  }, [s.selected]); // eslint-disable-line react-hooks/exhaustive-deps
  const shortcuts = useRef({ s, legs, focusLeg, inspect });
  shortcuts.current = { s, legs, focusLeg, inspect };
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (
        (event.target as HTMLElement)?.closest(
          "input,textarea,select,[contenteditable=true]",
        )
      )
        return;
      const { s, legs, focusLeg, inspect } = shortcuts.current;
      const key = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && key === "z") {
        event.preventDefault();
        if (event.shiftKey) s.redo();
        else s.undo();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "?") setShortcutsOpen((open) => !open);
      else if (event.key === "Escape" || key === "v") setTool("select");
      else if (key === "w") setTool("pose");
      else if (key === "t") setTool("translation");
      else if (key === "g") setTool("handoff");
      else if (key === "d") setTool("draw");
      else if ((key === "[" || key === "]") && legs.length) {
        // Cycle All -> leg 1 -> ... -> leg n -> All.
        const i = legs.findIndex((l) => l.id === focusLeg),
          next = key === "]" ? (i + 2) % (legs.length + 1) : (i + legs.length + 1) % (legs.length + 1);
        setFocusLeg(next === 0 ? null : legs[next - 1].id);
      } else if ((key === "," || key === ".") && legs.length) {
        const order = legs.flatMap((l) => l.nodeIds),
          i = order.indexOf(s.selected);
        inspect(
          order[
            i < 0
              ? 0
              : Math.max(0, Math.min(order.length - 1, i + (key === "." ? 1 : -1)))
          ],
        );
      }
      else if (
        key === " " &&
        (event.target as HTMLElement)?.tagName !== "BUTTON"
      ) {
        event.preventDefault();
        s.togglePlay();
      } else if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        s.removeNode();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const trail = useMemo(
    () => s.frames.slice(0, s.cursor + 1).map((f) => f.pose),
    [s.frames, s.cursor],
  );
  // The whole forecast route, colored by speed on the field.
  const speedPath = useMemo(
    () =>
      s.forecast.frames.map((f) => ({
        x: f.pose.x,
        y: f.pose.y,
        speed: Math.hypot(f.velocity.vx, f.velocity.vy),
        node: f.node,
      })),
    [s.forecast],
  );
  const maxSpeed = Math.max(
    ...s.forecast.frames.map((f) => Math.hypot(f.velocity.vx, f.velocity.vy)),
    resolveConstraints(s.project.robot.constraints, s.routine.constraints)
      .maxVelocity,
  );
  const legSpeeds = useMemo(() => {
    const byNode = new Map<string, number[]>();
    for (const p of speedPath)
      byNode.set(p.node, [...(byNode.get(p.node) ?? []), p.speed]);
    return new Map(
      legs.flatMap((l) => {
        const v = l.nodeIds.flatMap((id) => byNode.get(id) ?? []);
        return v.length
          ? [[l.id, v.reduce((a, b) => a + b, 0) / v.length / maxSpeed] as const]
          : [];
      }),
    );
  }, [legs, speedPath, maxSpeed]);
  const errors = s.issues.filter((i) => i.severity === "error");
  const warnings = s.issues.filter((i) => i.severity === "warning");
  const runTime = s.forecast.status === "completed" ? s.forecast.frame.time : undefined;
  const AUTO_PERIOD_SECONDS = seasonOf(s.project.field).autoSeconds;
  const fits = runTime !== undefined && runTime <= AUTO_PERIOD_SECONDS;

  const exportStale = cppExportState(s.project) === "stale";

  if (asGraph) return <StatesPage key={s.routine.id} s={s} routine title={s.routine.name} openAutos={() => setAsGraph(false)} />;
  return (
    <div className="mx-autos">
      {shortcutsOpen && <ShortcutSheet close={() => setShortcutsOpen(false)} />}
      <header className="mx-page-head mx-autos-head">
        <div className="mx-page-title">
          <h1>{s.routine.name}</h1>
        </div>
        <div className="mx-autos-status">
          {runTime === undefined ? (
            <Badge tone="warn">Doesn't finish</Badge>
          ) : (
            <span title="Planned time with ideal driving. In Path preview, time spent on actions such as shooting isn't counted.">
              <Badge tone={fits ? "good" : "warn"}>
                {fits && <CircleCheck size={13} />}
                <b className="mx-runtime">{runTime.toFixed(1)}</b>
                {` of ${AUTO_PERIOD_SECONDS} s`}
              </Badge>
            </span>
          )}
          {(errors.length > 0 || warnings.length > 0) && (
            <span className="mx-issue-root">
              <button
                type="button"
                className={`mx-badge is-${errors.length ? "bad" : "warn"}`}
                aria-expanded={issuesOpen}
                onClick={() => setIssuesOpen((o) => !o)}
              >
                <TriangleAlert size={13} />
                {errors.length
                  ? `${errors.length} ${errors.length === 1 ? "error" : "errors"}`
                  : `${warnings.length} ${warnings.length === 1 ? "warning" : "warnings"}`}
              </button>
              {issuesOpen && (
                <ul className="mx-issues mx-issue-pop" aria-label="Problems">
                  {[...errors, ...warnings].map((i, n) => (
                    <li key={n} className={`is-${i.severity}`}>
                      <TriangleAlert size={14} />
                      {i.message}
                    </li>
                  ))}
                </ul>
              )}
            </span>
          )}
          {exportStale && (
            <button
              type="button"
              className="mx-badge is-warn"
              title="Routines changed since the last C++ export"
              onClick={() => {
                downloadCpp(s.project);
                refreshExport((n) => n + 1);
              }}
            >
              <ArrowDownToLine size={13} />
              Export C++
            </button>
          )}
        </div>
        <div className="mx-page-actions">
          <IconButton label="Undo last change" title="Undo (⌘Z)" icon={Undo2} disabled={!s.canUndo} onClick={s.undo} />
          <IconButton label="Redo last change" title="Redo (⇧⌘Z)" icon={Redo2} disabled={!s.canRedo} onClick={s.redo} />
          <IconButton
            label="More auto actions"
            icon={MoreHorizontal}
            onClick={(e) =>
              openMenuBelow(e, [
                {
                  label: "Whole path limits",
                  icon: Gauge,
                  onSelect: () => {
                    setInspectorTab("path");
                    setInspectorOpen(true);
                  },
                },
                legs.length > 1 && { label: legsOpen || leg ? "Hide legs" : "Show legs", icon: Route, hint: "[ ]", onSelect: () => { setFocusLeg(null); setLegsOpen(!(legsOpen || leg)); } },
                { label: "Show as state machine", icon: GitBranch, onSelect: () => setAsGraph(true) },
                { label: "Export C++", icon: ArrowDownToLine, onSelect: () => { downloadCpp(s.project); refreshExport((n) => n + 1); } },
                "separator",
                { label: "Keyboard shortcuts", icon: Keyboard, hint: "?", onSelect: () => setShortcutsOpen(true) },
              ])
            }
          />
        </div>
      </header>
      <div className={`mx-autos-grid ${inspectorOpen ? "" : "is-collapsed"}`}>
        <RoutineList s={s} create={create} />
        <section className="mx-stage" aria-label="Field">
          <div className="mx-stage-bar">
            <Segmented<EditorTool> label="Placement tool" value={tool} options={[...tools]} onChange={setTool} />
            <span className="mx-stage-hint">{toolHints[tool]}</span>
            <span className="mx-stage-spacer" />
            {!inspectorOpen && <IconButton label="Show inspector" icon={PanelRight} onClick={() => setInspectorOpen(true)} />}
          </div>
          {legs.length > 1 && (legsOpen || leg) && (
            <LegStrip
              legs={legs}
              focused={leg ? leg.id : null}
              focus={setFocusLeg}
              speeds={legSpeeds}
            />
          )}
          <FieldView
            project={s.project}
            routine={s.routine}
            pose={s.frame.pose}
            trail={trail}
            speedPath={speedPath}
            maxSpeed={maxSpeed}
            focus={leg?.nodeIds}
            selected={s.selected}
            tool={tool}
            select={inspect}
            inspect={inspect}
            place={(x, y, kind) => s.addGoal(kind ?? (tool === "draw" ? "pose" : tool), { x, y })}
            sketch={s.addSketch}
            resetStart={
              s.routine.start
                ? () =>
                    s.editRoutine((r) => {
                      delete r.start;
                    })
                : undefined
            }
            remove={s.removeNode}
            duplicate={(id) => s.addGoal(tool === "draw" ? "pose" : tool, undefined, id)}
            moveStart={(pose) =>
              s.editRoutine((r) => {
                r.start = pose;
              })
            }
            rotate={(id, heading) =>
              s.editNode((n) => {
                n.goal!.heading = heading;
              }, id)
            }
            move={(id, x, y) =>
              s.editNode((n) => {
                n.goal = { ...n.goal!, x, y };
              }, id)
            }
          />
        </section>
        {inspectorOpen && (
          <aside className="mx-inspector" aria-label="Inspector">
            {inspectorTab === "path" ? (
              <PathConstraints
                key={s.routine.id}
                s={s}
                close={() => setInspectorTab("step")}
              />
            ) : (
              <AutoInspector
                key={s.selected}
                s={s}
                close={() => setInspectorOpen(false)}
              />
            )}
          </aside>
        )}
      </div>
      <section className="mx-run" aria-label="Steps and preview">
        <StepStrip s={s} inspect={inspect} />
        <PreviewBar s={s} />
      </section>
    </div>
  );
}
