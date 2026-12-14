/** Agent and palette commands for what Studio shares with DogLog Studio: computed entries, undo/redo and
 * reopening dashboards, locking the graphs' time range, and alerts on the timeline. See commands.ts. */
import type { Command } from "../control/registry";
import { activeDashboard } from "./core/layout.ts";
import type { LogData } from "./core/source.ts";
import { useStudio } from "./store";
import { deleteDefinition, openComputedEditor, saveDefinition } from "./ComputedEditor";
import { alertMarks } from "./TimelineAlerts";
import { shortValue } from "./EntryBrowser";

export function doglogCommands({ need }: { need: () => LogData }): Command[] {
  const st = () => useStudio.getState();
  const rel = (t: number, log: LogData) => Math.round((t - log.start) * 1000) / 1000;
  const computedList = () => {
    const log = st().log;
    const defs = activeDashboard(st().workspace).computed ?? [];
    const fromLog = log
      ? [...log.computed.values()].map((c) => ({
          name: c.name,
          formula: c.formula,
          ...(c.unit ? { unit: c.unit } : {}),
          source: c.defined ? "dashboard" : "log",
          type: c.problem ? null : c.entryType,
          ...(c.resultUnit ? { resultUnit: c.resultUnit } : {}),
          ...(c.problem ? { problem: c.problem } : { values: c.series().t.length, valueAtCursor: log.valueAt(c.key, st().time) ?? null }),
        }))
      : [];
    // Definitions a log can't show (no log open, or a logged entry took the name) are still listed.
    const shown = new Set(fromLog.map((c) => c.name));
    return [...fromLog, ...defs.filter((d) => !shown.has(d.name)).map((d) => ({ ...d, source: "dashboard", type: null, problem: log ? "A logged entry has this name, so it is shown instead." : "No log is open." }))];
  };
  return [
    {
      name: "studio.computed",
      description:
        "Computed entries (DogLog's formulas, in the @team581/log-formula language): list them (logged ones and the active dashboard's), define or replace one on the active dashboard (name, formula, optional unit; e.g. formula abs(Shooter.Setpoint - Shooter.Measured)), check a formula without saving, or remove a defined one. Defined entries are graphed, tabled and drawn like logged ones, and saved with the dashboard.",
      params: {
        action: { type: "string", description: "What to do", required: true, enum: ["list", "define", "check", "remove"] },
        name: { type: "string", description: "Entry name, e.g. /Shooter/Error" },
        formula: { type: "string", description: "Formula text" },
        unit: { type: "string", description: "Unit to show the result in, e.g. rpm" },
        replace: { type: "string", description: "define: the name of the definition this one replaces (to rename)" },
      },
      run: (a) => {
        const name = typeof a.name === "string" ? a.name : "";
        switch (a.action) {
          case "list":
            return computedList();
          case "check":
          case "define": {
            need();
            const def = { name: name || "/Computed/Check", formula: String(a.formula ?? ""), ...(typeof a.unit === "string" && a.unit ? { unit: a.unit } : {}) };
            if (a.action === "check") {
              const log = need().withDefinitions([...(activeDashboard(st().workspace).computed ?? []).filter((d) => d.name !== def.name), def]);
              const c = log.computedOf(def.name.startsWith("/") ? def.name : `/${def.name}`);
              if (!c) return { ok: false, problem: "A logged entry has this name." };
              return c.problem ? { ok: false, problem: c.problem, ...(c.problemAt ? { at: c.problemAt } : {}) } : { ok: true, type: c.entryType, ...(c.resultUnit ? { unit: c.resultUnit } : {}), values: c.series().t.length };
            }
            const problem = saveDefinition(def, typeof a.replace === "string" ? a.replace : null);
            if (problem) throw new Error(problem);
            return computedList();
          }
          case "remove":
            if (!deleteDefinition(name)) throw new Error(`The active dashboard defines no computed entry "${name}".`);
            return computedList();
        }
        throw new Error("action is list, define, check or remove.");
      },
    },
    { name: "studio.new_computed_entry", description: "Opens the New computed entry editor for the person.", palette: "New computed entry…", run: () => openComputedEditor() },
    {
      name: "studio.undo",
      description: "Undoes the active dashboard's last change (panes, signals, options, layout, name, computed entries), or reopens a dashboard deleted just before. Returns whether anything was undone.",
      run: () => {
        const r = st().undo();
        if (r === "locked") throw new Error("The dashboard is locked. Unlock it with studio.dashboard first.");
        return { undone: r, canUndo: st().canUndo(), canRedo: st().canRedo() };
      },
    },
    {
      name: "studio.redo",
      description: "Redoes the change undone last on the active dashboard.",
      run: () => {
        const r = st().redo();
        if (r === "locked") throw new Error("The dashboard is locked. Unlock it with studio.dashboard first.");
        return { redone: r, canUndo: st().canUndo(), canRedo: st().canRedo() };
      },
    },
    {
      name: "studio.reopen_dashboard",
      description: "Reopens the most recently deleted dashboard where it was (the last 25 are kept, across restarts). Returns its id and name, or null.",
      run: () => {
        const d = st().reopenDashboard();
        return d ? { id: d.id, name: d.name, stillClosed: st().closed.length } : null;
      },
    },
    {
      name: "studio.range_lock",
      description: "Locks or unlocks the graphs' time range. Unlocked (the default), seeking outside the range pans the graphs to center the cursor and playback pages them along; locked, the range stays put.",
      params: { lock: { type: "boolean", description: "true locks, false unlocks; omit to toggle" } },
      palette: "Lock / unlock the graphs' time range",
      run: (a) => {
        st().setRangeLocked(typeof a.lock === "boolean" ? a.lock : !st().rangeLocked);
        return { locked: st().rangeLocked };
      },
    },
    {
      name: "studio.timeline_alerts",
      description: "The alert marks on the timeline: when each WPILib alert (DogLog faults are these) becomes active, its level and text, and when it cleared. Times are seconds from log start.",
      run: () => {
        const log = need();
        return alertMarks(log).flatMap((m) => m.alerts.map((x) => ({ time: rel(x.start, log), level: x.level, text: x.text, cleared: Number.isFinite(x.end) ? rel(x.end, log) : null })));
      },
    },
    {
      name: "studio.entry_values",
      description: "Signals' values at the cursor (or `time`) as the signal list shows them: formatted, with units.",
      params: { signals: { type: "array", description: "Signal names (full)", required: true }, time: { type: "number", description: "Seconds from log start" } },
      run: (a) => {
        const log = need();
        const t = typeof a.time === "number" ? log.start + a.time : st().time;
        return Object.fromEntries((a.signals as string[]).map((n) => [n, shortValue(log, log.entry(n)?.key ?? n, log.valueAt(log.entry(n)?.key ?? n, t))]));
      },
    },
  ];
}
