import { useEffect, useMemo, useState } from "react";
import { AppWindow } from "lucide-react";
import { useStudio } from "./store";
import { PANE_LABEL } from "./core/layout.ts";
import { DashboardView } from "./Tiles";
import { Timeline } from "./Timeline";
import { MenuHost } from "./Menu";
import { Notice } from "./Notice";
import { usePopoutSync, type PopoutTarget } from "./popout";
import "./studio.css";
import "./studio-nav.css";

/** A pane or dashboard popped out of the main Studio window, following its cursor and playback. */
export function PopoutApp({ target }: { target: PopoutTarget }) {
  usePopoutSync(target);
  const log = useStudio((s) => s.log);
  const status = useStudio((s) => s.status);
  const error = useStudio((s) => s.error);
  const dashboard = useStudio((s) => s.workspace.dashboards.find((d) => d.id === target.dashboard) ?? null);
  const [maximized, setMaximized] = useState<string | null>(null);
  const pane = target.pane && dashboard ? (dashboard.panes[target.pane] ?? null) : null;
  const title = pane ? (pane.title ?? PANE_LABEL[pane.kind]) : (dashboard?.name ?? "Studio");
  useEffect(() => {
    document.title = `${title} · Studio`;
  }, [title]);
  // Playback keys work here too; the main window plays and this window follows.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea, select") || e.metaKey || e.ctrlKey || e.altKey) return;
      const s = useStudio.getState();
      if (e.key === " " && !(e.target as HTMLElement).closest("button")) s.setPlaying(!s.playing);
      else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && e.shiftKey) s.seek(s.time + (e.key === "ArrowRight" ? 5 : -5));
      else if (e.key === "ArrowLeft" || e.key === "ArrowRight") s.stepCycle(e.key === "ArrowRight");
      else if (e.key === "Home" && s.log) s.seek(s.log.start);
      else if (e.key === "End" && s.log) s.seek(s.log.end);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const view = useMemo(() => {
    if (!dashboard) return null;
    // One pane: shown as the dashboard's only pane, full size.
    if (target.pane) return pane ? <DashboardView d={dashboard} maximized={pane.id} setMaximized={() => undefined} /> : null;
    return <DashboardView d={dashboard} maximized={maximized} setMaximized={setMaximized} />;
  }, [dashboard, pane, target.pane, maximized]);
  return (
    <div className="st-app st-popout" data-popout={target.id}>
      <MenuHost />
      <Notice />
      <div className="st-popout-bar">
        <AppWindow size={14} />
        <strong>{title}</strong>
        <span className="st-muted">{log ? log.name : status === "error" ? "" : "Linked to the main Studio window"}</span>
      </div>
      <div className="st-popout-body">
        {!dashboard || (target.pane && !pane) ? (
          <div className="st-popout-wait" role="status">
            <strong>{target.pane ? "This pane was closed" : "This dashboard was deleted"}</strong>
            <span>Close this window, or pop it out again from the main window.</span>
          </div>
        ) : log ? (
          view
        ) : (
          <div className="st-popout-wait" role="status">
            {error ? <span>{error}</span> : status === "empty" ? <span>No log is open in the main Studio window.</span> : <span>Waiting for the main Studio window…</span>}
          </div>
        )}
      </div>
      {log && <Timeline />}
    </div>
  );
}
