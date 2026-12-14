/** Undo, redo, closing and reopening dashboards as the person does them (keys, palette, tab menu), with a toast
 * that says what happened and offers to take it back. The history itself lives in the store. */
import { useEffect } from "react";
import { X } from "lucide-react";
import { create } from "zustand";
import { activeDashboard } from "./core/layout.ts";
import { useStudio } from "./store";
import "./studio-doglog.css";

interface Toast {
  id: number;
  text: string;
  action?: { label: string; run: () => void };
}

const useToast = create<{ toast: Toast | null }>(() => ({ toast: null }));
let toastId = 0;

/** Shows a short message at the bottom of Studio, with an optional button (Undo). */
export function showToast(text: string, action?: Toast["action"]) {
  useToast.setState({ toast: { id: ++toastId, text, ...(action ? { action } : {}) } });
}

export function ToastHost() {
  const toast = useToast((s) => s.toast);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => useToast.setState((s) => (s.toast?.id === toast.id ? { toast: null } : s)), 6000);
    return () => clearTimeout(timer);
  }, [toast]);
  if (!toast) return null;
  return (
    <div className="st-toast" role="status" aria-label="Notice">
      <span>{toast.text}</span>
      {toast.action && (
        <button
          className="st-btn st-btn-sm"
          onClick={() => {
            useToast.setState({ toast: null });
            toast.action!.run();
          }}
        >
          {toast.action.label}
        </button>
      )}
      <button className="st-icon-btn" aria-label="Dismiss" onClick={() => useToast.setState({ toast: null })}>
        <X size={13} />
      </button>
    </div>
  );
}

const lockedNotice = () => {
  const st = useStudio.getState();
  const d = activeDashboard(st.workspace);
  showToast(`“${d.name}” is locked, so it can't change.`, { label: "Unlock", run: () => st.setWorkspace({ ...st.workspace, dashboards: st.workspace.dashboards.map((x) => (x.id === d.id ? { ...x, locked: false } : x)) }) });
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
