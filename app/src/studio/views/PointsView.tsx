import type { Pane } from "../core/layout.ts";
import { poses2 } from "../core/geometry.ts";
import { useStudio } from "../store";
import { formatTick, niceTicks, useCanvas } from "./canvas";
import { SignalChips } from "./SignalChips";

/** Arbitrary 2D points at the cursor (Translation2d[], Pose2d[], [x, y, …] arrays) on auto-fitted axes. */
export function PointsView({ pane }: { pane: Pane }) {
  const { ref } = useCanvas(
    (ctx, w, h, theme) => {
      const s = useStudio.getState();
      if (!s.log) return;
      const sets = pane.signals.filter((x) => !x.hidden).map((sig) => ({ sig, pts: poses2(s.log!.valueAt(sig.id, s.time), s.log!.signal(sig.id)?.type) }));
      let x0 = Infinity,
        x1 = -Infinity,
        y0 = Infinity,
        y1 = -Infinity;
      for (const { pts } of sets)
        for (const p of pts) {
          x0 = Math.min(x0, p.x);
          x1 = Math.max(x1, p.x);
          y0 = Math.min(y0, p.y);
          y1 = Math.max(y1, p.y);
        }
      if (!Number.isFinite(x0)) return;
      const pad = Math.max(x1 - x0, y1 - y0, 1) * 0.1;
      x0 -= pad;
      x1 += pad;
      y0 -= pad;
      y1 += pad;
      const scale = Math.min((w - 60) / (x1 - x0), (h - 40) / (y1 - y0));
      const ox = 44 + ((w - 60) - (x1 - x0) * scale) / 2,
        oy = h - 24 - ((h - 40) - (y1 - y0) * scale) / 2;
      const px = (x: number) => ox + (x - x0) * scale,
        py = (y: number) => oy - (y - y0) * scale;
      ctx.strokeStyle = theme.grid;
      ctx.fillStyle = theme.muted;
      ctx.font = `11px ${theme.mono}`;
      ctx.textAlign = "center";
      for (const v of niceTicks(x0, x1, 6)) {
        ctx.beginPath();
        ctx.moveTo(px(v), py(y0));
        ctx.lineTo(px(v), py(y1));
        ctx.stroke();
        ctx.fillText(formatTick(v, x1 - x0), px(v), h - 10);
      }
      ctx.textAlign = "right";
      for (const v of niceTicks(y0, y1, 6)) {
        ctx.beginPath();
        ctx.moveTo(px(x0), py(v));
        ctx.lineTo(px(x1), py(v));
        ctx.stroke();
        ctx.fillText(formatTick(v, y1 - y0), 38, py(v));
      }
      for (const { sig, pts } of sets) {
        ctx.fillStyle = sig.color ?? theme.accent;
        for (const p of pts) {
          ctx.beginPath();
          ctx.arc(px(p.x), py(p.y), 4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    },
    (s) => [s.log, s.time],
    [pane],
  );
  return (
    <div className="st-graph">
      <SignalChips pane={pane} compact />
      <div className="st-graph-plot">
        <canvas ref={ref} className="st-canvas" aria-label="Points" />
        {!pane.signals.length && <div className="st-empty-hint">Drag Translation2d[] or number-array signals here</div>}
      </div>
    </div>
  );
}
