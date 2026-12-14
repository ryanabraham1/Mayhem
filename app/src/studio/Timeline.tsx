import { useEffect, useMemo, useRef } from "react";
import { Bookmark, ChevronsLeft, ChevronsRight, Lock, Maximize, Pause, Play, Power, Repeat, ZoomIn } from "lucide-react";
import { useStudio } from "./store";
import { matchPeriods } from "./core/match.ts";
import { formatTime, useCanvas } from "./views/canvas";
import { TimeReadout } from "./TimeReadout";
import { TimelineAlerts } from "./TimelineAlerts";

const SPEEDS = [0.25, 0.5, 1, 2, 4, 8];

/** The whole log in one strip: enabled periods, bookmarks, the range the graphs show, and the cursor.
 * Click or drag to scrub; drag the highlighted range to pan every graph; scroll to zoom it (sideways to pan);
 * Shift-drag to select a span and double-click the selection to zoom to it. */
export function Timeline() {
  const log = useStudio((s) => s.log);
  const playing = useStudio((s) => s.playing);
  const live = useStudio((s) => s.live);
  const speed = useStudio((s) => s.speed);
  const loop = useStudio((s) => s.loop);
  const hasSelection = useStudio((s) => !!s.selection && s.selection[1] > s.selection[0]);
  const time = useStudio((s) => s.time);
  const range = useStudio((s) => s.range);
  const rangeLocked = useStudio((s) => s.rangeLocked);
  const periods = useMemo(() => (log ? matchPeriods(log) : []), [log]);
  const drag = useRef<{ mode: "seek" | "pending" | "pan" | "select"; t0: number; x0: number; r0: [number, number] } | null>(null);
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
  const zoomed = () => {
    const st = s();
    return !!st.log && st.range[1] - st.range[0] < st.log.duration * 0.98;
  };
  const inRange = (t: number) => t >= s().range[0] && t <= s().range[1];
  // Scrolling zooms the graphs' range around the pointer; scrolling sideways pans it. Scrolling to the
  // right end of a live log follows the newest data again, as AdvantageScope's timeline does.
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const wheel = (e: WheelEvent) => {
      const st = useStudio.getState();
      if (!st.log) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? c.clientWidth : 1;
      const dx = (e.shiftKey ? e.deltaY : e.deltaX) * unit,
        dy = (e.shiftKey ? 0 : e.deltaY) * unit;
      if (Math.abs(dx) > Math.abs(dy)) {
        const [r0, r1] = st.range;
        const shift = (dx / c.clientWidth) * (st.log.end - st.log.start);
        st.setRange(r0 + shift, r1 + shift);
        if (st.live && shift > 0 && r1 + shift >= st.log.end) st.followLive(true);
      } else if (dy) {
        const r = c.getBoundingClientRect();
        const t = st.log.start + ((e.clientX - r.left) / r.width) * (st.log.end - st.log.start);
        st.zoomAround(t, Math.pow(1.0025, dy));
      }
    };
    c.addEventListener("wheel", wheel, { passive: false });
    return () => c.removeEventListener("wheel", wheel);
  }, [ref]);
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
      {live && !live.following && (
        <button className="st-live-btn" title="Jump to now and follow the newest data" onClick={() => s().followLive(true)}>
          Back to live
        </button>
      )}
      <TimeReadout time={time} log={log} />
      <div className="st-track">
        <canvas
          ref={ref}
          className="st-canvas"
          aria-label={log && range[1] - range[0] < log.duration * 0.98 ? `Log timeline, showing ${formatTime(range[0] - log.start, 2)} to ${formatTime(range[1] - log.start, 2)}` : "Log timeline"}
          onPointerDown={(e) => {
            if (!log || e.button !== 0) return;
            (e.target as Element).setPointerCapture?.(e.pointerId);
            const t = timeAt(e.clientX);
            const r0: [number, number] = [...s().range];
            if (e.shiftKey) {
              drag.current = { mode: "select", t0: t, x0: e.clientX, r0 };
              s().setSelection([t, t]);
            } else if (zoomed() && inRange(t)) drag.current = { mode: "pending", t0: t, x0: e.clientX, r0 };
            else {
              drag.current = { mode: "seek", t0: t, x0: e.clientX, r0 };
              s().seek(t);
            }
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            const t = timeAt(e.clientX);
            if (!d) {
              (e.target as HTMLElement).style.cursor = zoomed() && inRange(t) ? "grab" : "";
              return;
            }
            if (d.mode === "pending" && Math.abs(e.clientX - d.x0) > 3) d.mode = "pan";
            if (d.mode === "seek") s().seek(t);
            else if (d.mode === "pan") {
              (e.target as HTMLElement).style.cursor = "grabbing";
              s().setRange(d.r0[0] + t - d.t0, d.r0[1] + t - d.t0);
            } else if (d.mode === "select") s().setSelection([d.t0, t]);
          }}
          onPointerUp={(e) => {
            const d = drag.current;
            drag.current = null;
            if (!d) return;
            if (d.mode === "pending") s().seek(d.t0);
            if (d.mode === "pan") (e.target as HTMLElement).style.cursor = "grab";
            // A Shift-click without a drag selects nothing.
            if (d.mode === "select" && Math.abs(e.clientX - d.x0) < 3) s().setSelection(null);
          }}
          onDoubleClick={(e) => {
            const sel = s().selection;
            const t = timeAt(e.clientX);
            if (sel && t >= sel[0] && t <= sel[1]) s().zoomSelection();
          }}
          onContextMenu={(e) => {
            // Right-click clears the selection, as in AdvantageScope.
            if (!s().selection) return;
            e.preventDefault();
            s().setSelection(null);
          }}
        />
        <TimelineAlerts />
      </div>
      <div className="st-transport">
        <button className="st-icon-btn" aria-label="Bookmark this moment" title="Bookmark (B)" disabled={!log} onClick={() => s().addBookmark(s().time)}>
          <Bookmark size={14} />
        </button>
        <button className={`st-icon-btn ${loop ? "is-on" : ""}`} aria-label="Loop playback" aria-pressed={loop} title={`Loop playback ${hasSelection ? "in the selection" : "in the visible range"} (R)`} disabled={!log} onClick={() => s().setLoop(!loop)}>
          <Repeat size={14} />
        </button>
        <button className="st-icon-btn" aria-label="Zoom to the selection" title="Zoom to the selection (Z, or double-click it)" disabled={!log || !hasSelection} onClick={() => s().zoomSelection()}>
          <ZoomIn size={14} />
        </button>
        <button className="st-icon-btn" aria-label="Zoom to enabled" title="Zoom to when the robot was enabled (Ctrl+\)" disabled={!log || !periods.length} onClick={() => s().zoomEnabled()}>
          <Power size={14} />
        </button>
        <button
          className={`st-icon-btn ${rangeLocked ? "is-on" : ""}`}
          aria-label="Lock the graphs' time range"
          aria-pressed={rangeLocked}
          title={rangeLocked ? "The graphs' time range is locked: seeking and playback don't move it. Click to unlock." : "Lock the graphs' time range (seeking outside it, or playing past it, no longer moves it)"}
          disabled={!log}
          onClick={() => s().setRangeLocked(!rangeLocked)}
        >
          <Lock size={14} />
        </button>
        <button className="st-icon-btn" aria-label="Show the whole log" title="Zoom to the whole log (double-click a graph)" disabled={!log} onClick={() => s().zoomAll()}>
          <Maximize size={14} />
        </button>
      </div>
    </footer>
  );
}
