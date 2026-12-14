/** AdvantageScope's time model (src/hub/SelectionImpl.ts) over Studio's store: a selected time that can be
 * cleared ("idle"), a hovered time from the graph, timeline, table or console, and the time single-value views
 * draw. Pure functions of the store's state, so views, tests and the agent API agree. */
import type { LogData } from "./core/source.ts";

interface TimeState {
  time: number;
  idle: boolean;
  hover: number | null;
  playing: boolean;
  live: { following: boolean } | null;
}

/** The selected time, or null when nothing is selected (right-click deselects, as in AdvantageScope). */
export const selectedTime = (s: TimeState): number | null => (s.idle && !s.playing && !s.live?.following ? null : s.time);

/** AdvantageScope's getRenderTime: while playing or following live, the playhead; otherwise the hovered time
 * wins over the selected one, so pointing at a graph previews that moment in every view. */
export function renderTime(s: TimeState): number | null {
  if (s.playing || s.live?.following) return s.time;
  return s.hover ?? selectedTime(s);
}

/** The time a single-value view (field, swerve, joysticks, mechanism, points, video, values) draws. When
 * nothing is selected and nothing is hovered it holds the last selected time rather than going blank. */
export const viewTime = (s: TimeState): number => renderTime(s) ?? s.time;

/** AdvantageKit's cycle timestamps (AdvantageScope's AKIT_TIMESTAMP_KEYS), also under a merged log's /LogN
 * prefix. Null when the log has none. */
export function cycleTimes(log: LogData): Float64Array | null {
  for (const k of ["/Timestamp", "NT:/AdvantageKit/Timestamp"]) if (log.entry(k)) return log.times(log.entry(k)!.key);
  const merged = log.entries.find((e) => /^\/Log\d+\/Timestamp$/.test(e.key) && (e.type === "int64" || e.type === "double"));
  return merged ? log.times(merged.key) : null;
}

/** AdvantageScope's stepCycle: the next (or previous) AdvantageKit cycle after `t`, or `t` ± 20 ms when the log
 * has no cycle timestamps. Stays at `t` past the first or last cycle. */
export function stepCycle(log: LogData, t: number, forward: boolean): number {
  const cycles = cycleTimes(log);
  if (!cycles || !cycles.length) return t + (forward ? 0.02 : -0.02);
  // Binary search for the first cycle after t (forward) or the last before t (back). A tiny tolerance keeps a
  // time that sits on a cycle from stepping to itself.
  const eps = 1e-9;
  let lo = 0,
    hi = cycles.length;
  if (forward) {
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cycles[mid] <= t + eps) lo = mid + 1;
      else hi = mid;
    }
    return lo < cycles.length ? cycles[lo] : t;
  }
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cycles[mid] < t - eps) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 ? cycles[lo - 1] : t;
}

/** Snaps `t` to the nearest of `edges` within `px` pixels at `secondsPerPx` (AdvantageScope's timeline snaps the
 * hovered time to robot-mode borders within 5 px, for lining up a video by hand). */
export function snapToEdges(t: number, edges: number[], secondsPerPx: number, px = 5): number {
  let best = t,
    bestDist = px * secondsPerPx;
  for (const e of edges) {
    const d = Math.abs(e - t);
    if (d < bestDist) {
      best = e;
      bestDist = d;
    }
  }
  return best;
}
