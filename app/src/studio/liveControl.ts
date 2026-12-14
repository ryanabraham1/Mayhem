/** Upkeep of a live session that depends on the person's choices: which topics low-bandwidth mode receives (the
 * signals on any dashboard, plus tuned ones), and dropping data older than the discard window. */
import type { Workspace } from "./core/layout.ts";
import type { LiveLog } from "./core/live.ts";
import type { LogData } from "./core/source.ts";

/** Topics the signal sidebar shows values of right now (tunable signals in tuning mode): received too. */
let sidebar: string[] = [];
export function setSidebarWanted(names: string[]) {
  sidebar = names;
}
export const sidebarWanted = () => sidebar;

/** The topic names whose values the dashboards need, resolved through `log` (aliases, struct fields, folders). */
export function wantedTopics(workspace: Workspace, log: LogData | null, extra: Iterable<string> = []): string[] {
  const out = new Set<string>(extra);
  if (!log) return [...out];
  const ids = new Set<string>();
  for (const d of workspace.dashboards) for (const p of Object.values(d.panes)) for (const s of p.signals) ids.add(s.id);
  for (const id of ids) {
    // The signal's entry, or the entry it's a field of ("…/Pose/x" → "…/Pose").
    let at = id;
    let found = false;
    while (at) {
      const e = log.entry(at);
      if (e) {
        out.add(e.name);
        found = true;
        break;
      }
      const cut = at.lastIndexOf("/");
      if (cut <= 0) break;
      at = at.slice(0, cut);
    }
    if (found) continue;
    // A folder: every entry under it.
    const folder = id.endsWith("/") ? id : `${id}/`;
    for (const e of log.entries) if (e.key.startsWith(folder) || e.name.startsWith(folder)) out.add(e.name);
  }
  return [...out];
}

/** Drops data older than `minutes` once the oldest is a margin past it (so it runs now and then, not every
 * refresh). Call `beforeDiscard` to take what must be kept first. Returns whether anything was dropped. */
export function discardOld(log: LiveLog, minutes: number | null, beforeDiscard: () => void): boolean {
  if (minutes === null || !(minutes > 0)) return false;
  const latest = log.latestTime;
  if (!Number.isFinite(latest)) return false;
  const window = minutes * 60;
  if (latest - log.snapshotStart <= window + Math.max(10, window * 0.1)) return false;
  beforeDiscard();
  return log.discardBefore(latest - window);
}
