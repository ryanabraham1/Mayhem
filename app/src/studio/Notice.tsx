import { useEffect } from "react";
import { Lock, X } from "lucide-react";
import { useStudio } from "./store";

/** A short message at the bottom of the window (a change a locked dashboard refused, a deleted dashboard with Undo)
 * that goes away by itself. */
export function Notice() {
  const notice = useStudio((s) => s.notice);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(
      () => {
        if (useStudio.getState().notice === notice) useStudio.setState({ notice: null });
      },
      notice.action ? 6000 : 3500,
    );
    return () => clearTimeout(timer);
  }, [notice]);
  if (!notice) return null;
  const dismiss = () => useStudio.setState({ notice: null });
  return (
    <div className={`st-notice ${notice.action ? "has-action" : ""}`} role="status" aria-label="Notice">
      {notice.locked && <Lock size={13} />}
      <span>{notice.text}</span>
      {notice.action && (
        <>
          <button
            className="st-btn st-btn-sm"
            onClick={() => {
              dismiss();
              notice.action!.run();
            }}
          >
            {notice.action.label}
          </button>
          <button className="st-icon-btn" aria-label="Dismiss" onClick={dismiss}>
            <X size={13} />
          </button>
        </>
      )}
    </div>
  );
}
