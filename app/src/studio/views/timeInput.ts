/** Times typed by a person, read in the timestamp mode the views show (from the start of the data, or the
 * log's own clock): "83.4", "83.4s" or "1:23.4". */
import type { LogData } from "../core/source.ts";
import { displaySeconds } from "../prefs";

export function parseLogTime(text: string, log: LogData): number | null {
  const m = /^\s*(-)?(?:(\d+):)?(\d+(?:\.\d*)?|\.\d+)\s*s?\s*$/i.exec(text);
  if (!m) return null;
  const shown = (m[2] ? Number(m[2]) * 60 : 0) + Number(m[3]);
  const seconds = m[1] ? -shown : shown;
  // displaySeconds is a shift: what a time shows as, minus the time, is the same for every time.
  return seconds + (log.start - displaySeconds(log.start, log));
}
