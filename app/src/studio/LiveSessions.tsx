import { useEffect, useState } from "react";
import { Download, X } from "lucide-react";
import { liveArchiveId, useStudio } from "./store";
import { deleteSession, listSessions, readSession, type LiveSession } from "./core/liveArchive.ts";
import { formatTime } from "./views/canvas";

const when = (ms: number) => {
  const d = new Date(ms);
  const today = new Date();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === today.toDateString() ? time : `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`;
};

/** Recent live recordings kept in storage (they survive the app closing or crashing): open, download or delete. */
export function LiveSessions() {
  const live = useStudio((s) => s.live);
  const log = useStudio((s) => s.log);
  const [sessions, setSessions] = useState<LiveSession[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  // Refresh when a live session starts or ends, and when the open log changes.
  useEffect(() => {
    let stale = false;
    listSessions()
      .then((all) => !stale && setSessions(all))
      .catch(() => !stale && setSessions([]));
    return () => {
      stale = true;
    };
  }, [live?.state, !!live, log]);
  // The session being recorded right now is already on screen.
  const current = liveArchiveId();
  const shown = sessions.filter((s) => s.id !== current);
  if (!shown.length) return null;
  const run = async (s: LiveSession, f: () => Promise<void>) => {
    setBusy(s.id);
    try {
      await f();
    } catch (e) {
      useStudio.setState({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };
  const file = (s: LiveSession) => `${s.name.replace(/[^\w.-]+/g, "_")}_${new Date(s.started).toISOString().replace(/[:.]/g, "-").slice(0, 19)}.wpilog`;
  return (
    <section className="st-lib-section" aria-label="Recent live sessions">
      <div className="st-lib-head">
        <h2>Recent live sessions</h2>
        <span className="st-lib-count">{shown.length}</span>
      </div>
      <ul className="st-lib-list">
        {shown.map((s) => (
          <li key={s.id} className="st-lib-row">
            <button
              className="st-lib-item"
              disabled={busy !== null || !!live}
              title={live ? "Disconnect from the robot to open a past session" : `Open ${s.name} from ${when(s.started)}`}
              aria-label={`Open live session ${s.name} from ${when(s.started)}`}
              onClick={() => run(s, async () => useStudio.getState().openBuffer(`${s.name} · ${when(s.started)}`, await readSession(s.id)).then(() => undefined))}
            >
              <span>
                {s.name.replace(/^Live · /, "")} · {when(s.started)}
              </span>
              <em>{busy === s.id ? "Opening…" : `${formatTime(s.duration, 0)} · ${(s.bytes / 1e6).toFixed(1)} MB`}</em>
            </button>
            <button
              className="st-icon-btn"
              aria-label={`Download live session from ${when(s.started)}`}
              title="Save as .wpilog"
              disabled={busy !== null}
              onClick={() =>
                run(s, async () => {
                  const a = document.createElement("a");
                  a.href = URL.createObjectURL(new Blob([await readSession(s.id)], { type: "application/octet-stream" }));
                  a.download = file(s);
                  a.click();
                  URL.revokeObjectURL(a.href);
                })
              }
            >
              <Download size={13} />
            </button>
            <button
              className="st-icon-btn"
              aria-label={`Delete live session from ${when(s.started)}`}
              title="Delete"
              disabled={busy !== null}
              onClick={() =>
                run(s, async () => {
                  await deleteSession(s.id);
                  setSessions((all) => all.filter((x) => x.id !== s.id));
                })
              }
            >
              <X size={13} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
