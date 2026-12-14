import { useCallback, useMemo, useRef, useState } from "react";
import { ChevronDown, Lock } from "lucide-react";
import { rangeStats, formatValue, type LogData } from "../core/source.ts";
import type { Pane, PaneSignal } from "../core/layout.ts";
import { matchPeriods } from "../core/match.ts";
import { alertGroup, signalUnit, unitLabel } from "../core/graphData.ts";
import { unitSymbol } from "../core/units.ts";
import { useStudio } from "../store";
import { openMenu, type MenuItem } from "../Menu";
import { formatTime, niceTicks, useCanvas, type Theme } from "./canvas";
import { displaySeconds, formatLogTime } from "../prefs";
import { SignalChips } from "./SignalChips";
import { AxisEditor, axisMenuItems, type AxisEditorKind } from "./AxisMenu";
import { describeConversion, setAxis, type Side } from "./graphAxis";
import { PAD, buildModel, drawDiscrete, drawNumeric, fieldValueText, filterPrefix, graphLayout, hasAxis, hitAxis, isNumericSignal } from "./graphDraw";

const modeColor = (mode: string, theme: Theme) => (mode === "auto" ? theme.green : mode === "test" ? theme.amber : theme.accent);

interface Drag {
  x0: number;
  y0: number;
  t0: number;
  mode: "select" | "pan" | "axis";
  side?: Side;
  range: [number, number];
  height: number;
  moved: boolean;
}

export function LineGraph({ pane }: { pane: Pane }) {
  const log = useStudio((s) => s.log);
  const periods = useMemo(() => (log ? matchPeriods(log) : []), [log]);
  const model = useMemo(() => buildModel(pane, log), [pane, log]);
  const drag = useRef<Drag | null>(null);
  const [selStats, setSelStats] = useState(0);
  const [editor, setEditor] = useState<{ side: Side; kind: AxisEditorKind } | null>(null);
  const closeEditor = useCallback(() => setEditor(null), []);

  const { ref: canvas } = useCanvas(
    (ctx, w, h, theme) => {
      const s = useStudio.getState();
      const L = graphLayout(model, w, h);
      const [t0, t1] = s.range;
      const x = (t: number) => L.left + ((t - t0) / (t1 - t0)) * (L.right - L.left);
      ctx.font = `11px ${theme.mono}`;
      ctx.textBaseline = "middle";
      // Enabled periods behind everything.
      for (const p of periods) {
        const a = Math.max(L.left, x(p.start)),
          b = Math.min(L.right, x(p.end));
        if (b <= a) continue;
        ctx.globalAlpha = 0.045;
        ctx.fillStyle = modeColor(p.mode, theme);
        ctx.fillRect(a, L.plotTop, b - a, L.plotBottom - L.plotTop);
        ctx.globalAlpha = 1;
      }
      // Time grid.
      // Ticks fall on round numbers of the times shown (from the start of the data, or the log's own clock).
      const tz = s.log ? t0 - displaySeconds(t0, s.log) : 0;
      const tTicks = niceTicks(t0 - tz, t1 - tz, Math.max(2, Math.floor((L.right - L.left) / 90))).map((v) => v + tz);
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
        ctx.fillText(formatLogTime(t, s.log, t1 - t0 < 2 ? 3 : t1 - t0 < 30 ? 2 : 1), px, h - PAD.bottom / 2);
      }
      if (!s.log) return;
      drawNumeric(ctx, model, L, t0, t1, s.log.end, theme);
      drawDiscrete(ctx, model, s.log, L, t0, t1, theme);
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
    [model, periods],
  );

  const layoutNow = () => {
    const rect = canvas.current!.getBoundingClientRect();
    return { rect, L: graphLayout(model, rect.width, rect.height) };
  };
  const timeAt = (clientX: number) => {
    const { rect, L } = layoutNow();
    const [t0, t1] = useStudio.getState().range;
    return t0 + ((clientX - rect.left - L.left) / (L.right - L.left)) * (t1 - t0);
  };
  const axisAt = (e: { clientX: number; clientY: number }) => {
    const { rect, L } = layoutNow();
    return { side: hitAxis(model, L, e.clientX - rect.left, e.clientY - rect.top), L, rect };
  };
  const axisModel = (side: Side) => (side === "left" ? model.left : model.right);
  const lockTo = (side: Side, lo: number, hi: number) => {
    if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo) setAxis(pane.id, side, { locked: [lo, hi] });
  };
  const openAxisMenu = (side: Side, x: number, y: number) =>
    openMenu(x, y, axisMenuItems(pane, side, axisModel(side).units, [...axisModel(side).drawn] as [number, number], (kind) => setEditor({ side, kind })));

  const onWheel = (e: React.WheelEvent) => {
    const s = useStudio.getState();
    if (!s.log) return;
    // Over an axis: zoom that axis around the pointer (and lock it there).
    const hit = axisAt(e);
    if (hit.side && Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
      const [lo, hi] = axisModel(hit.side).drawn;
      const at = hi - ((e.clientY - hit.rect.top - hit.L.plotTop) / (hit.L.plotBottom - hit.L.plotTop)) * (hi - lo);
      const f = Math.exp(e.deltaY * 0.0025);
      lockTo(hit.side, at - (at - lo) * f, at + (hi - at) * f);
      return;
    }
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
    const hit = axisAt(e);
    if (hit.side) {
      drag.current = { x0: e.clientX, y0: e.clientY, t0: 0, mode: "axis", side: hit.side, range: [...axisModel(hit.side).drawn] as [number, number], height: hit.L.plotBottom - hit.L.plotTop, moved: false };
      return;
    }
    drag.current = { x0: e.clientX, y0: e.clientY, t0: timeAt(e.clientX), mode: e.button === 1 || e.altKey ? "pan" : "select", range: s.range, height: 0, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const s = useStudio.getState();
    if (!s.log) return;
    const d = drag.current;
    if (d?.mode === "axis" && d.side) {
      if (Math.abs(e.clientY - d.y0) > 2) d.moved = true;
      if (!d.moved) return;
      // Dragging an axis moves its range with the pointer (and locks it).
      const dv = ((e.clientY - d.y0) / Math.max(1, d.height)) * (d.range[1] - d.range[0]);
      lockTo(d.side, d.range[0] + dv, d.range[1] + dv);
      return;
    }
    const t = timeAt(e.clientX);
    s.setHover(t);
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
    if (!d || d.mode === "axis") return;
    if (!d.moved) {
      const s = useStudio.getState();
      s.seek(timeAt(e.clientX));
      if (s.selection) s.setSelection(null);
    }
  };

  const selection = useStudio((s) => s.selection);
  const summary = useMemo(() => {
    if (!selection || !log) return null;
    return [...model.left.fields, ...model.right.fields].slice(0, 4).map((f) => {
      const st = f.series ? rangeStats(f.series, selection[0], selection[1]) : null;
      const v = (x: number) => x * f.scale + f.offset;
      const unit = unitLabel(f.unit);
      return { f, st, v, unit: unit ? ` ${unit}` : "" };
    });
    // selStats re-runs it while dragging.
  }, [selection, log, model, selStats]);

  const display = (sig: PaneSignal, time: number) => {
    const f = model.byId.get(sig.id);
    const alerts = model.discrete.find((d) => d.sig.id === sig.id && d.mode === "alerts")?.alerts;
    if (alerts) {
      const active = alerts.reduce((n, row) => n + row.filter((a) => a.start <= time && time < a.end).length, 0);
      return { name: "", text: active ? `${active} active` : "none active" };
    }
    return { name: filterPrefix(sig), text: f ? fieldValueText(f, time) : undefined };
  };

  return (
    <div className="st-graph">
      <SignalChips pane={pane} display={display} extraMenu={(sig) => fieldMenu(pane, sig, log)} />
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
          onDoubleClick={(e) => {
            const side = axisAt(e).side;
            if (side) setAxis(pane.id, side, { locked: null });
            else useStudio.getState().zoomAll();
          }}
          onContextMenu={(e) => {
            const side = axisAt(e).side;
            if (!side) return;
            e.preventDefault();
            e.stopPropagation();
            openAxisMenu(side, e.clientX, e.clientY);
          }}
        />
        {(["left", "right"] as const).map((side) => {
          const ax = axisModel(side);
          if (!hasAxis(ax)) return null;
          const name = side === "left" ? "Left" : "Right";
          return (
            <button
              key={side}
              className={`st-axis-btn is-${side} ${ax.settings.locked ? "is-locked" : ""}`}
              aria-label={`${name} axis options`}
              title={`${name} axis: ${ax.label || "no units"}${ax.settings.locked ? " · locked" : ""}${ax.settings.conversion ? ` · ${describeConversion(ax.settings.conversion)}` : ""}\nClick for options. Scroll or drag the axis to zoom or move it; double-click it to fit.`}
              onClick={(e) => {
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                openAxisMenu(side, side === "left" ? r.left : r.right - 220, r.bottom + 4);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                openAxisMenu(side, e.clientX, e.clientY);
              }}
            >
              {ax.settings.locked && <Lock size={10} />}
              <span>{ax.label || (ax.settings.conversion && !ax.settings.conversion.group && ax.settings.conversion.factor !== 1 ? `×${+ax.settings.conversion.factor.toPrecision(4)}` : "—")}</span>
              <ChevronDown size={11} />
            </button>
          );
        })}
        {editor && <AxisEditor pane={pane} side={editor.side} kind={editor.kind} drawn={[...axisModel(editor.side).drawn] as [number, number]} units={axisModel(editor.side).units} onClose={closeEditor} />}
        {!pane.signals.length && <div className="st-empty-hint">Drag signals here, or double-click one in the list</div>}
        {selection && summary && (
          <div className="st-selection-card" role="status" aria-label="Selection">
            <strong>Δt {formatTime(selection[1] - selection[0], 3)}</strong>
            {summary.map(({ f, st, v, unit }) =>
              st ? (
                <span key={f.sig.id}>
                  <i style={{ background: f.sig.color }} />
                  Δ {formatValue((st.last - st.first) * f.scale, 3)}
                  {unit} · avg {formatValue(v(st.integralMean), 3)} · {formatValue(Math.min(v(st.min), v(st.max)), 3)}…{formatValue(Math.max(v(st.min), v(st.max)), 3)}
                </span>
              ) : null,
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** The graph's own items in a field's menu: line style and thickness, derivative/integral, discrete style. */
function fieldMenu(pane: Pane, sig: PaneSignal, log: LogData | null): MenuItem[] {
  const st = useStudio.getState();
  const update = (patch: Partial<PaneSignal>) => st.updatePane(pane.id, (p) => ({ ...p, signals: p.signals.map((x) => (x.id === sig.id ? { ...x, ...patch } : x)) }));
  const items: MenuItem[] = [];
  const group = log ? alertGroup(log, sig.id) : null;
  const numeric = log ? isNumericSignal(log, sig.id) && sig.axis !== "discrete" : sig.axis !== "discrete";
  if (numeric) {
    const unit = log ? signalUnit(log, sig.id) : null;
    items.push({ label: unit ? `Unit: ${unitSymbol(unit)}` : "No unit found", disabled: true, run: () => undefined });
    items.push({ separator: true });
    items.push({ label: "Stepped", checked: (sig.line ?? "stepped") === "stepped", run: () => update({ line: undefined }) });
    items.push({ label: "Smooth", checked: sig.line === "smooth", run: () => update({ line: "smooth" }) });
    items.push({ label: "Points", checked: sig.line === "points", run: () => update({ line: "points" }) });
    items.push({ separator: true });
    items.push({ label: "Normal line", checked: !sig.size, run: () => update({ size: undefined }) });
    items.push({ label: "Bold line", checked: sig.size === "bold", run: () => update({ size: "bold" }) });
    items.push({ label: "Very bold line", checked: sig.size === "verybold", run: () => update({ size: "verybold" }) });
    items.push({ separator: true });
    items.push({ label: "Derivative (d/dt)", checked: sig.filter === "differentiate", run: () => update({ filter: sig.filter === "differentiate" ? undefined : "differentiate" }) });
    items.push({ label: "Integral (∫ dt)", checked: sig.filter === "integrate", run: () => update({ filter: sig.filter === "integrate" ? undefined : "integrate" }) });
  } else {
    if (group) items.push({ label: "Alerts", checked: sig.discrete === "alerts" || !log?.signal(sig.id), run: () => update({ discrete: "alerts", axis: "discrete" }) });
    if (!group || log?.signal(sig.id)) {
      items.push({ label: "Stripes", checked: (sig.discrete ?? "stripes") === "stripes", run: () => update({ discrete: undefined }) });
      items.push({ label: "Graph", checked: sig.discrete === "graph", run: () => update({ discrete: "graph" }) });
    }
  }
  return items;
}
