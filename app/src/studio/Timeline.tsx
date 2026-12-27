import { useEffect, useMemo, useRef, useState } from "react";
import { Bookmark, ChevronDown, ChevronsLeft, ChevronsRight, Lock, Pause, Play, Repeat, ZoomIn } from "lucide-react";
import { openMenuAt } from "./Menu";
import { formatLogTime } from "./prefs";
import { useStudio } from "./store";
import { matchPeriods } from "./core/match.ts";
import { formatTime, useCanvas } from "./views/canvas";
import { Pinch } from "./views/pinch";
import { TimeReadout } from "./TimeReadout";
import { selectedTime, snapToEdges } from "./timeSelection";
import { TimelineAlerts } from "./TimelineAlerts";
import { MOD } from "./shortcuts";

const SPEEDS = [0.25, 0.5, 1, 1.5, 2, 4, 8];

/** The whole log in one strip: enabled periods, bookmarks, the range the graphs show, and the cursor.
 * Click or drag to scrub; drag the highlighted range to pan every graph; scroll to zoom it (sideways to pan);
 * Shift-drag to select a span and double-click the selection to zoom to it. Hovering previews that time in every
 * view (marked by a faint line); near the start or end of auto or teleop it snaps there, for lining a video up by
 * hand. Right-click deselects the time, as in AdvantageScope. */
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
  const drag = useRef<{ mode: "seek" | "edge0" | "edge1" | "select"; t0: number; x0: number; r0: [number, number] } | null>(null);
  const pinch = useRef(new Pinch());
  const { ref } = useCanvas(
    (ctx, w, h, theme) => {
      const s = useStudio.getState();
      if (!s.log) return;
      const { start, end } = s.log;
      const span = Math.max(0.001, end - start);
      // A 12 px strip of the robot's state in the middle of the 26 px track; the cursor is the only thing that
      // marks where playback is, so the strip never reads as progress.
      // Times map across the full width, as the pointer does; only the cursor is kept inside the edges.
      const pad = 1;
      const x = (t: number) => ((t - start) / span) * w;
      const top = Math.round(h / 2 - 6),
        sh = 12;
      ctx.fillStyle = theme.canvas;
      ctx.strokeStyle = theme.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(pad + 0.5, top + 0.5, w - pad * 2 - 1, sh - 1, 4);
      ctx.fill();
      ctx.stroke();
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(pad, top, w - pad * 2, sh, 4);
      ctx.clip();
      for (const p of periods) {
        ctx.fillStyle = p.mode === "test" ? theme.amber : theme.green;
        ctx.globalAlpha = p.mode === "auto" ? 0.75 : 0.45;
        ctx.fillRect(x(p.start), top, Math.max(1, x(p.end) - x(p.start)), sh);
      }
      ctx.globalAlpha = 1;
      if (s.selection) {
        ctx.fillStyle = theme.accent;
        ctx.globalAlpha = 0.35;
        ctx.fillRect(x(s.selection[0]), top, Math.max(1, x(s.selection[1]) - x(s.selection[0])), sh);
        ctx.globalAlpha = 1;
      }
      ctx.restore();
      const [r0, r1] = s.range;
      if (r1 - r0 < span * 0.98) {
        // The range the graphs show: brackets around the strip.
        ctx.strokeStyle = theme.accentInk;
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = 0.8;
        ctx.beginPath();
        ctx.roundRect(x(r0), top - 3.25, Math.max(3, x(r1) - x(r0)), sh + 6.5, 4);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      for (const b of s.bookmarks) {
        ctx.fillStyle = theme.amber;
        ctx.beginPath();
        ctx.moveTo(x(b.t) - 4, 0);
        ctx.lineTo(x(b.t) + 4, 0);
        ctx.lineTo(x(b.t), 6);
        ctx.fill();
        ctx.fillRect(x(b.t) - 0.5, top, 1, sh);
      }
      if (s.hover !== null) {
        ctx.fillStyle = theme.text;
        ctx.globalAlpha = 0.45;
        ctx.fillRect(Math.round(x(s.hover)) - 0.5, top - 4, 1, sh + 8);
        ctx.globalAlpha = 1;
      }
      // The cursor: 3 × 22 px in the accent, with a 1 px halo so it shows over any color. None when the time is
      // deselected (right-click).
      const sel = selectedTime(s);
      if (sel !== null) {
        const cx = Math.round(Math.min(w - 4, Math.max(1, x(sel) - 1.5)));
        const cy = Math.round(h / 2 - 11);
        ctx.fillStyle = theme.panel;
        ctx.beginPath();
        ctx.roundRect(cx - 1, cy - 1, 5, 24, 2.5);
        ctx.fill();
        ctx.fillStyle = theme.accentInk;
        ctx.beginPath();
        ctx.roundRect(cx, cy, 3, 22, 1.5);
        ctx.fill();
      }
    },
    (s) => [s.log, s.time, s.idle, s.hover, s.range, s.selection, s.bookmarks],
    [periods],
  );
  const edges = useMemo(() => [...new Set(periods.flatMap((p) => [p.start, p.end]))], [periods]);
  /** Where the pointer is across the track, 0 to 1. */
  const across = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return (clientX - r.left) / Math.max(1, r.width);
  };
  const rawTimeAt = (clientX: number) => {
    const s = useStudio.getState();
    const r = ref.current!.getBoundingClientRect();
    return s.log ? s.log.start + Math.min(1, Math.max(0, (clientX - r.left) / Math.max(1, r.width))) * (s.log.end - s.log.start) : 0;
  };
  // Hovering (or focusing) the track says which time that is and what the robot was doing.
  const [peek, setPeek] = useState<{ x: number; t: number } | null>(null);
  const stateAt = (t: number) => {
    const p = periods.find((q) => t >= q.start && t <= q.end);
    return p ? `${p.mode === "auto" ? "Auto" : p.mode === "test" ? "Test" : "Teleop"} enabled` : "Disabled";
  };
  /** The time under the pointer, snapped to the start or end of auto or teleop within 5 px (AdvantageScope). */
  const timeAt = (clientX: number) => {
    const s = useStudio.getState();
    const t = rawTimeAt(clientX);
    if (!s.log) return t;
    return snapToEdges(t, edges, (s.log.end - s.log.start) / Math.max(1, ref.current!.clientWidth));
  };
  const s = useStudio.getState;
  const zoomed = () => {
    const st = s();
    return !!st.log && st.range[1] - st.range[0] < st.log.duration * 0.98;
  };
  /** The zoomed range's edge under the pointer (within 5 px), which a drag resizes; null elsewhere. */
  const edgeAt = (clientX: number): "edge0" | "edge1" | null => {
    const st = s();
    if (!st.log || !zoomed() || !ref.current) return null;
    const r = ref.current.getBoundingClientRect();
    const x = (t: number) => r.left + ((t - st.log!.start) / Math.max(0.001, st.log!.end - st.log!.start)) * r.width;
    if (Math.abs(clientX - x(st.range[0])) <= 5) return "edge0";
    if (Math.abs(clientX - x(st.range[1])) <= 5) return "edge1";
    return null;
  };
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
        <button className="st-icon-btn" aria-label="Back 5 seconds" data-tip="Back 5 s (Shift+←)" disabled={!log} onClick={() => s().seek(s().time - 5)}>
          <ChevronsLeft size={15} />
        </button>
        <button className="st-play" aria-label={playing ? "Pause" : "Play"} title={`${playing ? "Pause" : "Play"} (Space)`} disabled={!log} onClick={() => s().setPlaying(!playing)}>
          {playing ? <Pause size={15} /> : <Play size={15} />}
        </button>
        <button className="st-icon-btn" aria-label="Forward 5 seconds" data-tip="Forward 5 s (Shift+→)" disabled={!log} onClick={() => s().seek(s().time + 5)}>
          <ChevronsRight size={15} />
        </button>
        <select className="st-speed" aria-label="Playback speed" title="Playback speed ([ and ])" value={speed} onChange={(e) => s().setSpeed(Number(e.target.value))}>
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
      <div className="st-track" onPointerLeave={() => setPeek(null)}>
        {peek && log && (
          <span className="st-track-tip" role="tooltip" style={{ left: peek.x }}>
            {formatLogTime(peek.t, log, 2)} · {stateAt(peek.t)}
          </span>
        )}
        <canvas
          ref={ref}
          className="st-canvas"
          aria-label={log && range[1] - range[0] < log.duration * 0.98 ? `Log timeline, showing ${formatTime(range[0] - log.start, 2)} to ${formatTime(range[1] - log.start, 2)}` : "Log timeline"}
          onPointerDown={(e) => {
            if (!log || e.button !== 0) return;
            (e.target as Element).setPointerCapture?.(e.pointerId);
            // A pinch anywhere on the track zooms the graphs' range, as if that range filled the track.
            const [v0, v1] = s().range;
            if (pinch.current.down(e, across(e.clientX), v0 + across(e.clientX) * (v1 - v0))) {
              drag.current = null;
              return;
            }
            const t = timeAt(e.clientX);
            const r0: [number, number] = [...s().range];
            if (e.shiftKey) {
              drag.current = { mode: "select", t0: t, x0: e.clientX, r0 };
              s().setSelection([t, t]);
            } else if (edgeAt(e.clientX)) drag.current = { mode: edgeAt(e.clientX)!, t0: t, x0: e.clientX, r0 };
            else {
              // Pressing anywhere else, inside the zoomed range too, moves the cursor; dragging scrubs it.
              drag.current = { mode: "seek", t0: t, x0: e.clientX, r0 };
              s().seek(t);
            }
          }}
          tabIndex={log ? 0 : -1}
          onFocus={(e) => {
            if (!log || !e.currentTarget.matches(":focus-visible")) return;
            const r = e.currentTarget.getBoundingClientRect();
            setPeek({ x: ((s().time - log.start) / Math.max(0.001, log.duration)) * r.width, t: s().time });
          }}
          onBlur={() => setPeek(null)}
          onPointerMove={(e) => {
            const pinched = pinch.current.move(e, across(e.clientX));
            if (pinched) s().setRange(...pinched);
            if (pinch.current.active) return;
            const d = drag.current;
            const t = timeAt(e.clientX);
            s().setHover(t);
            if (log) setPeek({ x: e.clientX - e.currentTarget.getBoundingClientRect().left, t });
            if (!d) {
              (e.target as HTMLElement).style.cursor = edgeAt(e.clientX) ? "ew-resize" : "";
              return;
            }
            if (d.mode === "seek") s().seek(t);
            else if (d.mode === "edge0" || d.mode === "edge1") {
              // Dragging an edge of the zoomed range resizes it (at least 0.1 s wide).
              const raw = rawTimeAt(e.clientX);
              if (d.mode === "edge0") s().setRange(Math.min(raw, d.r0[1] - 0.1), d.r0[1]);
              else s().setRange(d.r0[0], Math.max(raw, d.r0[0] + 0.1));
            } else if (d.mode === "select") s().setSelection([d.t0, t]);
          }}
          onPointerCancel={(e) => {
            pinch.current.up(e);
            drag.current = null;
          }}
          onPointerUp={(e) => {
            if (pinch.current.up(e)) return;
            const d = drag.current;
            drag.current = null;
            if (!d) return;
            const r = ref.current!.getBoundingClientRect();
            s().setHover(e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom ? timeAt(e.clientX) : null);
            // A Shift-click without a drag selects nothing.
            if (d.mode === "select" && Math.abs(e.clientX - d.x0) < 3) s().setSelection(null);
          }}
          onPointerLeave={() => {
            if (!drag.current) s().setHover(null);
          }}
          onDoubleClick={(e) => {
            const sel = s().selection;
            const t = timeAt(e.clientX);
            if (sel && t >= sel[0] && t <= sel[1]) s().zoomSelection();
          }}
          onContextMenu={(e) => {
            // Right-click deselects the time (and clears a span selection), as in AdvantageScope.
            e.preventDefault();
            if (s().selection) s().setSelection(null);
            s().deselect();
          }}
        />
        <TimelineAlerts />
      </div>
      <div className="st-transport">
        <button className="st-icon-btn" aria-label="Bookmark this moment" data-tip="Bookmark (B)" disabled={!log} onClick={() => s().addBookmark(s().time)}>
          <Bookmark size={14} />
        </button>
        <button className={`st-icon-btn ${loop ? "is-on" : ""}`} aria-label="Loop playback" aria-pressed={loop} data-tip={`Loop ${hasSelection ? "the selection" : "the visible range"} (R)`} disabled={!log} onClick={() => s().setLoop(!loop)}>
          <Repeat size={14} />
        </button>
        <button
          className="st-tool-btn st-zoom-btn"
          aria-haspopup="menu"
          disabled={!log}
          title="Zoom the graphs to part of the log"
          onClick={(e) =>
            openMenuAt(
              e.currentTarget,
              [
                { heading: "Zoom to" },
                { label: "Selection", hint: "Z", disabled: !hasSelection, title: "Zoom to the selection (Z, or double-click it). Shift-drag the timeline to select.", run: () => s().zoomSelection() },
                { label: "Robot enabled", hint: `${MOD}+\\`, disabled: !periods.length, title: "Zoom to when the robot was enabled", run: () => s().zoomEnabled() },
                { label: "Whole log", disabled: !zoomed(), title: "Zoom out to the whole log (double-click a graph)", run: () => s().zoomAll() },
              ],
              "right",
            )
          }
        >
          <ZoomIn size={14} aria-hidden /> Zoom <ChevronDown size={13} aria-hidden />
        </button>
        <button
          className={`st-icon-btn ${rangeLocked ? "is-on" : ""}`}
          aria-label="Lock the graphs' time range"
          aria-pressed={rangeLocked}
          data-tip={rangeLocked ? "The graphs' time range is locked: seeking and playback don't move it. Click to unlock." : "Lock the graphs' time range (seeking outside it, or playing past it, no longer moves it)"}
          disabled={!log}
          onClick={() => s().setRangeLocked(!rangeLocked)}
        >
          <Lock size={14} />
        </button>
      </div>
    </footer>
  );
}
