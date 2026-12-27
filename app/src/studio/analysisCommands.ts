/** Agent commands for the analysis views (see commands.ts): line graph axes (lock, range, units, conversion),
 * per-field line style and derivative/integral, signal order, statistics (AdvantageScope's measures, time
 * ranges, reference error, histogram bins), the table's change rows and jumps, the console's filter, lines and
 * text file, and WPILib alerts. */
import type { Command } from "../control/registry";
import { activeDashboard, type Pane, type PaneSignal } from "./core/layout.ts";
import type { LogData } from "./core/source.ts";
import { alertGroup, alertGroups, alertSpans, axisUnits, signalUnit } from "./core/graphData.ts";
import { GROUP_BY_UNIT, UNIT_GROUPS, evalFactor, unitSymbol, type Conversion } from "./core/units.ts";
import { TIME_RANGES, measures, sampleTimes, sortedSamples, type TimeRange } from "./core/statistics.ts";
import { useStudio } from "./store";
import { axisSettings, unitsOfGroup, withAxis, type Side } from "./views/graphAxis";
import { buildModel } from "./views/graphDraw";
import { moveSignal } from "./views/SignalChips";
import { changeTimes } from "./views/TableView";
import { consoleLines, consoleText, defaultConsoleSources, filterLines } from "./views/ConsoleView";
import { formatLogTime } from "./prefs";

export interface CommandHelpers {
  need: () => LogData;
  resolveSignal: (log: LogData, name: string) => string;
}

const st = () => useStudio.getState();

function paneOf(id: unknown, kind?: Pane["kind"]): Pane {
  const d = activeDashboard(st().workspace);
  const pane = typeof id === "string" ? d.panes[id] : kind ? Object.values(d.panes).find((p) => p.kind === kind) : undefined;
  if (!pane) throw new Error(typeof id === "string" ? `No pane ${id} on the active dashboard (see studio.status).` : `Give pane: no ${kind ?? ""} pane on the active dashboard.`);
  if (kind && pane.kind !== kind) throw new Error(`Pane ${pane.id} is a ${pane.kind}, not a ${kind}.`);
  return pane;
}

const rel = (t: number, log: LogData) => Math.round((t - log.start) * 1000) / 1000;
const round = (v: number) => (Number.isFinite(v) ? +v.toPrecision(7) : null);

function axisState(pane: Pane, side: Side) {
  const log = st().log;
  const m = buildModel(pane, log);
  const ax = side === "left" ? m.left : m.right;
  const s = axisSettings(pane, side);
  const units = log ? axisUnits(log, ax.fields.map((f) => f.sig.id), s) : null;
  return {
    axis: side,
    fields: ax.fields.map((f) => ({ signal: f.sig.id, unit: f.unit ? unitSymbol(f.unit) : null, ...(f.sig.filter ? { filter: f.sig.filter } : {}) })),
    units: units?.status ?? "none",
    unit: units?.unit ?? null,
    label: ax.label || null,
    locked: s.locked,
    conversion: s.conversion,
    switchTo: units?.group ? unitsOfGroup(units.group) : [],
  };
}

function signalIn(pane: Pane, log: LogData, name: string, h: CommandHelpers): PaneSignal {
  const direct = pane.signals.find((s) => s.id === name);
  if (direct) return direct;
  const id = h.resolveSignal(log, name);
  const sig = pane.signals.find((s) => s.id === id) ?? pane.signals.find((s) => alertGroup(log, s.id) && alertGroup(log, s.id) === alertGroup(log, id));
  if (!sig) throw new Error(`${name} is not in pane ${pane.id}. Add it with studio.add_signal.`);
  return sig;
}

export function analysisCommands(h: CommandHelpers): Command[] {
  return [
    {
      name: "studio.graph_axis",
      description:
        "Reads or changes a line graph axis (as AdvantageScope's axis menu): lock its range (lock: true keeps the current one; min/max set it; lock: false fits to data again), switch its unit (unit: a unit key from switchTo), a manual conversion (conversion: {type, from, to, factor}; factor may be an expression like 1.5*pi; type null for factor only), autoUnits: false to ignore unit information, reset: true to clear units. Returns the axis: fields with units, unit, range lock, conversion, units it can switch to.",
      params: {
        pane: { type: "string", description: "Line graph pane id", required: true },
        axis: { type: "string", description: "left (default) or right", enum: ["left", "right"] },
        lock: { type: "boolean", description: "true locks the range shown now, false unlocks (fit to data)" },
        min: { type: "number", description: "Range min (locks)" },
        max: { type: "number", description: "Range max (locks)" },
        unit: { type: "string", description: "Unit to convert every field to (e.g. degrees, rotationsPerMinute)" },
        conversion: { type: "object", description: "{type: unit group or null, from, to, factor}" },
        autoUnits: { type: "boolean", description: "false ignores unit metadata and name suffixes" },
        reset: { type: "boolean", description: "Clears the unit and conversion" },
      },
      run: (a) => {
        const pane = paneOf(a.pane, "graph");
        const side: Side = a.axis === "right" ? "right" : "left";
        let options = pane.options;
        if (typeof a.min === "number" || typeof a.max === "number") {
          if (typeof a.min !== "number" || typeof a.max !== "number" || a.max <= a.min) throw new Error("Give both min and max, with max > min.");
          options = withAxis(options, side, { locked: [a.min, a.max] });
        } else if (a.lock === false) options = withAxis(options, side, { locked: null });
        else if (a.lock === true) options = withAxis(options, side, { locked: currentRange(pane, side) });
        if (a.reset) options = withAxis(options, side, { unit: null, conversion: null });
        if (a.autoUnits === false) options = withAxis(options, side, { conversion: { group: null, factor: 1 }, unit: null });
        if (typeof a.unit === "string") {
          if (!(a.unit in GROUP_BY_UNIT)) throw new Error(`Unknown unit ${a.unit}. Units: ${Object.keys(GROUP_BY_UNIT).join(", ")}.`);
          options = withAxis(options, side, { unit: a.unit, conversion: null });
        }
        if (a.conversion && typeof a.conversion === "object") {
          const c = a.conversion as { type?: string | null; from?: string; to?: string; factor?: number | string };
          const factor = typeof c.factor === "string" ? evalFactor(c.factor) : (c.factor ?? 1);
          let conv: Conversion = { group: null, factor };
          if (c.type) {
            if (!UNIT_GROUPS[c.type]) throw new Error(`Unknown unit type ${c.type}. Types: ${Object.keys(UNIT_GROUPS).join(", ")}.`);
            if (!c.from || !c.to || GROUP_BY_UNIT[c.from] !== c.type || GROUP_BY_UNIT[c.to] !== c.type) throw new Error(`from and to must be ${c.type} units: ${unitsOfGroup(c.type).join(", ")}.`);
            conv = { group: c.type, from: c.from, to: c.to, factor };
          }
          options = withAxis(options, side, { conversion: conv, unit: null });
        }
        if (options !== pane.options) st().updatePane(pane.id, (p) => ({ ...p, options }));
        return axisState(paneOf(pane.id), side);
      },
    },
    {
      name: "studio.graph_field",
      description:
        "Changes how a line graph draws a field: filter differentiate|integrate|none (AdvantageScope's finite difference / trapezoidal integral, with derived units), line stepped|smooth|points, size normal|bold|verybold, discrete stripes|graph|alerts (alerts for a WPILib alerts group), axis left|right|discrete, hidden. Returns the field's settings and unit.",
      params: {
        pane: { type: "string", description: "Line graph pane id", required: true },
        signal: { type: "string", description: "Signal in the pane", required: true },
        filter: { type: "string", description: "Derivative or integral", enum: ["none", "differentiate", "integrate"] },
        line: { type: "string", description: "Line style", enum: ["stepped", "smooth", "points"] },
        size: { type: "string", description: "Line thickness", enum: ["normal", "bold", "verybold"] },
        discrete: { type: "string", description: "Discrete style", enum: ["stripes", "graph", "samples", "alerts"] },
        axis: { type: "string", description: "Axis", enum: ["left", "right", "discrete"] },
        hidden: { type: "boolean", description: "Hide (true) or show" },
      },
      run: (a) => {
        const log = h.need();
        const pane = paneOf(a.pane, "graph");
        const sig = signalIn(pane, log, String(a.signal), h);
        const patch: Partial<PaneSignal> = {};
        if (a.filter !== undefined) patch.filter = a.filter === "none" ? undefined : (a.filter as PaneSignal["filter"]);
        if (a.line !== undefined) patch.line = a.line === "stepped" ? undefined : (a.line as PaneSignal["line"]);
        if (a.size !== undefined) patch.size = a.size === "normal" ? undefined : (a.size as PaneSignal["size"]);
        if (a.discrete !== undefined) patch.discrete = a.discrete === "stripes" ? undefined : (a.discrete as PaneSignal["discrete"]);
        if (a.discrete === "alerts" && !alertGroup(log, sig.id)) throw new Error(`${sig.id} is not a WPILib alerts group (errors/warnings/infos string arrays). Groups: ${alertGroups(log).join(", ") || "none"}.`);
        if (a.axis !== undefined) patch.axis = a.axis as PaneSignal["axis"];
        if (a.discrete !== undefined) patch.axis = "discrete";
        if (a.hidden !== undefined) patch.hidden = !!a.hidden;
        st().updatePane(pane.id, (p) => ({ ...p, signals: p.signals.map((s) => (s === sig || s.id === sig.id ? { ...s, ...patch } : s)) }));
        const now = paneOf(pane.id).signals.find((s) => s.id === sig.id)!;
        const m = buildModel(paneOf(pane.id), log);
        const f = m.byId.get(sig.id);
        return { ...now, unit: f?.unit ? unitSymbol(f.unit) : null };
      },
    },
    {
      name: "studio.reorder_signals",
      description: "Puts a pane's signals (graph legend, table columns, statistics fields) in a new order: the named ones first, in that order; the rest keep theirs after.",
      params: { pane: { type: "string", description: "Pane id", required: true }, signals: { type: "array", description: "Signal names in the new order", required: true } },
      run: (a) => {
        const log = h.need();
        const pane = paneOf(a.pane);
        let signals = pane.signals;
        (a.signals as string[]).forEach((name, i) => {
          const sig = signalIn({ ...pane, signals }, log, name, h);
          signals = moveSignal(signals, signals.indexOf(sig), i);
        });
        st().updatePane(pane.id, (p) => ({ ...p, signals }));
        return signals.map((s) => s.id);
      },
    },
    {
      name: "studio.clear_pane",
      description: "Removes every signal from a pane (or only those on one line graph axis).",
      params: { pane: { type: "string", description: "Pane id", required: true }, axis: { type: "string", description: "Only this graph axis", enum: ["left", "right", "discrete"] } },
      run: (a) => {
        const pane = paneOf(a.pane);
        st().updatePane(pane.id, (p) => ({ ...p, signals: a.axis ? p.signals.filter((s) => (s.axis ?? "left") !== a.axis) : [] }));
      },
    },
    {
      name: "studio.units",
      description: "The unit Studio found for each numeric signal (from a struct type, the entry's \"unit\" metadata, or a name suffix like VelocityRadPerSec), with the units it converts to.",
      params: { signals: { type: "array", description: "Signal names", required: true } },
      run: (a) => {
        const log = h.need();
        return Object.fromEntries(
          (a.signals as string[]).map((n) => {
            const id = h.resolveSignal(log, n);
            const unit = signalUnit(log, id);
            return [n, unit ? { unit, symbol: unitSymbol(unit), type: GROUP_BY_UNIT[unit], convertsTo: unitsOfGroup(GROUP_BY_UNIT[unit]) } : null];
          }),
        );
      },
    },
    {
      name: "studio.statistics",
      description: `AdvantageScope's statistics of numeric signals, sampled once per robot cycle: count, min, max, mean, median, mode, geometric/harmonic/quadratic mean, standard deviation, median absolute deviation, interquartile range, skewness, percentiles. range: ${TIME_RANGES.join(", ")} (default full). reference: a setpoint signal; error: relative (signal − reference) or absolute.`,
      params: {
        signals: { type: "array", description: "Signal names", required: true },
        range: { type: "string", description: "Time range", enum: TIME_RANGES },
        reference: { type: "string", description: "Reference (setpoint) signal" },
        error: { type: "string", description: "relative or absolute (with reference)", enum: ["relative", "absolute"] },
      },
      run: (a) => {
        const log = h.need();
        const s = st();
        const range = (TIME_RANGES.includes(a.range as TimeRange) ? a.range : "full") as TimeRange;
        const times = sampleTimes(log, range, s.range, s.selection);
        const ref = typeof a.reference === "string" ? log.numbers(h.resolveSignal(log, a.reference)) : null;
        if (a.reference && !ref) throw new Error(`${a.reference} is not numeric.`);
        return Object.fromEntries(
          (a.signals as string[]).map((n) => {
            const series = log.numbers(h.resolveSignal(log, n));
            if (!series) return [n, "not numeric"];
            const m = measures(sortedSamples(series, times, ref, ref ? (a.error === "absolute" ? "absoluteError" : "relativeError") : undefined));
            return [n, Object.fromEntries(Object.entries(m).map(([k, v]) => [k, round(v)]))];
          }),
        );
      },
    },
    {
      name: "studio.configure_stats",
      description: `Sets up a Statistics pane: range (${TIME_RANGES.join(", ")}), histogram min/max/step (null for automatic), and field roles: fields [{signal, role: independent|reference|relativeError|absoluteError, reference: signal}].`,
      params: {
        pane: { type: "string", description: "Statistics pane id", required: true },
        range: { type: "string", description: "Time range", enum: TIME_RANGES },
        histMin: { type: "number", description: "Histogram min (null: auto)" },
        histMax: { type: "number", description: "Histogram max (null: auto)" },
        histStep: { type: "number", description: "Histogram bin size (null: auto)" },
        fields: { type: "array", description: "[{signal, role, reference}]" },
      },
      run: (a) => {
        const log = h.need();
        const pane = paneOf(a.pane, "stats");
        const options = { ...(pane.options ?? {}) };
        if (a.range !== undefined) options.statsRange = String(a.range);
        for (const k of ["histMin", "histMax", "histStep"] as const) {
          if (a[k] === null) delete options[k];
          else if (typeof a[k] === "number") options[k] = a[k] as number;
        }
        let signals = pane.signals;
        for (const f of (a.fields as { signal: string; role?: string; reference?: string }[] | undefined) ?? []) {
          const sig = signalIn({ ...pane, signals }, log, f.signal, h);
          const ref = f.reference ? signalIn({ ...pane, signals }, log, f.reference, h).id : undefined;
          if ((f.role === "relativeError" || f.role === "absoluteError") && !ref) throw new Error(`${f.signal}: give reference for ${f.role}.`);
          const patch: Partial<PaneSignal> = f.role === "reference" ? { stat: "reference", ref: undefined } : f.role === "relativeError" || f.role === "absoluteError" ? { stat: f.role, ref } : { stat: undefined, ref: undefined };
          signals = signals.map((s) => (s === sig ? { ...s, ...patch } : s));
          if (ref) signals = signals.map((s) => (s.id === ref ? { ...s, stat: "reference", ref: undefined } : s));
        }
        st().updatePane(pane.id, (p) => ({ ...p, options, signals }));
        const now = paneOf(pane.id);
        return { options: now.options, fields: now.signals.map((s) => ({ signal: s.id, role: s.stat ?? "independent", ...(s.ref ? { reference: s.ref } : {}) })) };
      },
    },
    {
      name: "studio.table",
      description: "A Table pane's rows (a row when any value changes, as AdvantageScope; allSamples: true for every sample), optionally jumping the cursor to a time first. Returns up to limit rows from `from` (seconds from log start, default the cursor).",
      params: {
        pane: { type: "string", description: "Table pane id (default the first table)" },
        jump: { type: "number", description: "Move the cursor to this time (seconds from log start)" },
        allSamples: { type: "boolean", description: "Show rows where nothing changed too" },
        from: { type: "number", description: "First row time" },
        limit: { type: "number", description: "Rows (default 50)" },
      },
      run: (a) => {
        const log = h.need();
        const pane = paneOf(a.pane, "table");
        if (typeof a.allSamples === "boolean") st().updatePane(pane.id, (p) => ({ ...p, options: { ...p.options, tableAllSamples: a.allSamples as boolean } }));
        if (typeof a.jump === "number") st().seek(log.start + a.jump);
        const sigs = paneOf(pane.id).signals.filter((s) => !s.hidden);
        const all = new Set<number>();
        for (const s of sigs) for (const t of a.allSamples ? log.times(s.id.split("#")[0]) : changeTimes(log, s.id)) all.add(t);
        const times = [...all].sort((x, y) => x - y);
        const from = typeof a.from === "number" ? log.start + a.from : st().time;
        let start = times.findIndex((t) => t >= from - 1e-9);
        if (start < 0) start = times.length;
        return {
          cursor: rel(st().time, log),
          totalRows: times.length,
          rows: times.slice(start, start + Number(a.limit ?? 50)).map((t) => ({ time: rel(t, log), ...Object.fromEntries(sigs.map((s) => [s.id, log.valueAt(s.id, t) ?? null])) })),
        };
      },
    },
    {
      name: "studio.console",
      description: "A Console pane's lines (ANSI escapes removed): sets its filter (text to match; start with ! to exclude) and errors-and-warnings switch, and returns up to limit lines around the cursor, or the whole file text (text: true) as Save writes it.",
      params: {
        pane: { type: "string", description: "Console pane id (default the first console)" },
        filter: { type: "string", description: "Filter text (\"\" clears; !text excludes)" },
        problemsOnly: { type: "boolean", description: "Only errors and warnings" },
        limit: { type: "number", description: "Lines (default 100)" },
        text: { type: "boolean", description: "Return the saved text file instead" },
      },
      run: (a) => {
        const log = h.need();
        let pane: Pane | null = null;
        try {
          pane = paneOf(a.pane, "console");
        } catch (e) {
          if (a.pane) throw e;
        }
        if (pane && (typeof a.filter === "string" || typeof a.problemsOnly === "boolean"))
          st().updatePane(pane.id, (p) => ({ ...p, options: { ...p.options, ...(typeof a.filter === "string" ? { consoleFilter: a.filter } : {}), ...(typeof a.problemsOnly === "boolean" ? { consoleProblems: a.problemsOnly } : {}) } }));
        const now = pane ? paneOf(pane.id) : null;
        const sources = now?.signals.length ? now.signals.filter((s) => !s.hidden).map((s) => s.id) : defaultConsoleSources(log);
        const filter = typeof a.filter === "string" ? a.filter : typeof now?.options?.consoleFilter === "string" ? now.options.consoleFilter : "";
        const problems = typeof a.problemsOnly === "boolean" ? a.problemsOnly : now?.options?.consoleProblems === true;
        const lines = filterLines(consoleLines(log, sources), filter, problems);
        if (a.text) return consoleText(log, lines);
        const limit = Number(a.limit ?? 100);
        let cursor = lines.findIndex((l) => l.t > st().time);
        if (cursor < 0) cursor = lines.length;
        const start = Math.max(0, cursor - Math.floor(limit / 2));
        return { total: lines.length, lines: lines.slice(start, start + limit).map((l) => ({ time: rel(l.t, log), shown: formatLogTime(l.t, log, 3), level: l.level, text: l.text, source: l.source })) };
      },
    },
    {
      name: "studio.alerts",
      description: "WPILib persistent alerts in the log (errors/warnings/infos string-array groups): each alert's text, level, and when it was raised and cleared (seconds from log start; cleared null if still active at the end).",
      params: { group: { type: "string", description: "Alerts group (default every group)" } },
      run: (a) => {
        const log = h.need();
        const groups = typeof a.group === "string" ? [alertGroup(log, h.resolveSignal(log, a.group)) ?? a.group] : alertGroups(log);
        return Object.fromEntries(groups.map((g) => [g, alertSpans(log, g).map((x) => ({ level: x.level, text: x.text, raised: rel(x.start, log), cleared: Number.isFinite(x.end) ? rel(x.end, log) : null }))]));
      },
    },
  ];
}

/** An axis's fitted range now, for locking a pane that is not on screen. */
function currentRange(pane: Pane, side: Side): [number, number] {
  const log = st().log;
  const m = buildModel(pane, log);
  const ax = side === "left" ? m.left : m.right;
  let lo = Infinity,
    hi = -Infinity;
  const [t0, t1] = st().range;
  for (const f of ax.fields) {
    if (!f.series) continue;
    for (let i = 0; i < f.series.t.length; i++) {
      if (f.series.t[i] < t0 || f.series.t[i] > t1) continue;
      const v = f.series.v[i] * f.scale + f.offset;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  if (!Number.isFinite(lo)) return [-1, 1];
  const margin = Math.max(1e-9, (hi - lo) * 0.06);
  return [lo - margin, hi + margin];
}
