import { usePreview } from "../previewStore";
import type { SuiteState } from "../useSuiteProject";

/** The previewed robot on the field (field coordinates, y flipped). */
export function PreviewRobot({ s }: { s: SuiteState }) {
  const pose = usePreview(s.preview, (p) => p.frame.pose);
  const { robot, field } = s.project;
  return (
    <g
      transform={`translate(${pose.x},${field.height - pose.y}) rotate(${(-pose.heading * 180) / Math.PI})`}
      style={{ pointerEvents: "none" }}
    >
      <rect
        x={-robot.length / 2}
        y={-robot.width / 2}
        width={robot.length}
        height={robot.width}
        rx=".1"
        fill="var(--mx-path-soft)"
        stroke="var(--mx-path)"
        strokeWidth=".04"
      />
      <path d="M-.12,-.17 L.15,0 L-.12,.17" fill="none" stroke="var(--mx-path)" strokeWidth=".055" />
      <path
        d={`M${robot.length / 2},${-robot.width / 2 + 0.1} V${robot.width / 2 - 0.1}`}
        stroke="var(--mx-path)"
        strokeWidth=".08"
      />
    </g>
  );
}

/** The poses driven so far, behind the robot. */
export function PreviewTrail({ s }: { s: SuiteState }) {
  const { frames, cursor } = usePreview(s.preview, (p) => p);
  if (cursor < 1) return null;
  return (
    <polyline
      className="mx-trail"
      points={frames.slice(0, cursor + 1).map((f) => `${f.pose.x},${s.project.field.height - f.pose.y}`).join(" ")}
      fill="none"
      stroke="var(--mx-trail)"
      strokeWidth=".09"
      strokeLinecap="round"
      strokeLinejoin="round"
      pointerEvents="none"
    />
  );
}
