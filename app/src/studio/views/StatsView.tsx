import { useDeferredValue, useMemo } from "react";
import type { Pane, PaneSignal } from "../core/layout.ts";
import { formatValue, type LogData } from "../core/source.ts";
import { signalUnit, unitLabel } from "../core/graphData.ts";
import { MEASURE_GROUPS, TIME_RANGES, loggedTimes, rangeSpans, TIME_RANGE_LABEL, autoBins, histogram, measures, sampleTimes, sortedSamples, type Measures, type TimeRange } from "../core/statistics.ts";
import type { MenuItem } from "../Menu";
import { useStudio } from "../store";
import { SignalChips, shortName } from "./SignalChips";
import { niceTicks, formatTick, useCanvas } from "./canvas";

interface Column {
  sig: PaneSignal;
  title: string;
  unit: string;
  sorted: Float64Array;
  m: Measures;
}

const statPrefix = (sig: PaneSignal) => (sig.samples === "logged" ? "Per value · " : "") + (sig.stat === "reference" ? "Reference · " : sig.stat === "relativeError" ? "Error · " : sig.stat === "absoluteError" ? "|Error| · " : "");

/** The analyzed columns: independent fields, and each error field against its reference (as AdvantageScope:
 * a reference itself is not analyzed, only the errors against it). */
function columnsOf(pane: Pane, log: LogData, times: Float64Array, spans: [number, number][]): Column[] {
  const out: Column[] = [];
  for (const sig of pane.signals) {
    if (sig.hidden || sig.stat === "reference") continue;
    const series = log.numbers(sig.id);
    if (!series) continue;
    const errorMode = sig.stat === "relativeError" || sig.stat === "absoluteError" ? sig.stat : undefined;
    const ref = errorMode && sig.ref ? log.numbers(sig.ref) : null;
    const sorted = sortedSamples(series, sig.samples === "logged" ? loggedTimes(series, spans) : times, ref, ref ? errorMode : undefined);
    const unit = unitLabel(signalUnit(log, sig.id));
    const title = ref && sig.ref ? (errorMode === "absoluteError" ? `|${shortName(sig.id)} − ${shortName(sig.ref)}|` : `${shortName(sig.id)} − ${shortName(sig.ref)}`) : shortName(sig.id);
    out.push({ sig, title, unit, sorted, m: measures(sorted) });
  }
  return out;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** Distribution and summary measures of numeric signals over a chosen part of the log. */
export function StatsView({ pane }: { pane: Pane }) {
  const log = useStudio((s) => s.log);
  const selection = useStudio((s) => s.selection);
  const visible = useDeferredValue(useStudio((s) => s.range));
  const o = pane.options ?? {};
  const range: TimeRange = TIME_RANGES.includes(o.statsRange as TimeRange) ? (o.statsRange as TimeRange) : selection ? "selection" : "visible";
  const setOptions = (patch: Record<string, string | number | undefined>) =>
    useStudio.getState().updatePane(pane.id, (p) => {
      const next = { ...(p.options ?? {}) };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete next[k];
        else next[k] = v;
      }
      return { ...p, options: next };
    });
  const dependsOnView = range === "visible" || range === "selection";
  const times = useMemo(() => (log ? sampleTimes(log, range, visible, selection) : new Float64Array()), [log, range, dependsOnView ? visible : null, range === "selection" ? selection : null]);
  const signalsKey = pane.signals.map((s) => `${s.id}|${s.hidden}|${s.stat}|${s.ref}|${s.samples}|${s.color}`).join(";");
  const columns = useMemo(() => (log ? columnsOf(pane, log, times, rangeSpans(log, range, visible, selection)) : []), [log, times, signalsKey]);

  const bins = useMemo(() => {
    let lo = Infinity,
      hi = -Infinity;
    for (const c of columns)
      if (c.sorted.length) {
        lo = Math.min(lo, c.sorted[0]);
        hi = Math.max(hi, c.sorted[c.sorted.length - 1]);
      }
    const auto = autoBins(lo, hi);
    const min = num(o.histMin) ?? auto.min;
    const max = num(o.histMax) ?? auto.max;
    const step = num(o.histStep) && (o.histStep as number) > 0 ? (o.histStep as number) : auto.step;
    const ok = max > min;
    return { min, max: ok ? max : min + step, step, auto, counts: columns.map((c) => ({ color: c.sig.color ?? "#888", counts: histogram(c.sorted, min, ok ? max : min + step, step) })) };
  }, [columns, o.histMin, o.histMax, o.histStep]);

  const { ref } = useCanvas(
    (ctx, w, h, theme) => {
      if (!columns.length) return;
      const left = 44,
        bottom = h - 22,
        top = 10,
        right = w - 12;
      let max = 0;
      for (const b of bins.counts) for (let i = 0; i < b.counts.length; i++) if (b.counts[i] > max) max = b.counts[i];
      ctx.font = `11px ${theme.mono}`;
      ctx.textBaseline = "middle";
      // Count axis.
      ctx.textAlign = "right";
      ctx.fillStyle = theme.muted;
      ctx.strokeStyle = theme.grid;
      ctx.lineWidth = 1;
      if (max)
        for (const v of niceTicks(0, max, Math.max(2, Math.floor((bottom - top) / 36))).filter(Number.isInteger)) {
          const y = Math.round(bottom - (v / max) * (bottom - top)) + 0.5;
          ctx.beginPath();
          ctx.moveTo(left, y);
          ctx.lineTo(right, y);
          ctx.stroke();
          ctx.fillText(String(v), left - 6, y);
        }
      ctx.textAlign = "center";
      const span = bins.max - bins.min;
      for (const v of niceTicks(bins.min, bins.max, Math.max(2, Math.floor((right - left) / 80)))) {
        const x = left + ((v - bins.min) / span) * (right - left);
        ctx.fillText(formatTick(v, span), x, h - 10);
      }
      ctx.strokeStyle = theme.border;
      ctx.beginPath();
      ctx.moveTo(left, bottom + 0.5);
      ctx.lineTo(right, bottom + 0.5);
      ctx.stroke();
      if (!max) return;
      const n = bins.counts[0]?.counts.length ?? 0;
      const bw = (right - left) / Math.max(1, n);
      bins.counts.forEach((b, k) => {
        ctx.fillStyle = b.color;
        ctx.globalAlpha = bins.counts.length > 1 ? 0.6 : 0.85;
        const inner = bw / bins.counts.length;
        for (let i = 0; i < n; i++) {
          if (!b.counts[i]) continue;
          const bh = (b.counts[i] / max) * (bottom - top);
          ctx.fillRect(left + i * bw + k * inner + (bw > 4 ? 0.5 : 0), bottom - bh, Math.max(1, inner - (bw > 4 ? 1 : 0)), bh);
        }
      });
      ctx.globalAlpha = 1;
    },
    () => [],
    [bins, columns],
  );

  const references = pane.signals.filter((s) => s.stat === "reference");
  const extraMenu = (sig: PaneSignal): MenuItem[] => {
    const set = (patch: Partial<PaneSignal>) => useStudio.getState().updatePane(pane.id, (p) => ({ ...p, signals: p.signals.map((x) => (x.id === sig.id ? { ...x, ...patch } : x)) }));
    const items: MenuItem[] = [
      { label: "Independent", checked: !sig.stat, run: () => set({ stat: undefined, ref: undefined }) },
      { label: "Reference (setpoint)", checked: sig.stat === "reference", run: () => set({ stat: "reference", ref: undefined }) },
    ];
    for (const r of references.filter((r) => r.id !== sig.id)) {
      items.push({ label: `Error vs ${shortName(r.id)}`, checked: sig.stat === "relativeError" && sig.ref === r.id, run: () => set({ stat: "relativeError", ref: r.id }) });
      items.push({ label: `Absolute error vs ${shortName(r.id)}`, checked: sig.stat === "absoluteError" && sig.ref === r.id, run: () => set({ stat: "absoluteError", ref: r.id }) });
    }
    if (!references.some((r) => r.id !== sig.id)) items.push({ label: "Make another field the reference to measure error", disabled: true, run: () => undefined });
    items.push(
      { separator: true },
      { heading: "Count values" },
      { label: "Weighted by time", radio: true, checked: sig.samples !== "logged", title: "One sample per robot cycle, so a value that lasted longer counts more", run: () => set({ samples: undefined }) },
      { label: "Once per logged value", radio: true, checked: sig.samples === "logged", title: "Each logged value counts once, however long it lasted (event data like shot speeds)", run: () => set({ samples: "logged" }) },
    );
    return items;
  };

  const inputValue = (k: string) => (num(o[k]) !== undefined ? String(o[k]) : "");
  const setNumber = (k: string, text: string) => {
    const v = text.trim() === "" ? undefined : Number(text);
    setOptions({ [k]: v !== undefined && Number.isFinite(v) ? v : undefined });
  };
  const live = useStudio((s) => !!s.live);

  return (
    <div className="st-graph">
      <SignalChips pane={pane} compact display={(sig) => ({ name: statPrefix(sig) })} extraMenu={extraMenu} />
      <div className="st-pane-options st-stats-options">
        <label>
          Time range
          <select aria-label="Time range" value={range} onChange={(e) => setOptions({ statsRange: e.target.value })}>
            {TIME_RANGES.map((r) => (
              <option key={r} value={r} disabled={r === "selection" && !selection}>
                {TIME_RANGE_LABEL[r]}
                {(r === "live10" || r === "live30") && !live ? " of the log" : ""}
              </option>
            ))}
          </select>
        </label>
        <span className="st-stats-hist">
          Histogram
          <input aria-label="Histogram min" type="number" placeholder={formatValue(bins.auto.min, 3)} defaultValue={inputValue("histMin")} key={`min${inputValue("histMin")}`} onBlur={(e) => setNumber("histMin", e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
          to
          <input aria-label="Histogram max" type="number" placeholder={formatValue(bins.auto.max, 3)} defaultValue={inputValue("histMax")} key={`max${inputValue("histMax")}`} onBlur={(e) => setNumber("histMax", e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
          step
          <input aria-label="Histogram step" type="number" min={0} placeholder={formatValue(bins.auto.step, 4)} defaultValue={inputValue("histStep")} key={`step${inputValue("histStep")}`} onBlur={(e) => setNumber("histStep", e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
          {(o.histMin !== undefined || o.histMax !== undefined || o.histStep !== undefined) && (
            <button className="st-link-btn" onClick={() => setOptions({ histMin: undefined, histMax: undefined, histStep: undefined })}>
              Auto
            </button>
          )}
        </span>
        <span className="st-muted">{pane.signals.every((s) => s.samples === "logged") && pane.signals.length ? "Each logged value counted once" : `${times.length.toLocaleString()} samples`}</span>
      </div>
      <div className="st-stats">
        <div className="st-stats-plot">
          <canvas ref={ref} className="st-canvas" aria-label="Histogram" />
        </div>
        {columns.length > 0 && (
          <div className="st-stats-scroll">
            <table className="st-stats-table" aria-label="Statistics">
              <thead>
                <tr>
                  <th>{TIME_RANGE_LABEL[range]}</th>
                  {columns.map((c) => (
                    <th key={c.sig.id} title={c.sig.id}>
                      <i style={{ background: c.sig.color }} />
                      {c.title}
                      {c.unit && <em> {c.unit}</em>}
                    </th>
                  ))}
                </tr>
              </thead>
              {MEASURE_GROUPS.map((g) => (
                <tbody key={g.title}>
                  <tr className="st-stats-group">
                    <th colSpan={columns.length + 1}>{g.title}</th>
                  </tr>
                  {g.rows.map((r) => (
                    <tr key={r.key}>
                      <td title={r.hint}>{r.label}</td>
                      {columns.map((c) => (
                        <td key={c.sig.id}>{r.key === "count" ? c.m.count.toLocaleString() : Number.isFinite(c.m[r.key]) ? formatValue(c.m[r.key], 3) : "–"}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        )}
      </div>
      {!pane.signals.length && <div className="st-empty-hint">Drag numeric signals here. Pick the time range above; right-click a signal to make it a reference and measure error against it.</div>}
    </div>
  );
}
