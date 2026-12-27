import { useMemo } from "react";
import type { Pane } from "../core/layout.ts";
import type { LogData } from "../core/source.ts";
import { useStudio } from "../store";
import { useCanvas } from "./canvas";
import { SignalChips } from "./SignalChips";
import { viewTime } from "../timeSelection";

interface Ligament {
  path: string;
  children: Ligament[];
}
interface Root {
  path: string;
  ligaments: Ligament[];
}
interface Mechanism {
  prefix: string;
  roots: Root[];
}

/** Reads a WPILib Mechanism2d (as NetworkTables or AdvantageKit log it) from the entries under `prefix`. */
export function mechanismOf(log: LogData, prefix: string): Mechanism | null {
  const names = new Set(log.entries.filter((e) => e.name.startsWith(prefix + "/")).map((e) => e.name.slice(prefix.length + 1)));
  if (!names.size) return null;
  const ligamentsUnder = (base: string): Ligament[] => {
    const out: Ligament[] = [];
    for (const n of names) {
      if (!n.endsWith("/angle")) continue;
      const path = n.slice(0, -"/angle".length);
      const parent = path.slice(0, path.lastIndexOf("/"));
      if (parent === base && names.has(`${path}/length`)) out.push({ path, children: ligamentsUnder(path) });
    }
    return out;
  };
  const roots: Root[] = [];
  for (const n of names) {
    // WPILib 2027 logs a root's place as one `position`; earlier years as `x` and `y`.
    const [path, field, ...deeper] = n.split("/");
    if (!deeper.length && (field === "position" || (field === "x" && names.has(`${path}/y`)))) roots.push({ path, ligaments: ligamentsUnder(path) });
  }
  return roots.length ? { prefix, roots } : null;
}

/** Where a root is at `time`, in the mechanism's units. */
export function rootPosition(log: LogData, root: string, time: number): [number, number] {
  const p = log.valueAt(`${root}/position`, time);
  const [x, y] = Array.isArray(p) ? p : [log.valueAt(`${root}/x`, time), log.valueAt(`${root}/y`, time)];
  return [Number(x) || 0, Number(y) || 0];
}

export function MechanismView({ pane }: { pane: Pane }) {
  const log = useStudio((s) => s.log);
  const mechanisms = useMemo(() => (log ? pane.signals.filter((s) => !s.hidden).flatMap((s) => mechanismOf(log, s.id) ?? []) : []), [log, pane.signals]);
  const { ref } = useCanvas(
    (ctx, w, h, theme) => {
      const s = useStudio.getState();
      if (!s.log || !mechanisms.length) return;
      const log = s.log;
      const value = (path: string) => log.valueAt(path, viewTime(s));
      mechanisms.forEach((m, k) => {
        const slotW = w / mechanisms.length;
        const dims = value(`${m.prefix}/dims`);
        const [mw, mh] = Array.isArray(dims) && dims.length >= 2 ? (dims as number[]) : [3, 3];
        const scale = Math.min((slotW - 24) / mw, (h - 24) / mh);
        const ox = k * slotW + (slotW - mw * scale) / 2,
          oy = (h + mh * scale) / 2;
        const bg = value(`${m.prefix}/backgroundColor`);
        ctx.fillStyle = typeof bg === "string" && bg !== "#000020" ? bg : theme.canvas;
        ctx.fillRect(ox, oy - mh * scale, mw * scale, mh * scale);
        ctx.strokeStyle = theme.border;
        ctx.strokeRect(ox, oy - mh * scale, mw * scale, mh * scale);
        const draw = (lig: Ligament, x: number, y: number, base: number) => {
          const p = `${m.prefix}/${lig.path}`;
          const angle = base + (Number(value(`${p}/angle`)) || 0);
          const length = Number(value(`${p}/length`)) || 0;
          const color = value(`${p}/color`);
          const weight = Number(value(`${p}/weight`)) || 6;
          const ex = x + Math.cos((angle * Math.PI) / 180) * length,
            ey = y + Math.sin((angle * Math.PI) / 180) * length;
          ctx.strokeStyle = typeof color === "string" && color ? color : theme.accent;
          ctx.lineWidth = Math.max(2, weight * 0.75);
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(ox + x * scale, oy - y * scale);
          ctx.lineTo(ox + ex * scale, oy - ey * scale);
          ctx.stroke();
          for (const c of lig.children) draw(c, ex, ey, angle);
        };
        for (const r of m.roots) {
          const [x, y] = rootPosition(log, `${m.prefix}/${r.path}`, viewTime(s));
          for (const lig of r.ligaments) draw(lig, x, y, 0);
          ctx.fillStyle = theme.text;
          ctx.beginPath();
          ctx.arc(ox + x * scale, oy - y * scale, 3, 0, Math.PI * 2);
          ctx.fill();
        }
      });
    },
    (s) => [s.log, viewTime(s)],
    [mechanisms],
  );
  return (
    <div className="st-graph">
      <SignalChips pane={pane} compact />
      <div className="st-graph-plot">
        <canvas ref={ref} className="st-canvas" aria-label="Mechanism" />
        {!mechanisms.length && <div className="st-empty-hint">Drag a Mechanism2d folder here (the table with dims and ligaments)</div>}
      </div>
    </div>
  );
}
