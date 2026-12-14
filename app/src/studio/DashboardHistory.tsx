/** Undo, redo, closing and reopening dashboards as the person does them (keys, palette, tab menu), with a notice
 * that says what happened and offers to take it back. The history itself lives in the store. */
import { activeDashboard } from "./core/layout.ts";
import { useStudio, type NoticeAction } from "./store";

/** Shows a short message at the bottom of Studio, with an optional button (Undo). */
export function showToast(text: string, action?: NoticeAction, locked = false) {
  useStudio.getState().notify(text, { action, locked });
}

function unlock(id: string) {
  const st = useStudio.getState();
  st.setWorkspace({ ...st.workspace, dashboards: st.workspace.dashboards.map((x) => (x.id === id ? { ...x, locked: false } : x)) });
}

const lockedNotice = () => {
  const st = useStudio.getState();
  const d = activeDashboard(st.workspace);
  showToast(`“${d.name}” is locked, so it can't change.`, { label: "Unlock", run: () => unlock(d.id) }, true);
};

export function undoDashboard() {
  const r = useStudio.getState().undo();
  if (r === "locked") lockedNotice();
  else if (!r) showToast("Nothing to undo on this dashboard.");
}

export function redoDashboard() {
  const r = useStudio.getState().redo();
  if (r === "locked") lockedNotice();
  else if (!r) showToast("Nothing to redo on this dashboard.");
}

/** Closes a dashboard, saying so with an Undo button (it can also be reopened later). */
export function closeDashboard(id: string) {
  const st = useStudio.getState();
  const d = st.workspace.dashboards.find((x) => x.id === id);
  if (!d) return;
  st.deleteDashboard(id);
  showToast(`Deleted “${d.name}”.`, { label: "Undo", run: () => void useStudio.getState().reopenDashboard() });
}

export function reopenDashboard() {
  const d = useStudio.getState().reopenDashboard();
  if (!d) showToast("No closed dashboard to reopen.");
}
