import { useMemo, useRef } from "react";
import type { Pane } from "../core/layout.ts";
import type { LogData } from "../core/source.ts";
import { useStudio } from "../store";
import { useCanvas, type Theme } from "./canvas";
import { drawTip } from "./Field2D";
import { joystickSource, joystickState, type JoystickSource, type JoystickState, type TouchPoint } from "../core/joysticks.ts";
import { JOYSTICK_LAYOUTS, guessLayout, sdlPart, useImage, type JoystickLayout, type JoystickPart } from "../fieldAssets";
import { viewTime } from "../timeSelection";

const PORTS = [0, 1, 2, 3, 4, 5];

/** The joysticks a log has data for: any record with an axis or a button in it. */
function connected(log: LogData): { port: number; src: JoystickSource; layout: JoystickLayout["id"] }[] {
  const out: { port: number; src: JoystickSource; layout: JoystickLayout["id"] }[] = [];
  for (const port of PORTS) {
    const src = joystickSource(log, port);
    if (!src) continue;
    const times = log.times(src.times);
    let most = { buttons: 0, axes: 0, touchpad: false };
    for (let k = 0; k < 9 && times.length; k++) {
      const st = joystickState(log, src, times[Math.min(times.length - 1, Math.floor((k / 8) * (times.length - 1)))]);
      if (st.axes.length + st.buttons.length > most.axes + most.buttons) most = { buttons: st.buttons.length, axes: st.axes.length, touchpad: st.touchpads.length > 0 };
    }
    if (!most.axes && !most.buttons) continue;
    const name = src.name ? log.valueAt(src.name, times[times.length - 1]) : undefined;
    out.push({ port, src, layout: guessLayout(typeof name === "string" ? name : undefined, most.buttons, most.axes, src.mapping === "sdl" ? { touchpad: most.touchpad } : undefined) });
  }
  return out;
}

const POV_ARMS: Record<string, number[]> = { up: [315, 0, 45], right: [45, 90, 135], down: [135, 180, 225], left: [225, 270, 315] };
const ACTIVE = "#ffd60a";

export function JoystickView({ pane }: { pane: Pane }) {
  const log = useStudio((s) => s.log);
  const found = useMemo(() => (log ? connected(log) : []), [log]);
  const choice = pane.options?.joystick;
  const shown = choice === undefined || choice === "all" ? found : found.filter((j) => j.port === Number(choice));
  const set = (options: Record<string, string | number>) => useStudio.getState().updatePane(pane.id, (p) => ({ ...p, options: { ...p.options, ...options } }));
  return (
    <div className="st-graph">
      <div className="st-pane-options">
        <label>
          Show
          <select value={choice === undefined ? "all" : String(choice)} onChange={(e) => set({ joystick: e.target.value === "all" ? "all" : Number(e.target.value) })} aria-label="Joystick">
            <option value="all">All</option>
            {PORTS.map((i) => (
              <option key={i} value={i}>
                Joystick {i}
                {found.some((j) => j.port === i) ? "" : " (no data)"}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="st-joys" data-count={Math.max(1, shown.length)}>
        {shown.map((j) => (
          <JoystickCard key={j.port} pane={pane} port={j.port} src={j.src} guess={j.layout} onLayout={(layout) => set({ [`layout${j.port}`]: layout })} />
        ))}
        {log && !shown.length && (
          <div className="st-empty-hint">
            {choice === undefined || choice === "all" ? "This log has no driver station joystick data" : `This log has no driver station data for joystick ${choice}`}
          </div>
        )}
        {!log && <div className="st-empty-hint">Open a log to see its joysticks</div>}
      </div>
    </div>
  );
}

function JoystickCard({ pane, port, src, guess, onLayout }: { pane: Pane; port: number; src: JoystickSource; guess: string; onLayout: (layout: string) => void }) {
  const layoutId = String(pane.options?.[`layout${port}`] ?? guess);
  const layout = JOYSTICK_LAYOUTS.find((l) => l.id === layoutId) ?? JOYSTICK_LAYOUTS[0];
  const image = useImage(layout.image);
  const hover = useRef<[number, number] | null>(null);
  const { ref, redraw } = useCanvas(
    (ctx, w, h, theme) => {
      const s = useStudio.getState();
      if (!s.log) return;
      const state = joystickState(s.log, src, viewTime(s));
      const tip = layout.image && layout.size ? drawController(ctx, w, h, theme, layout, image, state, hover.current) : drawGeneric(ctx, w, h, theme, state, hover.current);
      if (tip) drawTip(ctx, theme, hover.current![0], hover.current![1], tip, w, h);
    },
    (s) => [s.log, viewTime(s)],
    [layout, image, src],
  );
  return (
    <section className="st-joy" aria-label={`Joystick ${port}`}>
      <header className="st-joy-head">
        <strong>Joystick {port}</strong>
        <select value={layout.id} onChange={(e) => onLayout(e.target.value)} aria-label={`Joystick ${port} layout`}>
          {JOYSTICK_LAYOUTS.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      </header>
      <div className="st-joy-plot">
        <canvas
          ref={ref}
          className="st-canvas"
          aria-label={`Joystick ${port} inputs`}
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            hover.current = [e.clientX - r.left, e.clientY - r.top];
            redraw();
          }}
          onPointerLeave={() => {
            hover.current = null;
            redraw();
          }}
        />
      </div>
    </section>
  );
}

const fit = (w: number, h: number, bw: number, bh: number, pad = 8) => {
  const k = Math.min((w - pad * 2) / bw, (h - pad * 2) / bh);
  return { k, x0: (w - bw * k) / 2, y0: (h - bh * k) / 2 };
};

function partState(part: JoystickPart, st: JoystickState) {
  if (part.type === "button") {
    if (part.pov) {
      const angle = st.povs[0];
      // From 2027 the arrows are buttons too.
      if (part.button !== undefined && st.buttons[part.button]) return { on: true, text: `button ${part.button}: pressed` };
      return { on: angle !== undefined && POV_ARMS[part.pov].includes(angle), text: angle === undefined || angle < 0 ? "D-pad released" : `D-pad ${angle}°` };
    }
    const on = !!st.buttons[(part.button ?? 0) - st.firstButton];
    return { on, text: `button ${part.button}: ${on ? "pressed" : "released"}` };
  }
  if (part.type === "axis") {
    const v = st.axes[part.axis] ?? 0;
    return { on: v > 0.05, value: Math.max(0, Math.min(1, v)), text: `axis ${part.axis}: ${v.toFixed(2)}` };
  }
  const x = st.axes[part.x] ?? 0,
    y = -(st.axes[part.y] ?? 0);
  const on = !!st.buttons[part.button - st.firstButton];
  return { on, x, y, text: `axes ${part.x}, ${part.y}: ${x.toFixed(2)}, ${(-y).toFixed(2)}${on ? " · pressed" : ""}` };
}

/** A controller picture with its buttons, sticks and triggers lit as AdvantageScope draws them. Returns the hovered part's text. */
function drawController(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  theme: Theme,
  layout: JoystickLayout,
  image: HTMLImageElement | null,
  st: JoystickState,
  at: [number, number] | null,
): string[] | null {
  const [bw, bh] = layout.size!;
  const { k, x0, y0 } = fit(w, h, bw, bh);
  const X = (v: number) => x0 + v * k,
    Y = (v: number) => y0 + v * k;
  if (image) ctx.drawImage(image, x0, y0, bw * k, bh * k);
  else {
    ctx.fillStyle = theme.muted;
    ctx.font = `12px ${theme.font}`;
    ctx.textAlign = "center";
    ctx.fillText("Loading controller…", w / 2, h / 2);
  }
  const line = Math.max(1.5, Math.min(4, 4 * k * 2));
  let tip: string[] | null = null;
  for (const each of layout.parts) {
    const part = st.mapping === "sdl" ? sdlPart(each) : each;
    const ps = partState(part, st);
    ctx.lineWidth = line;
    ctx.strokeStyle = ACTIVE;
    ctx.fillStyle = ACTIVE;
    ctx.beginPath();
    if (part.type === "button") {
      const cx = X(part.center[0]),
        cy = Y(part.center[1]),
        rw = (part.size[0] * k) / 2,
        rh = (part.size[1] * k) / 2;
      if (part.ellipse) ctx.ellipse(cx, cy, rw, rh, 0, 0, Math.PI * 2);
      else ctx.roundRect(cx - rw, cy - rh, rw * 2, rh * 2, Math.min(rw, rh) * 0.25);
      ctx.globalAlpha = ps.on ? 1 : 0.45;
      ctx.stroke();
      if (ps.on) {
        ctx.globalAlpha = 0.85;
        ctx.fill();
      }
      if (at && Math.abs(at[0] - cx) <= rw && Math.abs(at[1] - cy) <= rh) tip = [part.name, ps.text];
      if (part.name === "Touchpad") drawFingers(ctx, st.touchpads[0], cx - rw, cy - rh, rw * 2, rh * 2);
    } else if (part.type === "axis") {
      const x = X(part.center[0] - part.size[0] / 2),
        y = Y(part.center[1] - part.size[1] / 2),
        bwp = part.size[0] * k,
        bhp = part.size[1] * k;
      ctx.globalAlpha = 0.6;
      ctx.roundRect(x, y, bwp, bhp, 3);
      ctx.stroke();
      ctx.globalAlpha = 0.9;
      const v = ps.value ?? 0;
      if (v > 0) ctx.fillRect(x, y + bhp * (1 - v), bwp, bhp * v);
      if (at && at[0] >= x && at[0] <= x + bwp && at[1] >= y && at[1] <= y + bhp) tip = [part.name, ps.text];
    } else {
      const cx = X(part.center[0]),
        cy = Y(part.center[1]),
        r = part.radius * k;
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.globalAlpha = 0.6;
      ctx.stroke();
      if (ps.on) {
        ctx.globalAlpha = 0.35;
        ctx.fill();
      }
      const kx = cx + (ps.x ?? 0) * r,
        ky = cy + (ps.y ?? 0) * r;
      ctx.globalAlpha = 0.9;
      ctx.lineWidth = Math.max(1.5, line * 0.75);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(kx, ky);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(kx, ky, Math.max(4, r * 0.4), 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#222";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      if (at && Math.hypot(at[0] - cx, at[1] - cy) <= r) tip = [part.name, ps.text];
    }
    ctx.globalAlpha = 1;
  }
  return tip;
}

/** A dot where each finger touches a touchpad. */
function drawFingers(ctx: CanvasRenderingContext2D, fingers: TouchPoint[] | undefined, x: number, y: number, w: number, h: number) {
  ctx.globalAlpha = 1;
  ctx.fillStyle = ACTIVE;
  ctx.strokeStyle = "#222";
  ctx.lineWidth = 1.5;
  for (const f of fingers ?? []) {
    if (!f.down) continue;
    ctx.beginPath();
    ctx.arc(x + f.x * w, y + f.y * h, Math.max(4, w * 0.035), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
}

/** Every button, axis and POV the joystick reports, in rows, for controllers without a picture. */
function drawGeneric(ctx: CanvasRenderingContext2D, w: number, h: number, theme: Theme, st: JoystickState, at: [number, number] | null): string[] | null {
  const cols = 8;
  const rows = Math.ceil(st.buttons.length / cols) + Math.ceil(st.axes.length / cols) + Math.ceil(st.povs.length / cols) + st.touchpads.length * 2;
  if (!rows) return null;
  const bw = 40 + cols * 100,
    bh = 40 + rows * 100;
  const { k, x0, y0 } = fit(w, h, bw, bh);
  const X = (v: number) => x0 + v * k,
    Y = (v: number) => y0 + v * k;
  let tip: string[] | null = null;
  const hit = (x: number, y: number, rw: number, rh: number, text: string[]) => {
    if (at && Math.abs(at[0] - x) <= rw && Math.abs(at[1] - y) <= rh) tip = text;
  };
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `600 ${Math.max(9, 22 * k)}px ${theme.font}`;
  let row = 0;
  st.buttons.forEach((on, i) => {
    if (on === undefined) return;
    const n = i + st.firstButton;
    const cx = X(70 + (i % cols) * 100),
      cy = Y(70 + (row + Math.floor(i / cols)) * 100),
      r = 30 * k;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = on ? theme.accent : theme.canvas;
    ctx.fill();
    ctx.strokeStyle = on ? theme.accent : theme.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = on ? "#fff" : theme.muted;
    ctx.fillText(String(n), cx, cy);
    hit(cx, cy, r, r, [`Button ${n}`, on ? "pressed" : "released"]);
  });
  row += Math.ceil(st.buttons.length / cols);
  st.axes.forEach((v, i) => {
    const cx = X(70 + (i % cols) * 100),
      cy = Y(70 + (row + Math.floor(i / cols)) * 100);
    const bwp = 26 * k,
      bhp = 80 * k;
    ctx.fillStyle = theme.canvas;
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(cx + 4 * k, cy - bhp / 2, bwp, bhp, 3);
    ctx.fill();
    ctx.stroke();
    const clamped = Math.max(-1, Math.min(1, v || 0));
    ctx.fillStyle = theme.accent;
    ctx.fillRect(cx + 4 * k, Math.min(cy, cy - (clamped * bhp) / 2), bwp, Math.abs((clamped * bhp) / 2));
    ctx.fillStyle = theme.muted;
    ctx.fillText(String(i), cx - 16 * k, cy);
    hit(cx, cy, 40 * k, bhp / 2, [`Axis ${i}`, (v || 0).toFixed(3)]);
  });
  row += Math.ceil(st.axes.length / cols);
  st.povs.forEach((angle, i) => {
    const cx = X(70 + (i % cols) * 100),
      cy = Y(70 + (row + Math.floor(i / cols)) * 100);
    for (const [arm, dx, dy] of [
      ["up", 0, -1],
      ["right", 1, 0],
      ["down", 0, 1],
      ["left", -1, 0],
    ] as const) {
      const on = POV_ARMS[arm].includes(angle);
      ctx.fillStyle = on ? theme.accent : theme.canvas;
      ctx.strokeStyle = on ? theme.accent : theme.border;
      ctx.beginPath();
      ctx.roundRect(cx + dx * 26 * k - 11 * k, cy + dy * 26 * k - 11 * k, 22 * k, 22 * k, 3);
      ctx.fill();
      ctx.stroke();
    }
    ctx.fillStyle = theme.muted;
    ctx.fillText(String(i), cx, cy);
    hit(cx, cy, 40 * k, 40 * k, [`POV ${i}`, angle < 0 ? "released" : `${angle}°`]);
  });
  row += Math.ceil(st.povs.length / cols);
  st.touchpads.forEach((fingers, i) => {
    const x = X(40),
      y = Y(30 + (row + i * 2) * 100),
      pw = 360 * k,
      ph = 180 * k;
    ctx.beginPath();
    ctx.roundRect(x, y, pw, ph, 8 * k);
    ctx.fillStyle = theme.canvas;
    ctx.fill();
    ctx.strokeStyle = theme.border;
    ctx.stroke();
    drawFingers(ctx, fingers, x, y, pw, ph);
    const down = fingers.filter((f) => f.down);
    hit(x + pw / 2, y + ph / 2, pw / 2, ph / 2, [`Touchpad ${i}`, down.length ? down.map((f) => `${f.x.toFixed(2)}, ${f.y.toFixed(2)}`).join(" · ") : "not touched"]);
  });
  return tip;
}
