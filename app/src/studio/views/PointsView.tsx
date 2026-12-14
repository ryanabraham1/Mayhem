import type { Pane, PaneSignal } from "../core/layout.ts";
import { PALETTE } from "../core/layout.ts";
import { inside, isSplit, ORIENTATIONS, ORIGINS, placePoint, pointColor, pointSets, POINT_RADIUS, type Orientation, type Origin, type PointShape, type PointSize } from "../core/points.ts";
import { useStudio } from "../store";
import { formatTick, niceTicks, useCanvas } from "./canvas";
import { SignalChips } from "./SignalChips";
import type { MenuItem } from "../Menu";
import { setSignalOptions } from "../signalOptions";
import "../studio-nav.css";
import { viewTime } from "../timeSelection";

/** Common camera resolutions, for the area's size. */
const RESOLUTIONS: [number, number][] = [
  [960, 720],
  [640, 480],
  [1280, 720],
  [1280, 800],
  [1600, 1200],
  [1920, 1080],
];

function marker(ctx: CanvasRenderingContext2D, shape: PointShape, x: number, y: number, r: number) {
  ctx.beginPath();
  if (shape === "circle") ctx.arc(x, y, r * 0.8, 0, Math.PI * 2);
  else {
    const d = shape === "cross" ? r * Math.SQRT1_2 : r;
    if (shape === "cross") {
      ctx.moveTo(x - d, y - d);
      ctx.lineTo(x + d, y + d);
      ctx.moveTo(x + d, y - d);
      ctx.lineTo(x - d, y + d);
    } else {
      ctx.moveTo(x - d, y);
      ctx.lineTo(x + d, y);
      ctx.moveTo(x, y - d);
      ctx.lineTo(x, y + d);
    }
  }
  ctx.stroke();
}

/** 2D points at the cursor, as AdvantageScope's points tab: Translation2d[], TargetCorner[] and poses, or x and y
 * number arrays; on a camera-sized area (with its axis orientation and origin) or fitted to the points. Each
 * signal has its own marker shape, size and color groups (its chip's menu). */
export function PointsView({ pane }: { pane: Pane }) {
  const o = pane.options ?? {};
  const width = Number(o.width ?? 0);
  const height = Number(o.height ?? 0);
  const fixed = width > 0 && height > 0;
  // Fitted views keep the plot's y-up look; camera areas start as AdvantageScope's (y down from the upper left).
  const orientation = (ORIENTATIONS.some((x) => x.value === o.orientation) ? o.orientation : fixed ? "xr,yd" : "xr,yu") as Orientation;
  const origin = (ORIGINS.some((x) => x.value === o.origin) ? o.origin : "ul") as Origin;
  const set = (patch: Record<string, string | number>) => useStudio.getState().updatePane(pane.id, (p) => ({ ...p, options: { ...p.options, ...patch } }));
  const { ref } = useCanvas(
    (ctx, w, h, theme) => {
      const s = useStudio.getState();
      if (!s.log) return;
      const sets = pointSets(s.log, pane.signals, viewTime(s)).map((set) => ({
        ...set,
        placed: set.points.map((p) => placePoint(p, orientation, fixed ? origin : "ul", width, height)),
      }));
      let x0: number, x1: number, y0: number, y1: number;
      if (fixed) [x0, x1, y0, y1] = [0, width, 0, height];
      else {
        [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
        for (const { placed } of sets)
          for (const [x, y] of placed) {
            x0 = Math.min(x0, x);
            x1 = Math.max(x1, x);
            y0 = Math.min(y0, y);
            y1 = Math.max(y1, y);
          }
        if (!Number.isFinite(x0)) return;
        const pad = Math.max(x1 - x0, y1 - y0, 1) * 0.1;
        x0 -= pad;
        x1 += pad;
        y0 -= pad;
        y1 += pad;
      }
      const left = 44,
        bottom = 24;
      const scale = Math.min((w - left - 16) / (x1 - x0), (h - bottom - 16) / (y1 - y0));
      const ox = left + (w - left - 16 - (x1 - x0) * scale) / 2,
        oy = 8 + (h - bottom - 16 - (y1 - y0) * scale) / 2;
      const px = (x: number) => ox + (x - x0) * scale,
        py = (y: number) => oy + (y - y0) * scale;
      // Tick labels in the points' own terms (the screen axes may be flipped or swapped).
      const label = fixed
        ? { h: (v: number) => v, v: (v: number) => v }
        : orientation === "xr,yu"
          ? { h: (v: number) => v, v: (v: number) => -v }
          : orientation === "xu,yl"
            ? { h: (v: number) => -v, v: (v: number) => -v }
            : { h: (v: number) => v, v: (v: number) => v };
      if (fixed) {
        ctx.fillStyle = theme.canvas;
        ctx.fillRect(px(0), py(0), width * scale, height * scale);
      }
      ctx.lineWidth = 1;
      ctx.strokeStyle = theme.grid;
      ctx.fillStyle = theme.muted;
      ctx.font = `11px ${theme.mono}`;
      ctx.textAlign = "center";
      for (const v of niceTicks(x0, x1, 6)) {
        ctx.beginPath();
        ctx.moveTo(px(v), py(y0));
        ctx.lineTo(px(v), py(y1));
        ctx.stroke();
        ctx.fillText(formatTick(label.h(v), x1 - x0), px(v), py(y1) + 15);
      }
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      for (const v of niceTicks(y0, y1, 6)) {
        ctx.beginPath();
        ctx.moveTo(px(x0), py(v));
        ctx.lineTo(px(x1), py(v));
        ctx.stroke();
        ctx.fillText(formatTick(label.v(v), y1 - y0), px(x0) - 6, py(v));
      }
      if (fixed) {
        ctx.strokeStyle = theme.border;
        ctx.strokeRect(px(0), py(0), width * scale, height * scale);
      }
      for (const set of sets) {
        const r = POINT_RADIUS[set.size];
        ctx.lineWidth = set.size === "large" ? 3 : set.size === "medium" ? 2 : 1.5;
        ctx.lineCap = "round";
        set.placed.forEach((p, index) => {
          if (fixed && !inside(p, width, height)) return;
          ctx.strokeStyle = pointColor(index, set.groupSize, PALETTE, set.signal.color ?? theme.accent);
          marker(ctx, set.shape, px(p[0]), py(p[1]), r);
        });
      }
    },
    (s) => [s.log, viewTime(s)],
    [pane, width, height, orientation, origin],
  );
  const log = useStudio((s) => s.log);
  const signalMenu = (sig: PaneSignal): MenuItem[] => {
    const opts = sig.options ?? {};
    const shape = (opts.shape ?? "plus") as PointShape;
    const size = (opts.size ?? "medium") as PointSize;
    const group = Number(opts.groupSize ?? 0);
    const put = (patch: Record<string, string | number | undefined>) => setSignalOptions(pane.id, sig.id, patch);
    const type = log?.signal(sig.id)?.type ?? "";
    const numberArray = /^(double|float|int64)\[\]$/.test(type);
    return [
      { separator: true },
      ...(["plus", "cross", "circle"] as const).map((x) => ({ label: `Marker: ${x}`, checked: shape === x, run: () => put({ shape: x === "plus" ? undefined : x }) })),
      { separator: true },
      ...(["small", "medium", "large"] as const).map((x) => ({ label: `Size: ${x}`, checked: size === x, run: () => put({ size: x === "medium" ? undefined : x }) })),
      { separator: true },
      { label: "Colors: the signal's", checked: group < 1, run: () => put({ groupSize: undefined }) },
      ...[1, 2, 3, 4, 5, 6, 8].map((n) => ({ label: `Colors: a new one every ${n === 1 ? "point" : `${n} points`}`, checked: group === n, run: () => put({ groupSize: n }) })),
      ...(numberArray
        ? [
            { separator: true } as const,
            { label: "Values: x, y pairs", checked: !isSplit(sig), run: () => put({ component: undefined }) },
            { label: "Values: x only (pairs with a y signal after it)", checked: opts.component === "x", run: () => put({ component: "x" }) },
            { label: "Values: y only (pairs with an x signal after it)", checked: opts.component === "y", run: () => put({ component: "y" }) },
          ]
        : []),
    ];
  };
  const dimension = (key: "width" | "height", value: number) => (
    <input
      type="number"
      min={1}
      step={1}
      defaultValue={value}
      key={`${key}:${value}`}
      aria-label={key === "width" ? "Area width" : "Area height"}
      onBlur={(e) => {
        const v = Math.round(Number(e.target.value));
        if (v >= 1) set({ [key]: v });
        else e.target.value = String(value);
      }}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
    />
  );
  return (
    <div className="st-graph">
      <div className="st-opts" role="group" aria-label="Points options">
        <span className="st-opts-label">Area</span>
        <span className="st-seg" role="group" aria-label="Area">
          <button aria-pressed={!fixed} title="Fit the view to the points" onClick={() => set({ width: 0, height: 0 })}>
            Fit
          </button>
          <button aria-pressed={fixed} title="A camera image's pixels, as AdvantageScope" onClick={() => !fixed && set({ width: 960, height: 720 })}>
            Camera
          </button>
        </span>
        {fixed && (
          <>
            <label title="Camera resolution, px">
              {dimension("width", width)}
              <span className="st-unit">×</span>
              {dimension("height", height)}
              <span className="st-unit">px</span>
            </label>
            <select aria-label="Resolution preset" value="" onChange={(e) => e.target.value && set({ width: Number(e.target.value.split("x")[0]), height: Number(e.target.value.split("x")[1]) })}>
              <option value="">Preset…</option>
              {RESOLUTIONS.map(([rw, rh]) => (
                <option key={`${rw}x${rh}`} value={`${rw}x${rh}`}>
                  {rw} × {rh}
                </option>
              ))}
            </select>
          </>
        )}
        <span className="st-sep" />
        <label>
          <span className="st-opts-label">Axes</span>
          <select aria-label="Axis orientation" value={orientation} onChange={(e) => set({ orientation: e.target.value })}>
            {ORIENTATIONS.map((x) => (
              <option key={x.value} value={x.value}>
                {x.label}
              </option>
            ))}
          </select>
        </label>
        {fixed && (
          <label>
            <span className="st-opts-label">Origin</span>
            <select aria-label="Origin" value={origin} onChange={(e) => set({ origin: e.target.value })}>
              {ORIGINS.map((x) => (
                <option key={x.value} value={x.value}>
                  {x.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <SignalChips pane={pane} compact extraMenu={signalMenu} />
      <div className="st-graph-plot">
        <canvas ref={ref} className="st-canvas" aria-label="Points" />
        {!pane.signals.length && <div className="st-empty-hint">Drag Translation2d[], TargetCorner[] or number-array signals here</div>}
      </div>
    </div>
  );
}
