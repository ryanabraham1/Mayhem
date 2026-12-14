import { useEffect } from "react";
import { Lock } from "lucide-react";
import { useStudio } from "./store";

/** A short message at the bottom of the window (a change a locked dashboard refused) that goes away by itself. */
export function Notice() {
  const notice = useStudio((s) => s.notice);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => {
      if (useStudio.getState().notice === notice) useStudio.setState({ notice: null });
    }, 3500);
    return () => clearTimeout(timer);
  }, [notice]);
  if (!notice) return null;
  return (
    <div className="st-notice" role="status" aria-label="Notice">
      <Lock size={13} />
      <span>{notice.text}</span>
    </div>
  );
}
