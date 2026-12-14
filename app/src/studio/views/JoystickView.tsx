import { useMemo } from "react";
import type { Pane } from "../core/layout.ts";
import type { LogData } from "../core/source.ts";
import { useStudio } from "../store";
import { useCanvas } from "./canvas";

/** Where a log keeps driver station joystick `n`: WPILib DataLogManager or AdvantageKit names. */
export function joystickSources(log: LogData, n: number) {
  const find = (...names: string[]) => names.find((name) => log.entry(name));
  return {
    axes: find(`DS:joystick${n}/axes`, `/DriverStation/Joystick${n}/AxisValues`),
    buttons: find(`DS:joystick${n}/buttons`, `/DriverStation/Joystick${n}/ButtonValues`),
    buttonCount: find(`/DriverStation/Joystick${n}/ButtonCount`),
    povs: find(`DS:joystick${n}/povs`, `/DriverStation/Joystick${n}/POVs`),
  };
}

export function JoystickView({ pane }: { pane: Pane }) {
  const log = useStudio((s) => s.log);
  const index = Number(pane.options?.joystick ?? 0);
  const src = useMemo(() => (log ? joystickSources(log, index) : null), [log, index]);
  const { ref } = useCanvas(
    (ctx, w, h, theme) => {
      const s = useStudio.getState();
      if (!s.log || !src) return;
      const axesValue = src.axes ? s.log.valueAt(src.axes, s.time) : undefined;
      const axes = Array.isArray(axesValue) ? (axesValue as number[]) : [];
      const raw = src.buttons ? s.log.valueAt(src.buttons, s.time) : undefined;
      let buttons: boolean[] = [];
      if (Array.isArray(raw)) buttons = raw as boolean[];
      else if (typeof raw === "number") {
        const count = Number(src.buttonCount ? s.log.valueAt(src.buttonCount, s.time) : 12) || 12;
        buttons = Array.from({ length: count }, (_, i) => ((raw >> i) & 1) === 1);
      }
      const povValue = src.povs ? s.log.valueAt(src.povs, s.time) : undefined;
      const pov = Array.isArray(povValue) ? Number(povValue[0]) : -1;
      ctx.font = `11px ${theme.mono}`;
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      const stick = (cx: number, cy: number, r: number, x: number, y: number, label: string) => {
        ctx.strokeStyle = theme.border;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = theme.accent;
        ctx.beginPath();
        ctx.arc(cx + (x || 0) * r, cy + (y || 0) * r, Math.max(5, r * 0.18), 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = theme.muted;
        ctx.fillText(label, cx, cy + r + 14);
      };
      const r = Math.min(w / 7, h / 4.5);
      const top = 16 + r;
      stick(w * 0.25, top, r, axes[0], axes[1], "Left stick");
      stick(w * 0.75, top, r, axes[4], axes[5], "Right stick");
      // Every axis as a bar.
      const barTop = top + r + 32;
      const barW = Math.min(46, (w - 32) / Math.max(1, axes.length) - 8);
      axes.forEach((v, i) => {
        const x = 16 + i * (barW + 8);
        const bh = Math.max(24, h * 0.18);
        ctx.fillStyle = theme.canvas;
        ctx.fillRect(x, barTop, barW, bh);
        ctx.fillStyle = theme.accent;
        const mid = barTop + bh / 2;
        ctx.fillRect(x, Math.min(mid, mid - (v * bh) / 2), barW, Math.abs((v * bh) / 2));
        ctx.fillStyle = theme.muted;
        ctx.fillText(`A${i} ${v.toFixed(2)}`, x + barW / 2, barTop + bh + 10);
      });
      // Buttons.
      const by = barTop + Math.max(24, h * 0.18) + 36;
      const br = Math.min(13, (w - 32) / Math.max(1, buttons.length) / 2 - 3);
      buttons.forEach((on, i) => {
        const x = 16 + br + i * (br * 2 + 6);
        ctx.fillStyle = on ? theme.green : theme.canvas;
        ctx.strokeStyle = on ? theme.green : theme.border;
        ctx.beginPath();
        ctx.arc(x, by, br, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = on ? theme.panel : theme.muted;
        ctx.fillText(String(i + 1), x, by);
      });
      // POV.
      if (src.povs) {
        const px = w - 50,
          py = by + 40;
        ctx.strokeStyle = theme.border;
        ctx.beginPath();
        ctx.arc(px, py, 22, 0, Math.PI * 2);
        ctx.stroke();
        if (pov >= 0) {
          const a = ((pov - 90) * Math.PI) / 180;
          ctx.fillStyle = theme.accent;
          ctx.beginPath();
          ctx.arc(px + Math.cos(a) * 15, py + Math.sin(a) * 15, 6, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = theme.muted;
        ctx.fillText(`POV ${pov}`, px, py + 34);
      }
    },
    (s) => [s.log, s.time],
    [src],
  );
  const missing = log && src && !src.axes && !src.buttons;
  return (
    <div className="st-graph">
      <div className="st-pane-options">
        <label>
          Joystick
          <select
            value={index}
            onChange={(e) => useStudio.getState().updatePane(pane.id, (p) => ({ ...p, options: { ...p.options, joystick: Number(e.target.value) } }))}
            aria-label="Joystick"
          >
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <option key={i} value={i}>
                {i}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="st-graph-plot">
        <canvas ref={ref} className="st-canvas" aria-label="Joystick inputs" />
        {missing && <div className="st-empty-hint">This log has no driver station data for joystick {index}</div>}
      </div>
    </div>
  );
}
