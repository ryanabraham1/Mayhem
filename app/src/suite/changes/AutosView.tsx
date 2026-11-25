import { useState } from "react";
import { Navigation } from "lucide-react";
import { FieldArt, type FieldDrawing } from "../FieldArt";
import { seasonOf } from "../core/seasons.ts";
import type { DrivenPath, RoutineDiff } from "../core/review/autos.ts";
import type { ReviewReport } from "../core/review/report.ts";
import { Badge, EmptyState, Segmented, Stat, type Tone } from "../ui";
import { speedColor, speedRunsFor } from "../FieldView";

type Show = "both" | "before" | "after";
const TONE: Record<string, Tone> = { added: "good", removed: "bad", changed: "warn", same: "neutral" };
const points = (field: FieldDrawing, p: DrivenPath) => p.poses.map((q) => `${q.x.toFixed(3)},${(field.width - q.y).toFixed(3)}`).join(" ");

function Robot({ field, pose, className }: { field: FieldDrawing; pose: { x: number; y: number; heading: number }; className: string }) {
  return (
    <g className={className} transform={`translate(${pose.x},${field.width - pose.y}) rotate(${(-pose.heading * 180) / Math.PI})`}>
      <rect x="-.42" y="-.42" width=".84" height=".84" rx=".06" />
      <path d="M-.12,-.17 L.15,0 L-.12,.17" fill="none" />
    </g>
  );
}

/** The path colored by speed, red (slow) to green (fast), like the Autos editor; plain when the review has no speeds. */
function SpeedPath({ field, path, max, className }: { field: FieldDrawing; path: DrivenPath; max: number; className: string }) {
  if (!path.speeds) return <polyline className={className} points={points(field, path)} />;
  const runs = speedRunsFor(path.poses.map((p, i) => ({ x: p.x, y: p.y, speed: path.speeds![i] ?? 0 })), max);
  return (
    <g className={`${className} is-speed`}>
      {runs.map((run, i) => (
        <polyline key={i} points={run.points.map(([x, y]) => `${x.toFixed(3)},${(field.width - y).toFixed(3)}`).join(" ")} stroke={run.color} />
      ))}
    </g>
  );
}

const topSpeed = (r: RoutineDiff) => Math.max(0.5, ...(r.before?.speeds ?? []), ...(r.after?.speeds ?? []));

function Overlay({ field, r, show }: { field: FieldDrawing; r: RoutineDiff; show: Show }) {
  const max = topSpeed(r);
  return (
    <svg
      className="mx-replay-field mx-auto-overlay"
      viewBox={`-.3 -.3 ${field.length + 0.6} ${field.width + 0.6}`}
      aria-label={`${r.name}: old and new paths`}
    >
      <g aria-hidden="true" transform={`translate(0 ${field.width}) scale(1 -1)`}>
        <FieldArt field={field} hideFuel />
      </g>
      {r.before && show !== "after" && <SpeedPath field={field} path={r.before} max={max} className={`is-before${show === "before" ? " is-alone" : ""}`} />}
      {r.after && show !== "before" && <SpeedPath field={field} path={r.after} max={max} className="is-after" />}
      {r.before && show !== "after" && <Robot field={field} pose={r.before.end} className="mx-overlay-robot is-before" />}
      {r.after && show !== "before" && <Robot field={field} pose={r.after.end} className="mx-overlay-robot is-after" />}
    </svg>
  );
}

const stat = (b?: number, a?: number, unit = "") =>
  b === undefined ? `${a?.toFixed(1)}${unit}` : a === undefined ? `${b.toFixed(1)}${unit} → removed` : Math.abs(a - b) < 0.05 ? `${a.toFixed(1)}${unit}` : `${b.toFixed(1)} → ${a.toFixed(1)}${unit}`;

export function AutosView({ report, openSim }: { report: ReviewReport; openSim?: (scenario: string) => void }) {
  const field = seasonOf(report.field).field;
  const routines = report.routines.filter((x) => x.kind !== "same");
  const [picked, setPicked] = useState(routines[0]?.id);
  const [show, setShow] = useState<Show>("both");
  const r = routines.find((x) => x.id === picked) ?? routines[0];
  if (!routines.length)
    return (
      <EmptyState icon={Navigation} title="No autos changed" />
    );
  return (
    <div className="mx-autos-diff">
      <nav className="mx-rail" aria-label="Routines">
        {routines.map((x) => (
          <button key={x.id} type="button" className={x === r ? "is-active" : ""} onClick={() => setPicked(x.id)}>
            <span>{x.name}</span>
            <Badge tone={TONE[x.kind]}>{x.kind}</Badge>
          </button>
        ))}
      </nav>
      {r && (
        <div className="mx-autos-main">
          <div className="mx-autos-legend">
            <Segmented
              label="Which path"
              value={show}
              onChange={setShow}
              options={[
                { value: "both", label: "Before & after" },
                { value: "before", label: "Before" },
                { value: "after", label: "After" },
              ]}
            />
            <div className="mx-legend" aria-label="Legend">
              {show !== "after" && <span className="is-before">Before</span>}
              {show !== "before" && <span className="is-after">After</span>}
              {(r.before?.speeds || r.after?.speeds) && (
                <span className="mx-speed-scale" style={{ background: `linear-gradient(90deg, ${speedColor(0)}, ${speedColor(0.5)}, ${speedColor(1)})` }}>
                  <small>0</small>
                  <small>{topSpeed(r).toFixed(1)} m/s</small>
                </span>
              )}
            </div>
          </div>
          <Overlay field={field} r={r} show={show} />
          <div className="mx-stats">
            <Stat label="Drive time" value={stat(r.before?.time, r.after?.time, " s")} />
            <Stat label="Distance" value={stat(r.before?.distance, r.after?.distance, " m")} />
            <Stat
              label="Planned path"
              value={r.after ? (r.after.status === "completed" ? "Finishes" : r.after.status === "failed" ? "Fails" : "Doesn't finish") : "—"}
              tone={r.after?.status === "completed" ? "good" : "bad"}
            />
            {r.startMoved !== undefined && <Stat label="Start moved" value={r.startMoved.toFixed(2)} unit="m" tone="warn" />}
          </div>
          {r.steps.length > 0 ? (
            <ul className="mx-change-list">
              {r.steps.map((s) => (
                <li key={s.id} className={`is-${s.kind}`}>
                  <Badge tone={TONE[s.kind]}>{s.kind}</Badge> <strong>{s.name}</strong>
                  {s.details.length > 0 && <span className="mx-before-after"> · {s.details.join(" · ")}</span>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mx-help">No step changes: robot or path limits changed.</p>
          )}
          <p className="mx-help">
            The planned path: perfect driving, with actions skipped. The robot's code, physics and wheel slip, and time spent shooting, only show in the simulation.{" "}
            {openSim && (
              <button type="button" className="mx-link" onClick={() => openSim(`auto-${r.id}`)}>
                See it in sim
              </button>
            )}
          </p>
        </div>
      )}
    </div>
  );
}
