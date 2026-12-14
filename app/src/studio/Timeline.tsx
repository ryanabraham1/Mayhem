import { useMemo, useRef } from "react";
import { Bookmark, ChevronsLeft, ChevronsRight, Maximize, Pause, Play } from "lucide-react";
import { useStudio } from "./store";
import { matchPeriods } from "./core/match.ts";
import { formatTime, useCanvas } from "./views/canvas";

const SPEEDS = [0.25, 0.5, 1, 2, 4, 8];

/** The whole log in one strip: enabled periods, bookmarks, the range the graphs show, and the cursor.
 * Click or drag to scrub; drag the highlighted range to pan every graph. */
export function Timeline() {
  const log = useStudio((s) => s.log);
  const playing = useStudio((s) => s.playing);
  const speed = useStudio((s) => s.speed);
  const time = useStudio((s) => s.time);
  const periods = useMemo(() => (log ? matchPeriods(log) : []), [log]);
  const drag = useRef<{ mode: "seek" | "range"; x0: number; r0: [number, number] } | null>(null);
  const { ref } = useCanvas(
    (ctx, w, h, theme) => {
      const s = useStudio.getState();
      if (!s.log) return;
      const { start, end } = s.log;
      const span = Math.max(0.001, end - start);
      const x = (t: number) => ((t - start) / span) * w;
      ctx.fillStyle = theme.canvas;
      ctx.beginPath();
      ctx.roundRect(0, 4, w, h - 8, 5);
      ctx.fill();
      for (const p of periods) {
        ctx.fillStyle = p.mode === "auto" ? theme.green : p.mode === "test" ? theme.amber : theme.accent;
        ctx.globalAlpha = 0.28;
        ctx.fillRect(x(p.start), 4, Math.max(1, x(p.end) - x(p.start)), h - 8);
        ctx.globalAlpha = 1;
      }
      const [r0, r1] = s.range;
      if (r1 - r0 < span * 0.98) {
        ctx.strokeStyle = theme.accent;
        ctx.lineWidth = 1.5;
        ctx.fillStyle = theme.accent;
        ctx.globalAlpha = 0.12;
        ctx.fillRect(x(r0), 4, Math.max(2, x(r1) - x(r0)), h - 8);
        ctx.globalAlpha = 0.9;
        ctx.strokeRect(x(r0) + 0.75, 4.75, Math.max(2, x(r1) - x(r0)) - 1.5, h - 9.5);
        ctx.globalAlpha = 1;
      }
      if (s.selection) {
        ctx.fillStyle = theme.accent;
        ctx.globalAlpha = 0.3;
        ctx.fillRect(x(s.selection[0]), 4, Math.max(1, x(s.selection[1]) - x(s.selection[0])), h - 8);
        ctx.globalAlpha = 1;
      }
      for (const b of s.bookmarks) {
        ctx.fillStyle = theme.amber;
        ctx.beginPath();
        ctx.moveTo(x(b.t) - 4, 0);
        ctx.lineTo(x(b.t) + 4, 0);
        ctx.lineTo(x(b.t), 6);
        ctx.fill();
        ctx.fillRect(x(b.t) - 0.5, 4, 1, h - 8);
      }
      ctx.fillStyle = theme.text;
      ctx.fillRect(Math.round(x(s.time)) - 1, 1, 2, h - 2);
    },
    (s) => [s.log, s.time, s.range, s.selection, s.bookmarks],
    [periods],
  );
  const timeAt = (clientX: number) => {
    const s = useStudio.getState();
    const r = ref.current!.getBoundingClientRect();
    return s.log ? s.log.start + ((clientX - r.left) / r.width) * (s.log.end - s.log.start) : 0;
  };
  const s = useStudio.getState;
  return (
    <footer className="st-timeline" aria-label="Timeline">
      <div className="st-transport">
        <button className="st-icon-btn" aria-label="Back 5 seconds" title="Back 5 s (Shift+←)" disabled={!log} onClick={() => s().seek(s().time - 5)}>
          <ChevronsLeft size={15} />
        </button>
        <button className="st-play" aria-label={playing ? "Pause" : "Play"} title={`${playing ? "Pause" : "Play"} (Space)`} disabled={!log} onClick={() => s().setPlaying(!playing)}>
          {playing ? <Pause size={15} /> : <Play size={15} />}
        </button>
        <button className="st-icon-btn" aria-label="Forward 5 seconds" title="Forward 5 s (Shift+→)" disabled={!log} onClick={() => s().seek(s().time + 5)}>
          <ChevronsRight size={15} />
        </button>
        <select className="st-speed" aria-label="Playback speed" value={speed} onChange={(e) => s().setSpeed(Number(e.target.value))}>
          {SPEEDS.map((v) => (
            <option key={v} value={v}>
              {v}×
            </option>
          ))}
        </select>
      </div>
      <div className="st-time" aria-live="off">
        <strong>{log ? formatTime(time - log.start, 2) : "–"}</strong>
        <span>/ {log ? formatTime(log.duration, 1) : "–"}</span>
      </div>
      <div className="st-track">
        <canvas
          ref={ref}
          className="st-canvas"
          aria-label="Log timeline"
          onPointerDown={(e) => {
            if (!log) return;
            (e.target as Element).setPointerCapture?.(e.pointerId);
            const t = timeAt(e.clientX);
            const [r0, r1] = s().range;
            const zoomed = r1 - r0 < log.duration * 0.98;
            drag.current = zoomed && t >= r0 && t <= r1 && e.shiftKey ? { mode: "range", x0: t, r0: [r0, r1] } : { mode: "seek", x0: t, r0: [r0, r1] };
            if (drag.current.mode === "seek") s().seek(t);
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            const t = timeAt(e.clientX);
            if (d.mode === "seek") s().seek(t);
            else s().setRange(d.r0[0] + t - d.x0, d.r0[1] + t - d.x0);
          }}
          onPointerUp={() => (drag.current = null)}
        />
      </div>
      <div className="st-transport">
        <button className="st-icon-btn" aria-label="Bookmark this moment" title="Bookmark (B)" disabled={!log} onClick={() => s().addBookmark(s().time)}>
          <Bookmark size={14} />
        </button>
        <button className="st-icon-btn" aria-label="Show the whole log" title="Zoom to the whole log (double-click a graph)" disabled={!log} onClick={() => s().zoomAll()}>
          <Maximize size={14} />
        </button>
      </div>
    </footer>
  );
}
