import { memo, useMemo, useRef, useState } from "react";
import { plotSeries } from "../core/plot.ts";
import { valueAt, type Channel, type Finding } from "../core/analysis.ts";

const VW = 1000,
  VH = 220,
  L = 44,
  R = 12,
  T = 12,
  B = 26;

const yAt = (v: number, { min, max }: { min: number; max: number }) => T + (1 - (v - min) / (max - min)) * (VH - T - B);

/** A signal's line on the graph (empty when it has nothing to graph), and the values its axis spans. */
function drawSeries(channel: Channel | undefined, span: number, include?: number) {
  const series = plotSeries(channel);
  let { min, max } = series;
  if (include !== undefined) {
    min = Math.min(min, include);
    max = Math.max(max, include);
  }
  if (max - min < 1e-9) {
    min -= 1;
    max += 1;
  }
  const pad = (max - min) * 0.08;
  const range = { min: min - pad, max: max + pad };
  const path = series.samples
    .map((p, i) => `${i ? "L" : "M"}${(L + (p.time / span) * (VW - L - R)).toFixed(1)},${yAt(Number(p.value), range).toFixed(1)}`)
    .join("");
  return { ...range, path };
}

export function SignalChart({
  channel,
  overlay,
  duration,
  cursor,
  seek,
  findings = [],
  threshold,
  unit,
  label = "Recorded signal graph",
}: {
  channel?: Channel;
  overlay?: Channel;
  duration: number;
  cursor: number;
  seek: (time: number) => void;
  findings?: Finding[];
  threshold?: { value: number; label: string };
  unit?: string;
  label?: string;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const span = Math.max(duration, 0.001);
  const x = (t: number) => L + (t / span) * (VW - L - R);
  // The cursor moves on every frame of playback; the graph behind it is worked out once.
  const main = useMemo(() => drawSeries(channel, span, threshold?.value), [channel, span, threshold?.value]);
  const overlaid = useMemo(() => drawSeries(overlay, span), [overlay, span]);
  const y = (v: number) => yAt(v, main);
  const timeAt = (clientX: number) => {
    const box = svg.current?.getBoundingClientRect();
    if (!box) return 0;
    const px = ((clientX - box.left) / box.width) * VW;
    return Math.max(0, Math.min(span, ((px - L) / (VW - L - R)) * span));
  };
  if (!main.path)
    return (
      <div className="mx-chart-empty">
        {channel?.samples.length ? "This signal isn't numeric, so it can't be graphed." : "No samples recorded for this signal."}
      </div>
    );
  const ticks = [main.min, (main.min + main.max) / 2, main.max];
  const shown = hover ?? cursor;
  const value = valueAt(channel, shown);
  return (
    <div className="mx-chart">
      <div className="mx-chart-readout">
        <code>
          {typeof value === "number" ? value.toFixed(2) : String(value ?? "—")}
          {unit && <small>{unit}</small>}
        </code>
        <span>at {shown.toFixed(2)} s</span>
        {overlay && (
          <span className="mx-chart-overlay-key">
            <i /> {overlay.name}: {String(valueAt(overlay, shown) ?? "—")}
          </span>
        )}
      </div>
      <svg
        ref={svg}
        viewBox={`0 0 ${VW} ${VH}`}
        preserveAspectRatio="none"
        aria-label={label}
        role="img"
        onPointerMove={(e) => {
          setHover(timeAt(e.clientX));
          // Dragging with the button down scrubs, as on the timeline.
          if (e.buttons & 1 && e.currentTarget.hasPointerCapture?.(e.pointerId)) seek(timeAt(e.clientX));
        }}
        onPointerLeave={() => setHover(null)}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture?.(e.pointerId);
          seek(timeAt(e.clientX));
        }}
      >
        {findings.map((f) => (
          <rect
            key={f.id}
            className={`mx-chart-span is-${f.severity}`}
            x={x(f.start)}
            y={T}
            width={Math.max(2, x(f.end) - x(f.start))}
            height={VH - T - B}
          />
        ))}
        {ticks.map((t, i) => (
          <g key={i}>
            <line className="mx-chart-grid" x1={L} x2={VW - R} y1={y(t)} y2={y(t)} />
            <text className="mx-chart-tick" x={L - 6} y={y(t) + 4} textAnchor="end">
              {Math.abs(t) >= 100 ? t.toFixed(0) : t.toFixed(1)}
            </text>
          </g>
        ))}
        {threshold && (
          <g>
            <line className="mx-chart-threshold" x1={L} x2={VW - R} y1={y(threshold.value)} y2={y(threshold.value)} />
            <text className="mx-chart-tick is-threshold" x={VW - R - 4} y={y(threshold.value) - 5} textAnchor="end">
              {threshold.label}
            </text>
          </g>
        )}
        {overlaid.path && <path className="mx-chart-overlay" d={overlaid.path} vectorEffect="non-scaling-stroke" />}
        <path className="mx-chart-line" d={main.path} vectorEffect="non-scaling-stroke" />
        <line className="mx-chart-cursor" x1={x(cursor)} x2={x(cursor)} y1={T} y2={VH - B} vectorEffect="non-scaling-stroke" />
        {hover !== null && (
          <line className="mx-chart-hover" x1={x(hover)} x2={x(hover)} y1={T} y2={VH - B} vectorEffect="non-scaling-stroke" />
        )}
        <text className="mx-chart-tick" x={L} y={VH - 6}>
          0 s
        </text>
        <text className="mx-chart-tick" x={VW - R} y={VH - 6} textAnchor="end">
          {duration.toFixed(1)} s
        </text>
      </svg>
    </div>
  );
}

const percent = (t: number, span: number) => `${(t / span) * 100}%`;

/** Only the cursor moves during playback; a bad log can have hundreds of these. */
const TimelineMarks = memo(function TimelineMarks({
  findings,
  span,
  seek,
}: {
  findings: Finding[];
  span: number;
  seek: (time: number, finding?: Finding) => void;
}) {
  return findings.map((f) => (
    <button
      key={f.id}
      className={`mx-timeline-mark is-${f.severity}`}
      style={{ left: percent(f.start, span), width: `max(6px, ${percent(f.end - f.start, span)})` }}
      title={`${f.title} · ${f.start.toFixed(1)} s`}
      aria-label={`${f.title} at ${f.start.toFixed(1)} seconds`}
      onPointerDown={(e) => {
        e.stopPropagation();
        seek(f.start, f);
      }}
    />
  ));
});

/** A compact strip showing where each finding happens across the recording. */
export function FindingTimeline({
  findings,
  duration,
  cursor,
  seek,
}: {
  findings: Finding[];
  duration: number;
  cursor: number;
  seek: (time: number, finding?: Finding) => void;
}) {
  const span = Math.max(duration, 0.001);
  return (
    <div
      className="mx-timeline"
      role="slider"
      aria-label="Recording time"
      aria-valuemin={0}
      aria-valuemax={duration}
      aria-valuenow={cursor}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") seek(Math.min(duration, cursor + 1));
        if (e.key === "ArrowLeft") seek(Math.max(0, cursor - 1));
      }}
      // Press and drag to scrub: the pointer stays captured, so the cursor follows it past the strip's ends.
      onPointerDown={(e) => {
        const el = e.currentTarget;
        const at = (x: number) => {
          const box = el.getBoundingClientRect();
          return Math.min(duration, Math.max(0, ((x - box.left) / box.width) * span));
        };
        el.setPointerCapture?.(e.pointerId);
        seek(at(e.clientX));
        const move = (ev: PointerEvent) => seek(at(ev.clientX));
        const up = () => {
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", up);
          el.removeEventListener("pointercancel", up);
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", up);
        el.addEventListener("pointercancel", up);
      }}
    >
      <TimelineMarks findings={findings} span={span} seek={seek} />
      <span className="mx-timeline-cursor" style={{ left: percent(cursor, span) }} />
    </div>
  );
}
