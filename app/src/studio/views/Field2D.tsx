import { useMemo, useRef } from "react";
import type { Pane, PaneSignal } from "../core/layout.ts";
import { poses2, type Pose2 } from "../core/geometry.ts";
import { useStudio } from "../store";
import { useCanvas, type Theme } from "./canvas";
import { SignalChips } from "./SignalChips";
import { DEFAULT_SEASON, SEASONS, type Season } from "../../suite/core/seasons.ts";

export const seasonFor = (pane: Pane): Season => SEASONS.find((s) => String(s.year) === String(pane.options?.season)) ?? DEFAULT_SEASON;

const DECO: Record<string, { fill?: keyof Theme; stroke?: keyof Theme; op?: number; color?: string }> = {
  blueZone: { fill: "blue", op: 0.06 },
  redZone: { fill: "redAlliance", op: 0.06 },
  tape: { stroke: "border" },
  blueTape: { stroke: "blue", op: 0.7 },
  redTape: { stroke: "redAlliance", op: 0.7 },
  fuel: { color: "#e3b341", op: 0.25 },
  algae: { color: "#2bb5a0", op: 0.35 },
  structure: { fill: "grid", stroke: "faint" },
  blue: { fill: "blue", stroke: "blue", op: 0.14 },
  red: { fill: "redAlliance", stroke: "redAlliance", op: 0.14 },
};

export function drawField(ctx: CanvasRenderingContext2D, season: Season, theme: Theme, px: (x: number, y: number) => [number, number], scale: number) {
  const f = season.field;
  const [ax, ay] = px(0, f.width),
    [bx, by] = px(f.length, 0);
  ctx.fillStyle = theme.panel;
  ctx.fillRect(Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay));
  const decorations = [...(f.decorations ?? [])].sort((a, b) => Number(b.style.endsWith("Zone")) - Number(a.style.endsWith("Zone")));
  for (const d of decorations) {
    const st = DECO[d.style] ?? {};
    const fill = st.color ?? (st.fill ? theme[st.fill] : undefined);
    const stroke = st.stroke ? theme[st.stroke] : undefined;
    ctx.globalAlpha = st.op ?? 1;
    ctx.beginPath();
    if (d.kind === "circle") {
      const [cx, cy] = px(d.center[0], d.center[1]);
      ctx.arc(cx, cy, d.radius * scale, 0, Math.PI * 2);
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
    } else {
      d.points.forEach((p, i) => {
        const [x, y] = px(p[0], p[1]);
        if (i) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      });
      if (d.kind === "line") {
        ctx.strokeStyle = stroke ?? fill ?? theme.border;
        ctx.lineWidth = Math.max(1, d.width * scale);
        ctx.stroke();
      } else {
        ctx.closePath();
        if (fill) {
          ctx.fillStyle = fill;
          ctx.fill();
        }
        if (stroke) {
          ctx.globalAlpha = 0.9;
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;
  }
  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 2;
  ctx.strokeRect(Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay));
}

function drawRobot(ctx: CanvasRenderingContext2D, p: Pose2, size: number, color: string, theme: Theme, px: (x: number, y: number) => [number, number], scale: number, ghost: boolean) {
  const [cx, cy] = px(p.x, p.y);
  const s = size * scale;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-p.rot);
  ctx.globalAlpha = ghost ? 0.35 : 1;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(-s / 2, -s / 2, s, s, Math.max(2, s * 0.12));
  ctx.fill();
  ctx.fillStyle = theme.panel;
  ctx.globalAlpha = ghost ? 0.3 : 0.92;
  const inset = Math.max(2, s * 0.14);
  ctx.beginPath();
  ctx.roundRect(-s / 2 + inset, -s / 2 + inset, s - inset * 2, s - inset * 2, Math.max(1, s * 0.06));
  ctx.fill();
  // Front arrow.
  ctx.globalAlpha = ghost ? 0.4 : 1;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(s / 2 - inset * 0.4, 0);
  ctx.lineTo(-s * 0.08, -s * 0.22);
  ctx.lineTo(-s * 0.08, s * 0.22);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function Field2D({ pane }: { pane: Pane }) {
  const log = useStudio((s) => s.log);
  const view = useRef<{ zoom: number; cx: number; cy: number } | null>(null);
  const drag = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null);
  const season = seasonFor(pane);
  const robotSize = Number(pane.options?.robotSize ?? 0.9);
  const trail = Number(pane.options?.trail ?? 3);
  // Whole-log paths for robot signals: a faint line of everywhere the robot went.
  const paths = useMemo(() => {
    const out = new Map<string, Float64Array>();
    if (!log) return out;
    for (const sig of pane.signals) {
      if ((sig.role ?? "robot") !== "robot" && sig.role !== "heatmap") continue;
      const t = log.times(sig.id.split("#")[0]);
      const step = Math.max(1, Math.floor(t.length / 4000));
      const pts: number[] = [];
      for (let i = 0; i < t.length; i += step) {
        const p = poses2(log.valueAt(sig.id, t[i]), log.signal(sig.id)?.type)[0];
        if (p && Number.isFinite(p.x)) pts.push(t[i], p.x, p.y);
      }
      out.set(sig.id, Float64Array.from(pts));
    }
    return out;
  }, [log, pane.signals]);

  const transform = (w: number, h: number) => {
    const f = season.field;
    const fit = Math.min((w - 24) / f.length, (h - 24) / f.width);
    const v = view.current ?? { zoom: 1, cx: f.length / 2, cy: f.width / 2 };
    const scale = fit * v.zoom;
    const px = (x: number, y: number): [number, number] => [w / 2 + (x - v.cx) * scale, h / 2 - (y - v.cy) * scale];
    const inv = (sx: number, sy: number): [number, number] => [(sx - w / 2) / scale + v.cx, -(sy - h / 2) / scale + v.cy];
    return { scale, px, inv, v };
  };

  const { ref: canvas, redraw } = useCanvas(
    (ctx, w, h, theme) => {
      const s = useStudio.getState();
      const { scale, px } = transform(w, h);
      drawField(ctx, season, theme, px, scale);
      if (!s.log) return;
      const time = s.time;
      const visible = pane.signals.filter((x) => !x.hidden);
      // Heatmaps and whole paths first.
      for (const sig of visible) {
        const path = paths.get(sig.id);
        if (!path) continue;
        const color = sig.color ?? theme.accent;
        if (sig.role === "heatmap") {
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.05;
          for (let i = 0; i < path.length; i += 3) {
            const [x, y] = px(path[i + 1], path[i + 2]);
            ctx.beginPath();
            ctx.arc(x, y, Math.max(3, 0.35 * scale), 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.globalAlpha = 1;
          continue;
        }
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.18;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (let i = 0; i < path.length; i += 3) {
          const [x, y] = px(path[i + 1], path[i + 2]);
          if (i) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
        }
        ctx.stroke();
        // Recent trail, brighter.
        ctx.globalAlpha = 0.85;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < path.length; i += 3) {
          if (path[i] < time - trail || path[i] > time) continue;
          const [x, y] = px(path[i + 1], path[i + 2]);
          if (started) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
          started = true;
        }
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      let robot: Pose2 | undefined;
      for (const sig of visible) {
        const role = sig.role ?? "robot";
        if (role === "heatmap") continue;
        const value = s.log.valueAt(sig.id, time);
        const poses = poses2(value, s.log.signal(sig.id)?.type);
        const color = sig.color ?? theme.accent;
        if (role === "robot" || role === "ghost") {
          for (const p of poses) drawRobot(ctx, p, robotSize, color, theme, px, scale, role === "ghost");
          if (role === "robot" && poses[0]) robot = poses[0];
        } else if (role === "trajectory") {
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;
          ctx.setLineDash([6, 4]);
          ctx.beginPath();
          poses.forEach((p, i) => {
            const [x, y] = px(p.x, p.y);
            if (i) ctx.lineTo(x, y);
            else ctx.moveTo(x, y);
          });
          ctx.stroke();
          ctx.setLineDash([]);
        } else if (role === "vision") {
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.5;
          for (const p of poses) {
            const [x, y] = px(p.x, p.y);
            if (robot) {
              const [rx, ry] = px(robot.x, robot.y);
              ctx.globalAlpha = 0.6;
              ctx.beginPath();
              ctx.moveTo(rx, ry);
              ctx.lineTo(x, y);
              ctx.stroke();
              ctx.globalAlpha = 1;
            }
            ctx.beginPath();
            ctx.arc(x, y, 4, 0, Math.PI * 2);
            ctx.stroke();
          }
        } else {
          ctx.fillStyle = color;
          for (const p of poses) {
            const [x, y] = px(p.x, p.y);
            ctx.beginPath();
            ctx.arc(x, y, 3.5, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    },
    (s) => [s.log, s.time],
    [pane, paths, season, robotSize, trail],
  );

  return (
    <div className="st-graph">
      <SignalChips pane={pane} roles />
      <div className="st-graph-plot">
        <canvas
          ref={canvas}
          className="st-canvas is-grab"
          aria-label={`${pane.title ?? "2D field"} view`}
          onWheel={(e) => {
            const el = canvas.current!;
            const r = el.getBoundingClientRect();
            const { inv, v } = transform(r.width, r.height);
            const [mx, my] = inv(e.clientX - r.left, e.clientY - r.top);
            const zoom = Math.min(20, Math.max(0.5, v.zoom * Math.exp(-e.deltaY * 0.002)));
            const k = v.zoom / zoom;
            view.current = { zoom, cx: mx + (v.cx - mx) * k, cy: my + (v.cy - my) * k };
            redraw();
          }}
          onPointerDown={(e) => {
            const r = canvas.current!.getBoundingClientRect();
            const { v } = transform(r.width, r.height);
            (e.target as Element).setPointerCapture?.(e.pointerId);
            drag.current = { x: e.clientX, y: e.clientY, cx: v.cx, cy: v.cy };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            const r = canvas.current!.getBoundingClientRect();
            const { scale, v } = transform(r.width, r.height);
            view.current = { zoom: v.zoom, cx: d.cx - (e.clientX - d.x) / scale, cy: d.cy + (e.clientY - d.y) / scale };
            redraw();
          }}
          onPointerUp={() => (drag.current = null)}
          onDoubleClick={() => {
            view.current = null;
            redraw();
          }}
        />
        {!pane.signals.length && <div className="st-empty-hint">Drag a pose signal here (Pose2d, Pose3d or a number array)</div>}
      </div>
    </div>
  );
}

export const fieldRoleFor = (type: string | undefined): PaneSignal["role"] => (type?.endsWith("[]") && type !== "double[]" ? "trajectory" : "robot");
