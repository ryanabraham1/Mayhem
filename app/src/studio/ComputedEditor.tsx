/** The editor for computed entries defined on a dashboard (DogLog Studio's "New computed entry"): a name, an
 * optional unit and a formula in the log-formula language, checked against the open log as you type. */
import { useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { ComputedEntry, type ComputedDef } from "./core/computed.ts";
import { activeDashboard } from "./core/layout.ts";
import { formatValue } from "./core/source.ts";
import { useStudio } from "./store";
import { showToast, undoDashboard } from "./DashboardHistory";
import "./studio-doglog.css";

interface Editing {
  /** The definition being edited (its name), or null for a new one. */
  original: string | null;
  draft: ComputedDef;
}

const useEditor = create<{ editing: Editing | null }>(() => ({ editing: null }));

/** Opens the editor: empty, prefilled (copying a logged formula), or editing a definition by name. */
export function openComputedEditor(init?: Partial<ComputedDef>, original: string | null = null) {
  useEditor.setState({ editing: { original, draft: { name: init?.name ?? "", formula: init?.formula ?? "", ...(init?.unit ? { unit: init.unit } : {}) } } });
}

export const closeComputedEditor = () => useEditor.setState({ editing: null });

const normalName = (name: string) => {
  const n = name.trim().replace(/\.(?=[A-Za-z_])/g, "/");
  return n && !n.startsWith("/") ? `/${n}` : n;
};

/** Whether a definition can be saved on the active dashboard: the problem, or null. */
export function definitionProblem(def: ComputedDef, original: string | null = null): string | null {
  const s = useStudio.getState();
  const name = normalName(def.name);
  if (!name || name === "/") return "Give the entry a name, e.g. /Shooter/Error.";
  if (!def.formula.trim()) return "Write a formula, e.g. abs(Shooter.Setpoint - Shooter.Measured).";
  const d = activeDashboard(s.workspace);
  if (name !== original && (d.computed ?? []).some((c) => c.name === name)) return `This dashboard already defines ${name}.`;
  const existing = s.log?.entry(name);
  if (existing && !s.log?.computedOf(name)?.defined) return `The log already has an entry named ${name}.`;
  return null;
}

/** Adds or replaces a definition on the active dashboard (one undo step). Returns the problem, or null. */
export function saveDefinition(def: ComputedDef, original: string | null = null): string | null {
  const problem = definitionProblem(def, original);
  if (problem) return problem;
  const st = useStudio.getState();
  const d = activeDashboard(st.workspace);
  if (d.locked) return `“${d.name}” is locked, so it can't change.`;
  const clean: ComputedDef = { name: normalName(def.name), formula: def.formula.trim(), ...(def.unit?.trim() ? { unit: def.unit.trim() } : {}) };
  st.changeDashboard((x) => {
    const list = [...(x.computed ?? [])];
    const at = list.findIndex((c) => c.name === (original ?? clean.name));
    if (at >= 0) list[at] = clean;
    else list.push(clean);
    return { ...x, computed: list };
  });
  return null;
}

/** Removes a definition from the active dashboard, with an Undo toast. */
export function deleteDefinition(name: string) {
  const st = useStudio.getState();
  const d = activeDashboard(st.workspace);
  if (!(d.computed ?? []).some((c) => c.name === name)) return false;
  if (d.locked) {
    showToast(`“${d.name}” is locked, so it can't change.`, undefined, true);
    return false;
  }
  st.changeDashboard((x) => ({ ...x, computed: (x.computed ?? []).filter((c) => c.name !== name) }));
  showToast(`Deleted computed entry ${name}.`, { label: "Undo", run: undoDashboard });
  return true;
}

/** The draft checked against the open log: its problem (and where), its type and unit, and its value at the cursor. */
function useCheck(draft: ComputedDef, original: string | null) {
  const log = useStudio((s) => s.log);
  const time = useStudio((s) => s.hover ?? s.time);
  const [debounced, setDebounced] = useState(draft);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(draft), 150);
    return () => clearTimeout(timer);
  }, [draft]);
  const entry = useMemo(() => {
    if (!log || !debounced.formula.trim()) return null;
    const name = normalName(debounced.name) || "/Computed";
    return new ComputedEntry(log, name, name, debounced.formula, debounced.unit?.trim() || undefined, true);
  }, [log, debounced]);
  const naming = definitionProblem(debounced, original);
  if (!log) return { problem: "Open a log to check the formula against it.", at: undefined, naming };
  if (!entry) return { problem: null, at: undefined, naming };
  const problem = entry.problem ?? null;
  let preview = "";
  if (!problem) {
    const s = entry.series();
    let i = -1;
    for (let lo = 0, hi = s.t.length - 1; lo <= hi; ) {
      const mid = (lo + hi) >> 1;
      if (s.t[mid] <= time) {
        i = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    const value = entry.value(i);
    const unit = entry.resultUnit ? ` ${entry.resultUnit}` : "";
    preview = value === undefined ? "No value yet at the cursor." : `At the cursor: ${formatValue(value, 3)}${typeof value === "number" ? unit : ""} · ${s.t.length.toLocaleString()} values`;
  }
  return { problem, at: entry.problemAt, naming, preview, type: problem ? undefined : entry.entryType };
}

export function ComputedEditorHost() {
  const editing = useEditor((s) => s.editing);
  if (!editing) return null;
  return <Editor key={editing.original ?? "new"} editing={editing} />;
}

function Editor({ editing }: { editing: Editing }) {
  const [draft, setDraft] = useState(editing.draft);
  const [saveError, setSaveError] = useState<string | null>(null);
  const formulaRef = useRef<HTMLTextAreaElement>(null);
  const check = useCheck(draft, editing.original);
  const blocked = check.naming ?? check.problem;
  const save = () => {
    const problem = blocked ?? saveDefinition(draft, editing.original);
    if (problem) setSaveError(problem);
    else closeComputedEditor();
  };
  const set = (patch: Partial<ComputedDef>) => {
    setSaveError(null);
    setDraft((d) => ({ ...d, ...patch }));
  };
  const typed = draft.formula !== editing.draft.formula || draft.name !== editing.draft.name;
  return (
    <div
      className="st-formula-backdrop"
      onPointerDown={(e) => {
        // Clicking outside closes it only until something is typed.
        if (e.target === e.currentTarget && !typed) closeComputedEditor();
      }}
    >
      <form
        className="st-formula"
        role="dialog"
        aria-modal="true"
        aria-label={editing.original ? "Edit computed entry" : "New computed entry"}
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            closeComputedEditor();
          } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            save();
          }
        }}
      >
        <h2>{editing.original ? "Edit computed entry" : "New computed entry"}</h2>
        <div className="st-formula-row">
          <label>
            Name
            <input autoFocus={!editing.draft.name} value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder="/Shooter/Error" spellCheck={false} aria-label="Computed entry name" />
          </label>
          <label>
            Unit (optional)
            <input value={draft.unit ?? ""} onChange={(e) => set({ unit: e.target.value })} placeholder="rpm" spellCheck={false} aria-label="Computed entry unit" />
          </label>
        </div>
        <label>
          Formula
          <textarea
            ref={formulaRef}
            autoFocus={!!editing.draft.name}
            value={draft.formula}
            onChange={(e) => set({ formula: e.target.value })}
            placeholder="abs(Shooter.Setpoint - Shooter.Measured)"
            spellCheck={false}
            aria-label="Formula"
            aria-invalid={!!check.problem}
            aria-describedby="st-formula-check"
          />
        </label>
        <div id="st-formula-check" className={`st-formula-check ${check.problem || saveError ? "is-error" : check.preview ? "is-ok" : ""}`} role="status" aria-label="Formula check">
          {saveError ?? check.problem ?? check.preview ?? ""}
          {check.problem && check.at && (
            <button
              type="button"
              className="st-btn st-btn-sm"
              style={{ marginLeft: 8 }}
              onClick={() => {
                const el = formulaRef.current;
                if (!el) return;
                el.focus();
                el.setSelectionRange(check.at!.from, Math.max(check.at!.from, check.at!.to));
              }}
            >
              Show where
            </button>
          )}
          {!saveError && check.naming && !check.problem && <div>{check.naming}</div>}
        </div>
        <p className="st-formula-help">
          Entries are written with dots (<code>Drive.Velocity</code>) or in backticks, units in brackets (<code>2[in]</code>). Functions include <code>abs</code>, <code>min</code>, <code>max</code>, <code>clamp</code>, <code>derivative</code>, <code>integral</code>, <code>avg_over_time</code>, <code>Pose2d(x, y, angle)</code>. {navigator.platform.includes("Mac") ? "⌘" : "Ctrl"}+Enter saves.
        </p>
        <div className="st-formula-actions">
          <button type="button" className="st-btn" onClick={closeComputedEditor}>
            Cancel
          </button>
          <button type="submit" className="st-btn st-btn-primary" disabled={!!blocked} title={blocked ?? undefined}>
            Save
          </button>
        </div>
      </form>
    </div>
  );
}
