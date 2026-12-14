/** The timeline's time readout. Clicking it switches between times from zero and the log's original clock. */
import "./studio-io.css";
import { formatTime } from "./views/canvas";
import { formatLogTime, usePrefs, type TimestampMode } from "./prefs";
import { useStudio } from "./store";
import { openMenu } from "./Menu";
import type { LogData } from "./core/source.ts";

/** Sets how times are shown, and redraws what shows them. */
export function setTimestampMode(mode: TimestampMode) {
  if (usePrefs.getState().timestamps === mode) return;
  usePrefs.getState().set({ timestamps: mode });
  // Graphs and tables read the mode when they draw: a new range array redraws them.
  useStudio.setState((s) => ({ range: [...s.range] as [number, number] }));
}

export function TimeReadout({ time, log }: { time: number; log: LogData | null }) {
  const mode = usePrefs((p) => p.timestamps);
  const other: TimestampMode = mode === "zero" ? "original" : "zero";
  const describe = (m: TimestampMode) => (m === "zero" ? "start at zero" : "the log's original timestamps");
  return (
    <div
      className="st-time is-toggle"
      aria-live="off"
      role="button"
      tabIndex={0}
      aria-label={`Time ${log ? formatLogTime(time, log, 2) : "none"}. Timestamps: ${describe(mode)}. Switch to ${describe(other)}`}
      title={`Timestamps: ${describe(mode)}. Click for ${describe(other)}.`}
      onClick={() => setTimestampMode(other)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        setTimestampMode(other);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(e.clientX, e.clientY, [
          { label: "Timestamps from zero", checked: mode === "zero", run: () => setTimestampMode("zero") },
          { label: "Original log timestamps", checked: mode === "original", run: () => setTimestampMode("original") },
        ]);
      }}
    >
      <strong>{log ? formatLogTime(time, log, 2) : "–"}</strong>
      <span>/ {log ? formatTime(log.duration, 1) : "–"}</span>
      {mode === "original" && <em className="st-time-mode">orig</em>}
    </div>
  );
}
