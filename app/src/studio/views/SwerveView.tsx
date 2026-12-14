import type { Pane } from "../core/layout.ts";
import { chassisSpeeds, moduleStates, poses2 } from "../core/geometry.ts";
import { useStudio } from "../store";
import { useCanvas } from "./canvas";
import { SignalChips } from "./SignalChips";

/** Swerve module states as arrows on the chassis (front left, front right, back left, back right), chassis
 * speeds as a vector, and the robot's heading when a rotation or pose signal is added. */
export function SwerveView({ pane }: { pane: Pane }) {
  const maxSpeed = Number(pane.options?.maxSpeed ?? 4.5);
  const { ref } = useCanvas(
    (ctx, w, h, theme) => {
      const s = useStudio.getState();
      const log = s.log;
      const size = Math.min(w, h) * 0.42;
      const cx = w / 2,
        cy = h / 2;
      let heading = 0;
      const arrows: { color: string; modules: ReturnType<typeof moduleStates> }[] = [];
      let speeds: { color: string; v: NonNullable<ReturnType<typeof chassisSpeeds>> } | null = null;
      if (log)
        for (const sig of pane.signals.filter((x) => !x.hidden)) {
          const value = log.valueAt(sig.id, s.time);
          const type = log.signal(sig.id)?.type ?? "";
          if (type === "struct:Rotation2d" || type === "double" || type === "float") heading = typeof value === "number" ? value * (/deg/i.test(sig.id) ? Math.PI / 180 : 1) : ((value as { value?: number })?.value ?? 0);
          else if (type === "struct:Pose2d" || type === "struct:Pose3d") heading = poses2(value)[0]?.rot ?? heading;
          else if (type === "struct:ChassisSpeeds") {
            const v = chassisSpeeds(value);
            if (v) speeds = { color: sig.color ?? theme.accent, v };
          } else {
            const modules = moduleStates(value, sig.id);
            if (modules.length) arrows.push({ color: sig.color ?? theme.accent, modules });
          }
        }
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-heading);
      // Chassis.
      ctx.fillStyle = theme.canvas;
      ctx.strokeStyle = theme.border;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-size / 2, -size / 2, size, size, 10);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = theme.accent;
      ctx.beginPath();
      ctx.moveTo(0, -size / 2 - 2);
      ctx.lineTo(-10, -size / 2 + 12);
      ctx.lineTo(10, -size / 2 + 12);
      ctx.closePath();
      ctx.fill();
      // Front is up; WPILib order FL, FR, BL, BR.
      const corners: [number, number][] = [
        [-1, -1],
        [1, -1],
        [-1, 1],
        [1, 1],
      ];
      const inset = size * 0.36;
      for (const [i, [dx, dy]] of corners.entries()) {
        const mx = dx * inset,
          my = dy * inset;
        ctx.strokeStyle = theme.faint;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(mx, my, size * 0.11, 0, Math.PI * 2);
        ctx.stroke();
        for (const a of arrows) {
          const m = a.modules[i];
          if (!m) continue;
          const len = Math.min(1.2, Math.abs(m.speed) / maxSpeed) * size * 0.4;
          const dir = m.angle + (m.speed < 0 ? Math.PI : 0);
          // Robot frame: +x forward (screen up), +y left (screen left).
          const ex = mx - Math.sin(dir) * len,
            ey = my - Math.cos(dir) * len;
          ctx.strokeStyle = a.color;
          ctx.fillStyle = a.color;
          ctx.lineWidth = 3;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(mx, my);
          ctx.lineTo(ex, ey);
          ctx.stroke();
          const ang = Math.atan2(ey - my, ex - mx);
          ctx.beginPath();
          ctx.moveTo(ex + Math.cos(ang) * 6, ey + Math.sin(ang) * 6);
          ctx.lineTo(ex + Math.cos(ang + 2.4) * 8, ey + Math.sin(ang + 2.4) * 8);
          ctx.lineTo(ex + Math.cos(ang - 2.4) * 8, ey + Math.sin(ang - 2.4) * 8);
          ctx.closePath();
          ctx.fill();
        }
      }
      if (speeds) {
        const { vx, vy, omega } = speeds.v;
        const len = Math.min(1.5, Math.hypot(vx, vy) / maxSpeed) * size * 0.5;
        const ang = Math.atan2(vy, vx);
        ctx.strokeStyle = speeds.color;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(-Math.sin(ang) * len, -Math.cos(ang) * len);
        ctx.stroke();
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(0, 0, size * 0.16, -Math.PI / 2, -Math.PI / 2 - Math.max(-Math.PI * 1.8, Math.min(Math.PI * 1.8, omega * 0.4)), omega > 0);
        ctx.stroke();
      }
      ctx.restore();
    },
    (s) => [s.log, s.time],
    [pane, maxSpeed],
  );
  return (
    <div className="st-graph">
      <SignalChips pane={pane} />
      <div className="st-graph-plot">
        <canvas ref={ref} className="st-canvas" aria-label="Swerve module states" />
        {!pane.signals.length && <div className="st-empty-hint">Drag SwerveModuleState[] signals here, plus a rotation or ChassisSpeeds</div>}
      </div>
    </div>
  );
}
