import { Info, TriangleAlert, X } from "lucide-react";
import { useStudio } from "./store";
import { hideNonProNotice, useHootStatus } from "./hoot";

/** Notes about the open Hoot log: devices without Phoenix Pro log fewer signals (AdvantageScope's "Limited
 * Signals Available", with its "don't show again"), and, rarely, part of owlet's output couldn't be read. */
export function HootNotice() {
  const log = useStudio((s) => s.log);
  const { log: hoot, nonPro, skippedBytes } = useHootStatus();
  if (!log || !hoot || log.name !== hoot) return null;
  return (
    <>
      {nonPro && (
        <div className="st-banner is-info" role="status" aria-label="Limited signals">
          <Info size={15} />
          <span>This Hoot log has non-Pro devices, so some signals are limited: Phoenix logs fewer signals for devices without a Phoenix Pro license. See the Phoenix documentation for details.</span>
          <button className="st-btn st-btn-sm" onClick={hideNonProNotice}>
            Don't show again
          </button>
          <button className="st-icon-btn" aria-label="Dismiss" onClick={() => useHootStatus.setState({ nonPro: false })}>
            <X size={13} />
          </button>
        </div>
      )}
      {skippedBytes > 0 && (
        <div className="st-banner is-warn" role="status" aria-label="Part of the log unreadable">
          <TriangleAlert size={15} />
          <span>
            {skippedBytes < 1e6 ? `${Math.max(1, Math.round(skippedBytes / 1e3))} KB` : `${(skippedBytes / 1e6).toFixed(1)} MB`} of what CTRE's converter wrote for this Hoot log couldn't be read and is left out;
            the rest of the log is shown.
          </span>
          <button className="st-icon-btn" aria-label="Dismiss" onClick={() => useHootStatus.setState({ skippedBytes: 0 })}>
            <X size={13} />
          </button>
        </div>
      )}
    </>
  );
}
