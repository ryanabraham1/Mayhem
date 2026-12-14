import { useMemo, useRef, useState } from "react";
import { decimate, rangeStats, formatValue, type LogData } from "../core/source.ts";
import type { Pane, PaneSignal } from "../core/layout.ts";
import { matchPeriods } from "../core/match.ts";
import { useStudio } from "../store";
import { formatTick, formatTime, niceTicks, useCanvas, type Theme } from "./canvas";
import { SignalChips } from "./SignalChips";

const PAD = { top: 8, right: 52, bottom: 22, left: 52 };
const STRIP = 16;

interface Layout {
  plotTop: number;
  plotBottom: number;
  left: number;
  right: number;
  discrete: PaneSignal[];
}

function layoutOf(pane: Pane, w: number, h: number, log: LogData | null): Layout {
  const visible = pane.signals.filter((s) => !s.hidden);
  const discrete = visible.filter((s) => s.axis === "discrete" || (log && !isNumeric(log, s.id)));
  const hasRight = visible.some((s) => s.axis === "right");
  const stripHeight = discrete.length * (STRIP + 2);
  return {
    plotTop: PAD.top,
    plotBottom: Math.max(PAD.top + 20, h - PAD.bottom - stripHeight),
    left: PAD.left,
    right: w - (hasRight ? PAD.right : 12),
    discrete,
  };
}

function isNumeric(log: LogData, id: string) {
  const s = log.signal(id);
  return !!s && (s.kind === "number" || s.kind === "boolean");
}

const modeColor = (mode: string, theme: Theme) => (mode === "auto" ? theme.green : mode === "test" ? theme.amber : theme.accent);

export function LineGraph({ pane }: { pane: Pane }) {
  const log = useStudio((s) => s.log);
  const periods = useMemo(() => (log ? matchPeriods(log) : []), [log]);
  const drag = useRef<{ x0: number; t0: number; mode: "select" | "pan"; range: [number, number]; moved: boolean } | null>(null);
  const [selStats, setSelStats] = useState(0);

  const { ref: canvas } = useCanvas(
    (ctx, w, h, theme) => {
      const s = useStudio.getState();
      const L = layoutOf(pane, w, h, s.log);
      const [t0, t1] = s.range;
      const x = (t: number) => L.left + ((t - t0) / (t1 - t0)) * (L.right - L.left);
      ctx.font = `11px ${theme.mono}`;
      ctx.textBaseline = "middle";
      // Enabled periods behind everything.
      for (const p of periods) {
        const a = Math.max(L.left, x(p.start)),
          b = Math.min(L.right, x(p.end));
        if (b <= a) continue;
        ctx.globalAlpha = 0.07;
        ctx.fillStyle = modeColor(p.mode, theme);
        ctx.fillRect(a, L.plotTop, b - a, L.plotBottom - L.plotTop);
        ctx.globalAlpha = 1;
      }
      // Time grid.
      const tTicks = niceTicks(t0, t1, Math.max(2, Math.floor((L.right - L.left) / 90)));
      ctx.strokeStyle = theme.grid;
      ctx.lineWidth = 1;
      ctx.fillStyle = theme.muted;
      ctx.textAlign = "center";
      for (const t of tTicks) {
        const px = Math.round(x(t)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(px, L.plotTop);
        ctx.lineTo(px, L.plotBottom);
        ctx.stroke();
        ctx.fillText(formatTime(t - (s.log?.start ?? 0), t1 - t0 < 2 ? 3 : t1 - t0 < 30 ? 2 : 1), px, h - PAD.bottom / 2);
      }
      if (!s.log) return;
      const buckets = Math.max(1, Math.floor(L.right - L.left));
      // Numeric axes.
      const numeric = pane.signals.filter((sig) => !sig.hidden && !L.discrete.includes(sig));
      for (const side of ["left", "right"] as const) {
        const sigs = numeric.filter((sig) => (sig.axis ?? "left") === side);
        if (!sigs.length) continue;
        const series = sigs.map((sig) => ({ sig, data: s.log!.numbers(sig.id) }));
        let lo = Infinity,
          hi = -Infinity;
        const drawn = series.map(({ sig, data }) => {
          const d = data ? decimate(data, t0, t1, buckets) : { points: [], before: NaN };
          if (Number.isFinite(d.before)) {
            lo = Math.min(lo, d.before);
            hi = Math.max(hi, d.before);
          }
          for (const p of d.points)
            if (Number.isFinite(p.min)) {
              if (p.min < lo) lo = p.min;
              if (p.max > hi) hi = p.max;
            }
          return { sig, d };
        });
        if (!Number.isFinite(lo)) continue;
        if (hi - lo < 1e-9) {
          lo -= 1;
          hi += 1;
        }
        const margin = (hi - lo) * 0.06;
        lo -= margin;
        hi += margin;
        const y = (v: number) => L.plotBottom - ((v - lo) / (hi - lo)) * (L.plotBottom - L.plotTop);
        const ticks = niceTicks(lo, hi, Math.max(2, Math.floor((L.plotBottom - L.plotTop) / 40)));
        ctx.textAlign = side === "left" ? "right" : "left";
        for (const v of ticks) {
          const py = Math.round(y(v)) + 0.5;
          if (side === "left") {
            ctx.strokeStyle = theme.grid;
            ctx.beginPath();
            ctx.moveTo(L.left, py);
            ctx.lineTo(L.right, py);
            ctx.stroke();
          }
          ctx.fillStyle = theme.muted;
          ctx.fillText(formatTick(v, hi - lo), side === "left" ? L.left - 6 : L.right + 6, py);
        }
        ctx.save();
        ctx.beginPath();
        ctx.rect(L.left, L.plotTop, L.right - L.left, L.plotBottom - L.plotTop);
        ctx.clip();
        for (const { sig, d } of drawn) {
          ctx.strokeStyle = sig.color ?? theme.accent;
          ctx.lineWidth = 1.5;
          ctx.lineJoin = "round";
          ctx.beginPath();
          // Values hold until the next sample, so the line steps: across at the old value, then to the new one.
          let prevY = Number.isFinite(d.before) && d.points.length ? y(d.before) : NaN;
          if (Number.isFinite(prevY)) ctx.moveTo(L.left, prevY);
          for (const p of d.points) {
            if (!Number.isFinite(p.first)) {
              prevY = NaN;
              continue;
            }
            const px = x(p.x);
            if (Number.isFinite(prevY)) ctx.lineTo(px, prevY);
            else ctx.moveTo(px, y(p.first));
            ctx.lineTo(px, y(p.first));
            if (p.min !== p.max) {
              ctx.lineTo(px, y(p.min));
              ctx.lineTo(px, y(p.max));
            }
            prevY = y(p.last);
            ctx.lineTo(px, prevY);
          }
          ctx.stroke();
        }
        ctx.restore();
      }
      // Discrete strips: booleans and text, one row each.
      L.discrete.forEach((sig, row) => {
        const top = L.plotBottom + 4 + row * (STRIP + 2);
        const texts = s.log!.texts(sig.id);
        if (!texts) return;
        const { t, v } = texts;
        let i = 0;
        while (i < t.length && t[i] < t0) i++;
        const startIndex = Math.max(0, i - 1);
        ctx.save();
        ctx.beginPath();
        ctx.rect(L.left, top, L.right - L.left, STRIP);
        ctx.clip();
        let shade = 0;
        for (let k = startIndex; k < t.length && t[k] <= t1; k++) {
          // Merge runs of the same value.
          let next = k + 1;
          while (next < t.length && v[next] === v[k]) next++;
          const a = x(t[k]),
            b = next < t.length ? x(t[next]) : L.right;
          const isFalse = v[k] === "false" || v[k] === "";
          ctx.globalAlpha = isFalse ? 0.12 : shade++ % 2 ? 0.55 : 0.8;
          ctx.fillStyle = sig.color ?? theme.accent;
          ctx.fillRect(a, top, Math.max(1, b - a), STRIP);
          ctx.globalAlpha = 1;
          if (b - a > 30 && !isFalse && v[k] !== "true") {
            ctx.fillStyle = theme.panel;
            ctx.textAlign = "left";
            ctx.fillText(v[k].slice(0, Math.floor((b - a - 6) / 6.6)), Math.max(a, L.left) + 4, top + STRIP / 2);
          }
          k = next - 1;
        }
        ctx.restore();
      });
      // Selection.
      if (s.selection) {
        const a = x(s.selection[0]),
          b = x(s.selection[1]);
        ctx.fillStyle = theme.accent;
        ctx.globalAlpha = 0.1;
        ctx.fillRect(a, L.plotTop, b - a, h - PAD.bottom - L.plotTop);
        ctx.globalAlpha = 0.6;
        ctx.fillRect(a, L.plotTop, 1, h - PAD.bottom - L.plotTop);
        ctx.fillRect(b, L.plotTop, 1, h - PAD.bottom - L.plotTop);
        ctx.globalAlpha = 1;
      }
      // Bookmarks.
      for (const b of s.bookmarks) {
        const px = x(b.t);
        if (px < L.left || px > L.right) continue;
        ctx.fillStyle = theme.amber;
        ctx.fillRect(px - 0.5, L.plotTop, 1, h - PAD.bottom - L.plotTop);
      }
      // Hover and cursor.
      if (s.hover !== null) {
        const px = Math.round(x(s.hover)) + 0.5;
        ctx.strokeStyle = theme.faint;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(px, L.plotTop);
        ctx.lineTo(px, h - PAD.bottom);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const cx = Math.round(x(s.time)) + 0.5;
      if (cx >= L.left && cx <= L.right) {
        ctx.strokeStyle = theme.text;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(cx, L.plotTop);
        ctx.lineTo(cx, h - PAD.bottom);
        ctx.stroke();
      }
    },
    (s) => [s.log, s.range, s.time, s.hover, s.selection, s.bookmarks],
    [pane, periods],
  );

  const timeAt = (clientX: number) => {
    const el = canvas.current!;
    const rect = el.getBoundingClientRect();
    const s = useStudio.getState();
    const L = layoutOf(pane, rect.width, rect.height, s.log);
    const [t0, t1] = s.range;
    return t0 + ((clientX - rect.left - L.left) / (L.right - L.left)) * (t1 - t0);
  };

  const onWheel = (e: React.WheelEvent) => {
    const s = useStudio.getState();
    if (!s.log) return;
    const [t0, t1] = s.range;
    const span = t1 - t0;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) {
      const d = ((e.shiftKey ? e.deltaY : e.deltaX) / (canvas.current?.clientWidth || 1)) * span;
      s.setRange(t0 + d, t1 + d);
      return;
    }
    const factor = Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0025));
    const at = timeAt(e.clientX);
    s.setRange(at - (at - t0) * factor, at + (t1 - at) * factor);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button === 2) return;
    const s = useStudio.getState();
    if (!s.log) return;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    drag.current = { x0: e.clientX, t0: timeAt(e.clientX), mode: e.button === 1 || e.altKey ? "pan" : "select", range: s.range, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const s = useStudio.getState();
    if (!s.log) return;
    const t = timeAt(e.clientX);
    s.setHover(t);
    const d = drag.current;
    if (!d) return;
    if (Math.abs(e.clientX - d.x0) > 3) d.moved = true;
    if (!d.moved) return;
    if (d.mode === "pan") {
      const rect = canvas.current!.getBoundingClientRect();
      const dt = ((e.clientX - d.x0) / Math.max(1, rect.width - PAD.left - PAD.right)) * (d.range[1] - d.range[0]);
      s.setRange(d.range[0] - dt, d.range[1] - dt);
    } else {
      s.setSelection([d.t0, t]);
      setSelStats((n) => n + 1);
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (!d.moved) {
      const s = useStudio.getState();
      s.seek(timeAt(e.clientX));
      if (s.selection) s.setSelection(null);
    }
  };

  const selection = useStudio((s) => s.selection);
  const summary = useMemo(() => {
    if (!selection || !log) return null;
    return pane.signals
      .filter((sig) => !sig.hidden && isNumeric(log, sig.id))
      .slice(0, 4)
      .map((sig) => {
        const data = log.numbers(sig.id);
        const st = data ? rangeStats(data, selection[0], selection[1]) : null;
        return { sig, st };
      });
    // selStats re-runs it while dragging.
  }, [selection, log, pane.signals, selStats]);

  return (
    <div className="st-graph">
      <SignalChips pane={pane} />
      <div className="st-graph-plot">
        <canvas
          ref={canvas}
          className="st-canvas"
          aria-label={`${pane.title ?? "Line graph"} plot`}
          onWheel={onWheel}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={() => useStudio.getState().setHover(null)}
          onDoubleClick={() => useStudio.getState().zoomAll()}
        />
        {!pane.signals.length && <div className="st-empty-hint">Drag signals here, or double-click one in the list</div>}
        {selection && summary && (
          <div className="st-selection-card" role="status" aria-label="Selection">
            <strong>Δt {formatTime(selection[1] - selection[0], 3)}</strong>
            {summary.map(({ sig, st }) =>
              st ? (
                <span key={sig.id}>
                  <i style={{ background: sig.color }} />
                  Δ {formatValue(st.last - st.first, 3)} · avg {formatValue(st.integralMean, 3)} · {formatValue(st.min, 3)}…{formatValue(st.max, 3)}
                </span>
              ) : null,
            )}
          </div>
        )}
      </div>
    </div>
  );
}

