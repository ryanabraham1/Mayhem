import { RotateCcw, RotateCw } from "lucide-react";
import { AssignFooter, SWERVE_GROUPS } from "./AssignFooter";
import { SetupPopover } from "./SetupPopover";
import type { Pane, PaneSignal } from "../core/layout.ts";
import { chassisSpeeds, moduleStates, poses2 } from "../core/geometry.ts";
import { arrangeModules, describeArrangement, frameBox, normalizedSpeed, SWERVE_ARRANGEMENTS } from "../core/swerve.ts";
import { useStudio } from "../store";
import { useCanvas } from "./canvas";
import { SignalChips } from "./SignalChips";
import type { MenuItem } from "../Menu";
import { setSignalOptions } from "../signalOptions";
import "../studio-nav.css";
import { viewTime } from "../timeSelection";

const CHASSIS = /^struct:Chassis(Speeds|Velocities)$/;

/** Swerve module states as arrows on the chassis (front left, front right, back left, back right), chassis
 * speeds as a vector, and the robot's heading when a rotation or pose signal is added. As AdvantageScope's
 * swerve tab: max speed scales the arrows, the frame takes the robot's size, the view rotates in 90° steps,
 * and each module signal can put its modules at other corners (arrangement). */
export function SwerveView({ pane }: { pane: Pane }) {
  const o = pane.options ?? {};
  const maxSpeed = Number(o.maxSpeed ?? 4.5);
  const sizeX = Number(o.sizeX ?? 0.65);
  const sizeY = Number(o.sizeY ?? 0.65);
  // Which way the robot's front points on screen, degrees counterclockwise from right (90: up, the default).
  const orientation = Number(o.orientation ?? 90);
  const set = (patch: Record<string, number>) => useStudio.getState().updatePane(pane.id, (p) => ({ ...p, options: { ...p.options, ...patch } }));
  const { ref } = useCanvas(
    (ctx, w, h, theme) => {
      const s = useStudio.getState();
      const log = s.log;
      // As large as fits: a module's full-speed arrow pointing out of a corner still stays inside the pane.
      const size = Math.min(w, h) * 0.5;
      const k = Math.max(0.8, size / 160);
      const cx = w / 2,
        cy = h / 2;
      let heading = 0;
      const arrows: { color: string; modules: ReturnType<typeof moduleStates> }[] = [];
      let speeds: { color: string; v: NonNullable<ReturnType<typeof chassisSpeeds>> } | null = null;
      if (log)
        for (const sig of pane.signals.filter((x) => !x.hidden)) {
          const value = log.valueAt(sig.id, viewTime(s));
          const type = log.signal(sig.id)?.type ?? "";
          if (type === "struct:Rotation2d" || type === "double" || type === "float") heading = typeof value === "number" ? value * (/deg/i.test(sig.id) ? Math.PI / 180 : 1) : ((value as { value?: number })?.value ?? 0);
          else if (type === "struct:Pose2d" || type === "struct:Pose3d" || type === "struct:Rotation3d") heading = poses2(value)[0]?.rot ?? heading;
          else if (CHASSIS.test(type)) {
            const v = chassisSpeeds(value);
            if (v) speeds = { color: sig.color ?? theme.accent, v };
          } else {
            const modules = arrangeModules(moduleStates(value, sig.id), sig.options?.arrangement as string | undefined);
            if (modules.length) arrows.push({ color: sig.color ?? theme.accent, modules });
          }
        }
      const frame = frameBox(sizeX, sizeY, size);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-heading - ((orientation - 90) * Math.PI) / 180);
      // Chassis.
      ctx.fillStyle = theme.canvas;
      ctx.strokeStyle = theme.border;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-frame.width / 2, -frame.length / 2, frame.width, frame.length, 10 * k);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = theme.accent;
      ctx.beginPath();
      ctx.moveTo(0, -frame.length / 2 - 2 * k);
      ctx.lineTo(-10 * k, -frame.length / 2 + 12 * k);
      ctx.lineTo(10 * k, -frame.length / 2 + 12 * k);
      ctx.closePath();
      ctx.fill();
      // Front is up; WPILib order FL, FR, BL, BR.
      const corners: [number, number][] = [
        [-1, -1],
        [1, -1],
        [-1, 1],
        [1, 1],
      ];
      const radius = Math.min(frame.width, frame.length) * 0.11;
      for (const [i, [dx, dy]] of corners.entries()) {
        const mx = dx * (frame.width / 2 - radius * 1.25),
          my = dy * (frame.length / 2 - radius * 1.25);
        ctx.strokeStyle = theme.faint;
        ctx.lineWidth = k;
        ctx.beginPath();
        ctx.arc(mx, my, radius, 0, Math.PI * 2);
        ctx.stroke();
        for (const a of arrows) {
          const m = a.modules[i];
          if (!m) continue;
          if (m.angleOnly) {
            // A module position: the wheel's direction across its circle, no speed arrow.
            const [ux, uy] = [-Math.sin(m.angle) * radius, -Math.cos(m.angle) * radius];
            ctx.strokeStyle = a.color;
            ctx.lineWidth = 3 * k;
            ctx.lineCap = "round";
            ctx.beginPath();
            ctx.moveTo(mx - ux, my - uy);
            ctx.lineTo(mx + ux, my + uy);
            ctx.stroke();
            continue;
          }
          const len = Math.abs(normalizedSpeed(m.speed, maxSpeed)) * size * 0.4;
          const dir = m.angle + (m.speed < 0 ? Math.PI : 0);
          // Robot frame: +x forward (screen up), +y left (screen left).
          const ex = mx - Math.sin(dir) * len,
            ey = my - Math.cos(dir) * len;
          ctx.strokeStyle = a.color;
          ctx.fillStyle = a.color;
          ctx.lineWidth = 3 * k;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(mx, my);
          ctx.lineTo(ex, ey);
          ctx.stroke();
          const ang = Math.atan2(ey - my, ex - mx);
          ctx.beginPath();
          ctx.moveTo(ex + Math.cos(ang) * 6 * k, ey + Math.sin(ang) * 6 * k);
          ctx.lineTo(ex + Math.cos(ang + 2.4) * 8 * k, ey + Math.sin(ang + 2.4) * 8 * k);
          ctx.lineTo(ex + Math.cos(ang - 2.4) * 8 * k, ey + Math.sin(ang - 2.4) * 8 * k);
          ctx.closePath();
          ctx.fill();
        }
      }
      if (speeds) {
        const { vx, vy, omega } = speeds.v;
        const len = normalizedSpeed(Math.hypot(vx, vy), maxSpeed) * size * 0.5;
        const ang = Math.atan2(vy, vx);
        ctx.strokeStyle = speeds.color;
        ctx.lineWidth = 4 * k;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(-Math.sin(ang) * len, -Math.cos(ang) * len);
        ctx.stroke();
        ctx.lineWidth = 3 * k;
        ctx.beginPath();
        ctx.arc(0, 0, size * 0.16, -Math.PI / 2, -Math.PI / 2 - Math.max(-Math.PI * 1.8, Math.min(Math.PI * 1.8, omega * 0.4)), omega > 0);
        ctx.stroke();
      }
      ctx.restore();
    },
    (s) => [s.log, viewTime(s)],
    [pane, maxSpeed, sizeX, sizeY, orientation],
  );
  const log = useStudio((s) => s.log);
  const isModules = (sig: PaneSignal) => {
    const type = log?.signal(sig.id)?.type ?? "";
    return /SwerveModule(State|Velocity|Position)\[\]$/.test(type) || type === "double[]" || type === "float[]";
  };
  const arrangementMenu = (sig: PaneSignal): MenuItem[] =>
    isModules(sig)
      ? [
          { separator: true },
          ...SWERVE_ARRANGEMENTS.map((a) => ({
            label: `Modules ${describeArrangement(a)}`,
            checked: (sig.options?.arrangement ?? "0,1,2,3") === a,
            run: () => setSignalOptions(pane.id, sig.id, { arrangement: a === "0,1,2,3" ? undefined : a }),
          })),
        ]
      : [];
  const number = (key: string, value: number, label: string, unit: string, min: number, step: number) => (
    <label className="st-setup-field">
      <span>{label}</span>
      <span className="st-setup-input">
        <input
          type="number"
          min={min}
          step={step}
          defaultValue={value}
          key={`${key}:${value}`}
          aria-label={label}
          onBlur={(e) => {
            const v = Number(e.target.value);
            set({ [key]: v > 0 ? v : min });
          }}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        />
        <span className="st-unit">{unit}</span>
      </span>
    </label>
  );
  const front = Math.round(orientation / 90) % 4;
  return (
    <div className="st-graph st-swerve">
      <div className="st-tools" role="group" aria-label="Swerve options">
        <button className="st-icon-btn st-tool-secondary" aria-label="Rotate view counterclockwise" title="Rotate 90° counterclockwise" onClick={() => set({ orientation: (orientation + 90) % 360 })}>
          <RotateCcw size={15} />
        </button>
        <span className="st-tools-text" title="Where the robot's front points" aria-label={`Front points ${["right", "up", "left", "down"][front]}`}>
          Front {["→", "↑", "←", "↓"][front]}
        </span>
        <button className="st-icon-btn st-tool-secondary" aria-label="Rotate view clockwise" title="Rotate 90° clockwise" onClick={() => set({ orientation: (orientation + 270) % 360 })}>
          <RotateCw size={15} />
        </button>
        <SetupPopover summary={`${maxSpeed} m/s · ${sizeX} × ${sizeY} m`}>
          {number("maxSpeed", maxSpeed, "Max speed", "m/s", 0.1, 0.1)}
          {number("sizeX", sizeX, "Frame length (front to back)", "m", 0.1, 0.01)}
          {number("sizeY", sizeY, "Frame width (side to side)", "m", 0.1, 0.01)}
        </SetupPopover>
      </div>
      <SignalChips pane={pane} extraMenu={arrangementMenu} />
      <div className="st-graph-plot">
        <canvas ref={ref} className="st-canvas" aria-label="Swerve module states" />
      </div>
      {!pane.signals.length && <AssignFooter text="Drop module states or choose signals" groups={SWERVE_GROUPS} pick={(id) => useStudio.getState().addSignal(pane.id, { id })} />}
    </div>
  );
}
