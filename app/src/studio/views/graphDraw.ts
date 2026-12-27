/** The line graph's model and drawing: per-axis fields with their units, derivatives and line styles, the
 * axis ranges (fitted or locked), and the discrete rows (stripes, square-wave graphs, WPILib alerts).
 * The model is built once per pane and log; drawing reuses its buffers, so a frame allocates nothing. */
import type { Pane, PaneSignal } from "../core/layout.ts";
import { formatValue, type LogData, type NumberSeries } from "../core/source.ts";
import { Decimated, alertGroup, alertRows, alertSpans, axisUnits, fieldSeries, fieldTransform, seriesAt, unitLabel, type Alert, type AxisUnits } from "../core/graphData.ts";
import { formatTick, niceTicks, type Theme } from "./canvas";
import { axisSettings, type AxisSettings, type Side } from "./graphAxis";

export const PAD = { top: 26, right: 52, bottom: 22, left: 52 };
export const STRIP = 16;

export interface FieldModel {
  sig: PaneSignal;
  series: NumberSeries | null;
  scale: number;
  offset: number;
  unit: string | null;
  buf: Decimated;
}

export interface AxisModel {
  side: Side;
  fields: FieldModel[];
  units: AxisUnits;
  settings: AxisSettings;
  /** The unit label shown on the axis ("m/s", or "m, m/s" when fields differ). */
  label: string;
  /** The range drawn last frame (for locking it, editing it and dragging it). */
  drawn: [number, number];
}

export interface DiscreteModel {
  sig: PaneSignal;
  mode: "stripes" | "graph" | "samples" | "alerts";
  alerts: Alert[][] | null;
  rows: number;
}

export interface GraphModel {
  left: AxisModel;
  right: AxisModel;
  discrete: DiscreteModel[];
  discreteRows: number;
  /** Every field by signal id (for chip values). */
  byId: Map<string, FieldModel>;
}

const buffers = new Map<string, Decimated>();
const bufferFor = (paneId: string, sig: PaneSignal) => {
  const key = `${paneId}\u0001${sig.id}`;
  let b = buffers.get(key);
  if (!b) buffers.set(key, (b = new Decimated()));
  return b;
};

export const isNumericSignal = (log: LogData, id: string) => {
  const k = log.signal(id)?.kind;
  return k === "number" || k === "boolean";
};

export function buildModel(pane: Pane, log: LogData | null): GraphModel {
  const visible = pane.signals.filter((s) => !s.hidden);
  const byId = new Map<string, FieldModel>();
  const discrete: DiscreteModel[] = [];
  const numeric: PaneSignal[] = [];
  for (const s of visible) {
    const group = log ? alertGroup(log, s.id) : null;
    if (log && group && (s.discrete === "alerts" || !log.signal(s.id) || log.signal(s.id)?.kind === "stringArray")) {
      const rows = alertRows(alertSpans(log, group), log.end);
      discrete.push({ sig: s, mode: "alerts", alerts: rows, rows: Math.max(1, rows.length) });
    } else if (s.axis === "discrete" || (log && log.signal(s.id) && !isNumericSignal(log, s.id))) {
      if (!log || log.signal(s.id)) discrete.push({ sig: s, mode: s.discrete === "graph" || s.discrete === "samples" ? s.discrete : "stripes", alerts: null, rows: 1 });
    } else numeric.push(s);
  }
  const axis = (side: Side): AxisModel => {
    const settings = axisSettings(pane, side);
    const sigs = numeric.filter((s) => (s.axis ?? "left") === side);
    const units: AxisUnits = log ? axisUnits(log, sigs.map((s) => s.id), settings) : { status: "none", unit: null, group: null };
    const fields: FieldModel[] = [];
    for (const sig of sigs) {
      const series = log ? fieldSeries(log, sig.id, sig.filter ?? "none", sig.line ?? "stepped") : null;
      const tf = log && log.signal(sig.id) ? fieldTransform(log, sig.id, units, settings, sig.filter ?? "none") : { scale: 1, offset: 0, unit: null };
      const f: FieldModel = { sig, series, ...tf, buf: bufferFor(pane.id, sig) };
      fields.push(f);
      byId.set(sig.id, f);
    }
    const labels = [...new Set(fields.filter((f) => f.series).map((f) => unitLabel(f.unit)))];
    const label = labels.length === 1 ? labels[0] : labels.filter(Boolean).join(", ");
    return { side, fields, units, settings, label, drawn: [0, 1] };
  };
  return { left: axis("left"), right: axis("right"), discrete, discreteRows: discrete.reduce((n, d) => n + d.rows, 0), byId };
}

export interface Layout {
  plotTop: number;
  plotBottom: number;
  left: number;
  right: number;
}

export const hasAxis = (a: AxisModel) => a.fields.length > 0 || !!a.settings.locked;

export function graphLayout(m: GraphModel, w: number, h: number): Layout {
  const stripHeight = m.discreteRows * (STRIP + 2);
  return {
    plotTop: PAD.top,
    plotBottom: Math.max(PAD.top + 20, h - PAD.bottom - stripHeight - (m.discreteRows ? 2 : 0)),
    left: PAD.left,
    right: w - (hasAxis(m.right) ? PAD.right : 12),
  };
}

const WIDTH = { normal: 1.5, bold: 3, verybold: 6 } as const;

// The range being fitted (module state, so fitting allocates nothing).
let rangeLo = Infinity,
  rangeHi = -Infinity;
function include(v: number, f: FieldModel) {
  if (!Number.isFinite(v)) return;
  const y = v * f.scale + f.offset;
  if (y < rangeLo) rangeLo = y;
  if (y > rangeHi) rangeHi = y;
}

/** Fills every field's buffer for the window and fits (or takes the locked) range of each axis. */
export function drawNumeric(ctx: CanvasRenderingContext2D, m: GraphModel, L: Layout, t0: number, t1: number, logEnd: number, theme: Theme) {
  const buckets = Math.max(1, Math.floor(L.right - L.left));
  const x = (t: number) => L.left + ((t - t0) / (t1 - t0)) * (L.right - L.left);
  for (let side = 0; side < 2; side++) {
    const ax = side ? m.right : m.left;
    rangeLo = Infinity;
    rangeHi = -Infinity;
    for (const f of ax.fields) {
      if (!f.series) continue;
      const b = f.buf.fill(f.series, t0, t1, buckets);
      if (Number.isFinite(b.before) && (f.sig.line ?? "stepped") !== "points") include(b.before, f);
      for (let i = 0; i < b.n; i++) {
        include(b.min[i], f);
        include(b.max[i], f);
      }
    }
    let lo = rangeLo,
      hi = rangeHi;
    if (ax.settings.locked) [lo, hi] = ax.settings.locked;
    else if (!Number.isFinite(lo)) {
      if (!hasAxis(ax)) continue;
      lo = -1;
      hi = 1;
    } else {
      if (hi - lo < 1e-9) {
        lo -= 1;
        hi += 1;
      }
      const margin = (hi - lo) * 0.06;
      lo -= margin;
      hi += margin;
    }
    ax.drawn[0] = lo;
    ax.drawn[1] = hi;
    const H = L.plotBottom - L.plotTop;
    const y = (v: number) => L.plotBottom - ((v - lo) / (hi - lo)) * H;
    // Ticks and grid (the grid follows the left axis, or the right when the left is empty).
    const ticks = niceTicks(lo, hi, Math.max(2, Math.floor(H / 40)));
    const gridSide = hasAxis(m.left) ? "left" : "right";
    ctx.textAlign = ax.side === "left" ? "right" : "left";
    ctx.lineWidth = 1;
    for (const v of ticks) {
      const py = Math.round(y(v)) + 0.5;
      if (ax.side === gridSide) {
        ctx.strokeStyle = theme.grid;
        ctx.beginPath();
        ctx.moveTo(L.left, py);
        ctx.lineTo(L.right, py);
        ctx.stroke();
      }
      ctx.fillStyle = theme.muted;
      ctx.fillText(formatTick(v, hi - lo), ax.side === "left" ? L.left - 6 : L.right + 6, py);
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(L.left, L.plotTop, L.right - L.left, H);
    ctx.clip();
    for (const f of ax.fields) {
      if (!f.series) continue;
      const b = f.buf;
      const Y = (v: number) => y(v * f.scale + f.offset);
      const style = f.sig.line ?? "stepped";
      ctx.strokeStyle = ctx.fillStyle = f.sig.color ?? theme.accent;
      ctx.lineWidth = WIDTH[f.sig.size ?? "normal"];
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.beginPath();
      if (style === "points") {
        const dx = (L.right - L.left) / Math.max(1, b.count - 1);
        const r = Math.min(5, Math.max(1, Math.log(dx * 3))) * (f.sig.size === "verybold" ? 1.8 : f.sig.size === "bold" ? 1.35 : 1);
        for (let i = 0; i < b.n; i++) {
          if (!Number.isFinite(b.first[i])) continue;
          const px = x(b.x[i]);
          const ya = Y(b.min[i]),
            yb = Y(b.max[i]);
          if (Math.abs(ya - yb) < 1) {
            ctx.moveTo(px + r, ya);
            ctx.arc(px, ya, r, 0, Math.PI * 2);
          } else ctx.rect(px - r, Math.min(ya, yb), r * 2, Math.abs(ya - yb));
        }
        ctx.fill();
        continue;
      }
      let prevY = NaN;
      if (Number.isFinite(b.before)) {
        prevY = Y(b.before);
        ctx.moveTo(style === "smooth" ? x(b.beforeT) : L.left, prevY);
      }
      for (let i = 0; i < b.n; i++) {
        if (!Number.isFinite(b.first[i])) {
          prevY = NaN;
          continue;
        }
        const px = x(b.x[i]);
        const yFirst = Y(b.first[i]);
        if (!Number.isFinite(prevY)) ctx.moveTo(px, yFirst);
        // Stepped: values hold until the next sample (across at the old value, then to the new one).
        else if (style === "stepped") ctx.lineTo(px, prevY);
        ctx.lineTo(px, yFirst);
        if (b.min[i] !== b.max[i]) {
          ctx.lineTo(px, Y(b.min[i]));
          ctx.lineTo(px, Y(b.max[i]));
        }
        prevY = Y(b.last[i]);
        ctx.lineTo(px, prevY);
      }
      // The last value holds until the log ends (values are logged only when they change).
      if (Number.isFinite(prevY)) ctx.lineTo(Math.min(L.right, x(logEnd)), prevY);
      ctx.stroke();
    }
    ctx.restore();
  }
}

/** A tick for every logged value: full height where the value changed (with the new value beside it), short where the
 * same value was logged again. Samples closer than a pixel share one tick. */
function drawSamples(ctx: CanvasRenderingContext2D, t: ArrayLike<number>, v: string[], from: number, t1: number, x: (t: number) => number, top: number, color: string, theme: Theme) {
  const short = STRIP * 0.45;
  ctx.fillStyle = color;
  let last = NaN,
    lastChanged = false;
  let label: { text: string; at: number } | null = null;
  const write = (end: number) => {
    if (!label) return;
    const room = Math.floor((end - label.at - 8) / 6.6);
    if (room >= 2) {
      ctx.fillStyle = theme.text;
      ctx.fillText(label.text.length > room ? `${label.text.slice(0, room - 1)}…` : label.text, label.at + 5, top + STRIP / 2 - 2);
      ctx.fillStyle = color;
    }
    label = null;
  };
  for (let k = from; k < t.length && t[k] <= t1; k++) {
    const px = Math.round(x(t[k]));
    const changed = k === 0 || v[k] !== v[k - 1];
    if (changed) {
      write(px);
      label = { text: v[k], at: px };
    }
    if (px === last && (lastChanged || !changed)) continue;
    ctx.globalAlpha = changed ? 1 : 0.55;
    ctx.fillRect(px - 0.75, changed ? top : top + STRIP - short, 1.5, changed ? STRIP : short);
    ctx.globalAlpha = 1;
    last = px;
    lastChanged = changed;
  }
  write(Infinity);
}

/** The height of the robot mode bar along the top of the plot. */
export const MODE_BAR = 5;

/** Discrete rows under the plot: stripes, square-wave graphs, and alert bars. */
export function drawDiscrete(ctx: CanvasRenderingContext2D, m: GraphModel, log: LogData, L: Layout, t0: number, t1: number, theme: Theme) {
  const x = (t: number) => L.left + ((t - t0) / (t1 - t0)) * (L.right - L.left);
  const endX = Math.min(L.right, x(log.end));
  let row = 0;
  ctx.textAlign = "left";
  for (const d of m.discrete) {
    const top = L.plotBottom + 4 + row * (STRIP + 2);
    row += d.rows;
    const color = d.sig.color ?? theme.accent;
    ctx.save();
    ctx.beginPath();
    ctx.rect(L.left, top, L.right - L.left, d.rows * (STRIP + 2));
    ctx.clip();
    if (d.mode === "alerts") {
      d.alerts?.forEach((alerts, r) => {
        const y0 = top + r * (STRIP + 2);
        for (const a of alerts) {
          const end = Number.isFinite(a.end) ? a.end : log.end;
          if (end < t0 || a.start > t1) continue;
          const ax = x(a.start),
            bx = Math.min(L.right, x(end));
          const c = a.level === "error" ? theme.red : a.level === "warning" ? theme.amber : theme.blue;
          ctx.fillStyle = c;
          ctx.globalAlpha = 0.16;
          ctx.fillRect(ax, y0, Math.max(1, bx - ax), STRIP);
          ctx.globalAlpha = 1;
          ctx.fillRect(ax, y0, 2, STRIP);
          const lx = Math.max(ax, L.left) + 6;
          if (bx - lx > 12) {
            ctx.fillText(a.text, lx, y0 + STRIP / 2, bx - lx - 4);
          }
        }
      });
      ctx.restore();
      continue;
    }
    const texts = log.texts(d.sig.id);
    if (!texts) {
      ctx.restore();
      continue;
    }
    const { t, v } = texts;
    let lo = 0,
      hi = t.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (t[mid] < t0) lo = mid + 1;
      else hi = mid;
    }
    if (d.mode === "samples") {
      drawSamples(ctx, t, v, lo, t1, x, top, color, theme);
      ctx.restore();
      continue;
    }
    const isBool = log.signal(d.sig.id)?.kind === "boolean";
    let shade = 0;
    if (d.mode === "graph") {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
    }
    for (let k = Math.max(0, lo - 1); k < t.length && t[k] <= t1; k++) {
      let next = k + 1;
      while (next < t.length && v[next] === v[k]) next++;
      const a = x(t[k]),
        b = next < t.length ? x(t[next]) : endX;
      const isFalse = v[k] === "false" || v[k] === "";
      if (d.mode === "graph") {
        // A square wave: high and low alternate at each change (true is high for booleans).
        const high = isBool ? v[k] === "true" : shade++ % 2 === 0;
        const yv = high ? top + 1 : top + STRIP - 1;
        if (k === Math.max(0, lo - 1)) ctx.moveTo(a, yv);
        else ctx.lineTo(a, yv);
        ctx.lineTo(b, yv);
        if (b - a > 30 && !isBool) {
          ctx.fillStyle = color;
          ctx.fillText(v[k].slice(0, Math.floor((b - a - 6) / 6.6)), Math.max(a, L.left) + 4, top + STRIP / 2);
        }
      } else {
        ctx.globalAlpha = isFalse ? 0.1 : shade++ % 2 ? 0.45 : 0.62;
        ctx.fillStyle = color;
        ctx.fillRect(a, top, Math.max(1, b - a), STRIP);
        ctx.globalAlpha = 1;
        if (b - a > 30 && !isFalse && v[k] !== "true") {
          ctx.fillStyle = theme.panel;
          ctx.fillText(v[k].slice(0, Math.floor((b - a - 6) / 6.6)), Math.max(a, L.left) + 4, top + STRIP / 2);
        }
      }
      k = next - 1;
    }
    if (d.mode === "graph") ctx.stroke();
    ctx.restore();
  }
}

/** A field's value at a time as the graph shows it: converted, with its unit. */
export function fieldValueText(f: FieldModel, t: number): string {
  if (!f.series) return "–";
  const v = seriesAt(f.series, t);
  if (v === undefined) return "–";
  const unit = unitLabel(f.unit);
  return `${formatValue(v * f.scale + f.offset, 3)}${unit ? ` ${unit}` : ""}`;
}

/** The chip name of a field: d/dt or ∫ before it when the graph shows its derivative or integral. */
export const filterPrefix = (sig: PaneSignal) => (sig.filter === "differentiate" ? "d/dt " : sig.filter === "integrate" ? "∫ " : "");

/** Which axis (or discrete row's signal) is under a point, for menus and dragging. */
export function hitAxis(m: GraphModel, L: Layout, px: number, py: number): Side | null {
  if (py < L.plotTop - PAD.top || py > L.plotBottom) return null;
  if (px < L.left && hasAxis(m.left)) return "left";
  if (px > L.right && hasAxis(m.right)) return "right";
  return null;
}
