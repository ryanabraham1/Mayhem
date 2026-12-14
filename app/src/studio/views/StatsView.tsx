import { useMemo } from "react";
import type { Pane } from "../core/layout.ts";
import { formatValue, rangeStats } from "../core/source.ts";
import { useStudio } from "../store";
import { SignalChips, shortName } from "./SignalChips";
import { niceTicks, formatTick, useCanvas } from "./canvas";

const BINS = 40;

/** Distribution and summary of numeric signals over the selected span (or the visible range). */
export function StatsView({ pane }: { pane: Pane }) {
  const log = useStudio((s) => s.log);
  const selection = useStudio((s) => s.selection);
  const range = useStudio((s) => s.range);
  const span = selection ?? range;
  const numeric = pane.signals.filter((s) => !s.hidden && log?.numbers(s.id));
  const stats = useMemo(() => numeric.map((s) => ({ sig: s, st: log ? rangeStats(log.numbers(s.id)!, span[0], span[1]) : null })), [log, span[0], span[1], numeric.map((s) => s.id + s.color).join("|")]);
  const hist = useMemo(() => {
    let lo = Infinity,
      hi = -Infinity;
    for (const { st } of stats)
      if (st) {
        lo = Math.min(lo, st.min);
        hi = Math.max(hi, st.max);
      }
    if (!Number.isFinite(lo)) return null;
    if (hi - lo < 1e-9) hi = lo + 1;
    const bins = stats.map(({ sig }) => {
      const counts = new Float64Array(BINS);
      const data = log!.numbers(sig.id)!;
      for (let i = 0; i < data.t.length; i++) {
        if (data.t[i] < span[0]) continue;
        if (data.t[i] > span[1]) break;
        const v = data.v[i];
        if (!Number.isFinite(v)) continue;
        counts[Math.min(BINS - 1, Math.floor(((v - lo) / (hi - lo)) * BINS))]++;
      }
      return { color: sig.color ?? "#888", counts };
    });
    return { lo, hi, bins };
  }, [stats]);

  const { ref } = useCanvas(
    (ctx, w, h, theme) => {
      if (!hist) return;
      const left = 44,
        bottom = h - 22,
        top = 8,
        right = w - 10;
      let max = 0;
      for (const b of hist.bins) for (const c of b.counts) max = Math.max(max, c);
      if (!max) return;
      ctx.font = `11px ${theme.mono}`;
      ctx.fillStyle = theme.muted;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const v of niceTicks(hist.lo, hist.hi, Math.floor((right - left) / 80))) {
        const x = left + ((v - hist.lo) / (hist.hi - hist.lo)) * (right - left);
        ctx.fillText(formatTick(v, hist.hi - hist.lo), x, h - 10);
      }
      ctx.strokeStyle = theme.grid;
      ctx.beginPath();
      ctx.moveTo(left, bottom + 0.5);
      ctx.lineTo(right, bottom + 0.5);
      ctx.stroke();
      const bw = (right - left) / BINS;
      hist.bins.forEach((b, k) => {
        ctx.fillStyle = b.color;
        ctx.globalAlpha = hist.bins.length > 1 ? 0.55 : 0.85;
        for (let i = 0; i < BINS; i++) {
          const bh = (b.counts[i] / max) * (bottom - top);
          const inner = bw / hist.bins.length;
          ctx.fillRect(left + i * bw + k * inner + 1, bottom - bh, Math.max(1, inner - 1), bh);
        }
      });
      ctx.globalAlpha = 1;
    },
    () => [],
    [hist],
  );

  return (
    <div className="st-graph">
      <SignalChips pane={pane} compact />
      <div className="st-stats">
        <div className="st-stats-plot">
          <canvas ref={ref} className="st-canvas" aria-label="Histogram" />
        </div>
        <table className="st-stats-table" aria-label="Statistics">
          <thead>
            <tr>
              <th>{selection ? "Selection" : "Visible range"}</th>
              <th>Min</th>
              <th>Max</th>
              <th>Mean</th>
              <th>σ</th>
              <th>Samples</th>
            </tr>
          </thead>
          <tbody>
            {stats.map(({ sig, st }) => (
              <tr key={sig.id}>
                <td>
                  <i style={{ background: sig.color }} />
                  {shortName(sig.id)}
                </td>
                <td>{st ? formatValue(st.min, 3) : "–"}</td>
                <td>{st ? formatValue(st.max, 3) : "–"}</td>
                <td>{st ? formatValue(st.integralMean, 3) : "–"}</td>
                <td>{st ? formatValue(st.stdev, 3) : "–"}</td>
                <td>{st ? st.count.toLocaleString() : "0"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!pane.signals.length && <div className="st-empty-hint">Drag numeric signals here; drag across a graph to pick the span</div>}
    </div>
  );
}
