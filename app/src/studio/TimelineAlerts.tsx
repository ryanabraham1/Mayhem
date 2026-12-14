/** WPILib alerts on the timeline (DogLog's faults reach the viewer as these): a mark where each alert becomes
 * active, colored by level. Hover for the text, click to jump there. Alerts that start at nearly the same place
 * share one mark, colored by the most serious. */
import { useMemo, useState } from "react";
import { ALERT_LEVELS, alertGroups, alertSpans, type Alert } from "./core/graphData.ts";
import type { LogData } from "./core/source.ts";
import { useStudio } from "./store";
import { formatLogTime, usePrefs } from "./prefs";
import "./studio-doglog.css";

/** Marks closer than this (a fraction of the log) share one. */
const BUCKET = 0.004;

interface Mark {
  at: number;
  level: Alert["level"];
  alerts: Alert[];
}

/** Each alert's start in the log, grouped into marks. */
export function alertMarks(log: LogData): Mark[] {
  const all = alertGroups(log).flatMap((g) => alertSpans(log, g));
  const span = Math.max(1e-6, log.end - log.start);
  const buckets = new Map<number, Alert[]>();
  for (const a of all.sort((x, y) => x.start - y.start)) {
    const b = Math.round((a.start - log.start) / span / BUCKET);
    const list = buckets.get(b);
    if (list) list.push(a);
    else buckets.set(b, [a]);
  }
  return [...buckets.values()].map((alerts) => ({
    at: alerts[0].start,
    level: ALERT_LEVELS.find((l) => alerts.some((a) => a.level === l)) ?? "info",
    alerts,
  }));
}

const describe = (m: Mark, rel: (t: number) => string) =>
  m.alerts.length === 1 ? `${m.level[0].toUpperCase()}${m.level.slice(1)} alert at ${rel(m.at)}: ${m.alerts[0].text}` : `${m.alerts.length} alerts at ${rel(m.at)}: ${m.alerts.map((a) => a.text).join("; ")}`;

export function TimelineAlerts() {
  const log = useStudio((s) => s.log);
  const marks = useMemo(() => (log ? alertMarks(log) : []), [log]);
  const [tip, setTip] = useState<{ mark: Mark; x: number; y: number } | null>(null);
  // Times as the readout shows them (from zero, or the log's own clock).
  usePrefs((p) => p.timestamps);
  if (!log || !marks.length) return null;
  const rel = (t: number) => formatLogTime(t, log, 2);
  const span = Math.max(1e-6, log.end - log.start);
  return (
    <div className="st-tl-alerts" aria-label="Alerts on the timeline">
      {marks.map((m) => (
        <button
          key={`${m.at}:${m.alerts.length}`}
          className={`st-tl-alert is-${m.level}`}
          style={{ left: `${((m.at - log.start) / span) * 100}%` }}
          aria-label={describe(m, rel)}
          onPointerEnter={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setTip({ mark: m, x: r.left + r.width / 2, y: r.top });
          }}
          onPointerLeave={() => setTip(null)}
          onFocus={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setTip({ mark: m, x: r.left + r.width / 2, y: r.top });
          }}
          onBlur={() => setTip(null)}
          onClick={() => useStudio.getState().seek(m.at)}
        />
      ))}
      {tip && (
        <div className="st-tl-alert-tip" role="tooltip" style={{ left: tip.x, top: tip.y }}>
          {tip.mark.alerts.slice(0, 6).map((a, i) => (
            <div key={i}>
              <strong className={`is-${a.level}`}>{a.level}</strong>
              <span>{a.text}</span>
              <em>
                {rel(a.start)}
                {Number.isFinite(a.end) ? ` – ${rel(a.end)}` : " – still active"}
              </em>
            </div>
          ))}
          {tip.mark.alerts.length > 6 && <em>and {tip.mark.alerts.length - 6} more</em>}
        </div>
      )}
    </div>
  );
}
