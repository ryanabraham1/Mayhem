import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Code2,
  Copy,
  FolderOpen,
  Flag,
  GripVertical,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  Zap,
} from "lucide-react";
import { openContextMenu } from "../ContextMenu";
import { autoStepLabel, type AutoNode, type AutoRoutine, type SuiteProject } from "../core/model.ts";
import { isIntermediate, simulate } from "../core/runtime";
import { routeSegments } from "../core/routes.ts";
import { FieldArt } from "../FieldArt";
import { seasonOf } from "../core/seasons.ts";
import type { SuiteState } from "../useSuiteProject";
import { IconButton } from "../ui";

// Every step gets its number (matching the field labels); the glyph color tells actions apart.
function StepGlyph({ node, index }: { node: AutoNode; index: number }) {
  if (node.kind === "finish") return <Flag size={12} />;
  return <>{index + 1}</>;
}

function stepDetail(node: AutoNode) {
  if (node.kind === "action" || node.kind === "custom")
    return `${node.kind === "custom" ? "Custom" : "Action"} · ${node.action}`;
  if (node.kind === "pose") {
    if (node.goal && node.goal.handoffRadius > 0) return "Pass through";
    return node.goal?.headingMode === "free" ? "Any heading" : "Drive to pose";
  }
  return autoStepLabel(node);
}

/** A routine's path on a small field. */
function MiniField({ project, routine }: { project: SuiteProject; routine: AutoRoutine }) {
  const { width, height } = project.field;
  const seasonField = seasonOf(project.field).field;
  const start = routine.start ?? project.robot.start;
  const segments = routeSegments(project, routine);
  const goals = routine.nodes.filter((n) => n.kind === "pose" && n.goal).map((n) => n.goal!);
  return (
    <svg className="mx-mini-field" viewBox={`-0.2 -0.2 ${width + 0.4} ${height + 0.4}`} aria-hidden="true">
      <g transform={`translate(0 ${height}) scale(${width / seasonField.length} ${-height / seasonField.width})`}>
        <FieldArt field={seasonField} />
      </g>
      {segments.map((s, i) => (
        <path
          key={i}
          d={`M${s.from.x},${height - s.from.y} L${s.to.x},${height - s.to.y}`}
          stroke="var(--mx-path)"
          strokeWidth=".12"
          strokeLinecap="round"
          fill="none"
        />
      ))}
      {goals.map((g, i) => (
        <circle key={i} cx={g.x} cy={height - g.y} r=".2" fill="var(--mx-halo)" stroke="var(--mx-path)" strokeWidth=".08" />
      ))}
      <circle cx={start.x} cy={height - start.y} r=".26" fill="var(--mx-start)" />
    </svg>
  );
}

/** Every routine, with its path drawn, to open, rename, duplicate or delete. */
export function RoutineList({
  s,
  create,
}: {
  s: SuiteState;
  create: () => void;
}) {
  const { project, routine } = s;
  // Each routine's run time against the auto period, as the preview drives it.
  const times = useMemo(() => {
    const signals = Object.fromEntries(project.signals.map((signal) => [signal.key, signal.initial]));
    return new Map(
      project.routines.map((r) => {
        const run = simulate(project, r, signals, { mode: "path", maxSeconds: 30 });
        return [r.id, run.status === "completed" ? run.frame.time : undefined] as const;
      }),
    );
  }, [project]);
  const limit = seasonOf(project.field).autoSeconds;
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  // Menu actions run after a re-render (right-click selects first), so read the latest state.
  const live = useRef(s);
  live.current = s;
  return (
    <aside className="mx-rail mx-autos-rail" aria-label="Autonomous routines">
      <div className="mx-rail-head">
        <h2>Autos</h2>
        <IconButton label="Create routine" icon={Plus} onClick={create} />
      </div>
      <div className="mx-routines">
        {project.routines.map((r) => {
          const active = r.id === routine.id;
          return (
            <div
              key={r.id}
              className={`mx-routine ${active ? "is-active" : ""}`}
              onContextMenu={(e) => {
                if (renaming === r.id) return;
                setMenu(null);
                openContextMenu(
                  e,
                  [
                    !active && { label: "Open", icon: FolderOpen, onSelect: () => live.current.selectRoutine(r.id) },
                    { label: "Rename", icon: Pencil, onSelect: () => setRenaming(r.id) },
                    { label: "Duplicate", icon: Copy, onSelect: () => live.current.duplicateRoutine(r.id) },
                    { label: "New routine", icon: Plus, onSelect: create },
                    "separator",
                    {
                      label: "Delete",
                      icon: Trash2,
                      danger: true,
                      disabled: project.routines.length <= 1,
                      onSelect: () => {
                        if (window.confirm(`Delete routine "${r.name}"?`)) live.current.deleteRoutine(r.id);
                      },
                    },
                  ],
                  r.name,
                );
              }}
            >
              {renaming === r.id ? (
                <input
                  autoFocus
                  aria-label="Routine name"
                  className="mx-routine-rename"
                  defaultValue={r.name}
                  onBlur={(e) => {
                    const name = e.target.value.trim();
                    if (name && name !== r.name) s.renameRoutine(r.id, name);
                    setRenaming(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                    if (e.key === "Escape") setRenaming(null);
                  }}
                />
              ) : (
                <button
                  className="mx-routine-name"
                  onClick={() => s.selectRoutine(r.id)}
                  onDoubleClick={() => setRenaming(r.id)}
                >
                  <MiniField project={project} routine={r} />
                  <span>{r.name}</span>
                </button>
              )}
              <span
                className={`mx-routine-count ${(times.get(r.id) ?? Infinity) > limit ? "is-over" : ""}`}
                title={`${r.nodes.filter((n) => n.kind !== "finish").length} steps`}
              >
                {times.get(r.id)?.toFixed(1).concat(" s") ?? "doesn't finish"}
              </span>
              <IconButton
                label={`More actions for ${r.name}`}
                icon={MoreHorizontal}
                className="mx-routine-more"
                aria-expanded={menu === r.id}
                onClick={() => setMenu(menu === r.id ? null : r.id)}
              />
              {menu === r.id && (
                <div className="mx-menu" role="menu" onMouseLeave={() => setMenu(null)}>
                  <button role="menuitem" onClick={() => { setRenaming(r.id); setMenu(null); }}>
                    <Pencil size={14} /> Rename
                  </button>
                  <button
                    role="menuitem"
                    aria-label={`Duplicate routine ${r.name}`}
                    onClick={() => { s.duplicateRoutine(r.id); setMenu(null); }}
                  >
                    <Copy size={14} /> Duplicate
                  </button>
                  <button
                    role="menuitem"
                    className="is-danger"
                    aria-label={`Delete routine ${r.name}`}
                    disabled={project.routines.length <= 1}
                    onClick={() => { s.deleteRoutine(r.id); setMenu(null); }}
                  >
                    <Trash2 size={14} /> Delete
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}

/** The routine's steps in order, left to right, above the preview's timeline. */
export function StepStrip({ s, inspect }: { s: SuiteState; inspect: (id: string) => void }) {
  const { project, routine } = s;
  const [dragOver, setDragOver] = useState<number | null>(null);
  // Menu actions run after a re-render (right-click selects first), so read the latest state.
  const live = useRef(s);
  live.current = s;
  const strip = useRef<HTMLOListElement>(null);
  useEffect(() => {
    // Only the strip scrolls: scrollIntoView would move the whole page on a narrow window.
    const list = strip.current;
    const box = list?.querySelector(".mx-step.is-selected")?.getBoundingClientRect();
    if (!list || !box) return;
    const view = list.getBoundingClientRect();
    if (box.left < view.left) list.scrollLeft -= view.left - box.left;
    else if (box.right > view.right) list.scrollLeft += box.right - view.right;
  }, [s.selected]);
  return (
    <div className="mx-step-strip">
      <ol className="mx-steps is-strip" ref={strip} aria-label="Steps">
        <li>
          <button
            aria-label="Starting pose"
            className={`mx-step is-start ${s.selected === "@start" ? "is-selected" : ""}`}
            onClick={() => inspect("@start")}
            onContextMenu={(e) => {
              inspect("@start");
              openContextMenu(
                e,
                [
                  { label: "Edit starting pose", icon: Pencil, onSelect: () => inspect("@start") },
                  { label: "Add goal after start", icon: Plus, onSelect: () => live.current.addGoal("pose") },
                  routine.start && {
                    label: "Use robot default start",
                    icon: RotateCcw,
                    onSelect: () =>
                      live.current.editRoutine((r) => {
                        delete r.start;
                      }),
                  },
                ],
                "Starting pose",
              );
            }}
          >
            <span className="mx-step-glyph">S</span>
            <span className="mx-step-text">
              <strong>Starting pose</strong>
              <small>{routine.start ? "Routine start" : "Robot default"}</small>
            </span>
          </button>
        </li>
        {routine.nodes.map((n, i) => {
          const running = s.frame.node === n.id && s.frame.time > 0;
          // Drive-through points are small until one is picked, so a long path still fits.
          const passing = n.kind === "pose" && n.id !== s.selected && isIntermediate(routine, n);
          // A step produced by a step group: which use, of which group.
          const use = n.fromGroup && routine.uses?.find((u) => u.id === n.fromGroup!.use);
          const group = use && project.groups?.find((g) => g.id === use.group);
          return (
            <li
              key={n.id}
              className={dragOver === i ? "is-drop" : ""}
              draggable={n.kind !== "finish"}
              onDragStart={(e) => e.dataTransfer.setData("text/plain", n.id)}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(i);
              }}
              onDragLeave={() => setDragOver(null)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(null);
                s.reorder(e.dataTransfer.getData("text/plain"), i);
              }}
            >
              <button
                aria-label={`${i + 1} ${n.name}`}
                className={`mx-step is-${n.kind === "pose" && n.goal?.headingMode === "free" ? "translation" : n.kind} ${n.id === s.selected ? "is-selected" : ""} ${running ? "is-running" : ""} ${passing ? "is-passing" : ""}`}
                title={passing ? n.name : undefined}
                onClick={() => inspect(n.id)}
                onContextMenu={(e) => {
                  inspect(n.id);
                  const last = routine.nodes.length - 2;
                  openContextMenu(
                    e,
                    [
                      { label: "Edit details", icon: Pencil, onSelect: () => inspect(n.id) },
                      n.kind === "pose" && {
                        label: "Duplicate",
                        icon: Copy,
                        onSelect: () => live.current.addGoal("pose", undefined, n.id),
                      },
                      n.kind !== "finish" && {
                        label: "Add pose goal after",
                        icon: Plus,
                        onSelect: () => live.current.addGoal("pose"),
                      },
                      n.kind !== "finish" && {
                        label: "Add action after",
                        icon: Zap,
                        onSelect: () => live.current.addActionStep("action"),
                      },
                      n.kind !== "finish" && {
                        label: "Add custom C++ after",
                        icon: Code2,
                        onSelect: () => live.current.addActionStep("custom"),
                      },
                      "separator",
                      n.kind !== "finish" && {
                        label: "Move earlier",
                        icon: ArrowLeft,
                        disabled: i === 0,
                        onSelect: () => live.current.reorder(n.id, i - 1),
                      },
                      n.kind !== "finish" && {
                        label: "Move later",
                        icon: ArrowRight,
                        disabled: i >= last,
                        onSelect: () => live.current.reorder(n.id, i + 1),
                      },
                      n.kind !== "finish" && {
                        label: "Move to the start",
                        disabled: i === 0,
                        onSelect: () => live.current.reorder(n.id, 0),
                      },
                      "separator",
                      !!use && {
                        label: `Add another ${group?.name ?? use.group}`,
                        icon: Plus,
                        onSelect: () => live.current.addGroupUse(use.id),
                      },
                      !!use && {
                        label: `Detach ${use.name ?? use.id} from the group`,
                        onSelect: () => live.current.detachGroupUse(use.id),
                      },
                      !!use && {
                        label: `Remove ${use.name ?? use.id}`,
                        icon: Trash2,
                        danger: true,
                        onSelect: () => live.current.removeGroupUse(use.id),
                      },
                      n.kind !== "finish" && !use && {
                        label: "Delete step",
                        icon: Trash2,
                        danger: true,
                        hint: "Del",
                        onSelect: () => live.current.removeNode(n.id),
                      },
                    ],
                    n.name,
                  );
                }}
              >
                {n.kind !== "finish" && <GripVertical size={13} className="mx-grip" aria-hidden="true" />}
                <span className="mx-step-glyph">
                  <StepGlyph node={n} index={i} />
                </span>
                <span className="mx-step-text">
                  <strong>{n.name}</strong>
                  <small title={use ? `From step group ${group?.name ?? use.group}` : undefined}>
                    {stepDetail(n)}
                    {use ? ` · ${group?.name ?? use.group} group` : ""}
                  </small>
                </span>
              </button>
              {n.kind !== "finish" && n.id === s.selected && (
                <span className="mx-step-move">
                  <IconButton
                    label={`Move ${n.name} earlier`}
                    icon={ArrowLeft}
                    disabled={i === 0}
                    onClick={() => s.reorder(n.id, i - 1)}
                  />
                  <IconButton
                    label={`Move ${n.name} later`}
                    icon={ArrowRight}
                    disabled={i >= routine.nodes.length - 2}
                    onClick={() => s.reorder(n.id, i + 1)}
                  />
                </span>
              )}
            </li>
          );
        })}
      </ol>
      <button type="button" className="mx-step-add" title="Add action after selected" onClick={() => s.addActionStep("action")}>
        <Zap size={14} /> Add action
      </button>
    </div>
  );
}
