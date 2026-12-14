import { useEffect, useRef, useState } from "react";
import { ExternalLink, X } from "lucide-react";
import { create } from "zustand";
import type { HootConverter } from "../../studio/hoot";

/** CTRE's end user license, which owlet (the Hoot converter) is under. */
export const CTRE_LICENSE_URL = "https://raw.githubusercontent.com/CrossTheRoadElec/Phoenix-Releases/refs/heads/master/CTRE_LICENSE.txt";
export const LICENSE_REQUIRED = "Hoot log files cannot be decoded without agreeing to CTRE's end user license agreement.";

/** The open license question: answered once by the dialog, shared by every Hoot log opened meanwhile. */
export const useLicenseQuestion = create<{ answer: ((agreed: boolean) => void) | null; pending: Promise<boolean> | null }>(() => ({ answer: null, pending: null }));

/** Asks the person to accept CTRE's license (CtreLicenseDialog); resolves with whether they did. */
export function askCtreLicense(): Promise<boolean> {
  const open = useLicenseQuestion.getState().pending;
  if (open) return open;
  const pending = new Promise<boolean>((resolve) => {
    useLicenseQuestion.setState({
      answer: (agreed) => {
        useLicenseQuestion.setState({ answer: null, pending: null });
        resolve(agreed);
      },
    });
  });
  useLicenseQuestion.setState({ pending });
  return pending;
}

interface HootResult {
  id: string;
  bytes: number;
  sourceBytes: number;
  skippedBytes: number;
  allPro: boolean | null;
}

/** Studio's Hoot converter on the desktop: CTRE's license first (the native app records the agreement and
 * refuses to convert without it), then owlet in the native app (hoot.rs). */
export const convertHootOnDesktop: HootConverter = async ({ buffer }) => {
  const { invoke } = await import("@tauri-apps/api/core");
  if (!(await invoke<boolean>("ctre_license_accepted"))) {
    if (!(await askCtreLicense())) throw new Error(LICENSE_REQUIRED);
    await invoke("accept_ctre_license");
  }
  const result = await invoke<HootResult>("hoot_convert", new Uint8Array(buffer));
  const output = await invoke<ArrayBuffer | number[]>("hoot_output", { id: result.id });
  return { buffer: Array.isArray(output) ? Uint8Array.from(output).buffer : output, allPro: result.allPro, skippedBytes: result.skippedBytes };
};

/** AdvantageScope's CTRE license prompt, in the app's style: read the license, tick "I agree", continue. */
export function CtreLicenseDialog() {
  const answer = useLicenseQuestion((s) => s.answer);
  const dialog = useRef<HTMLDialogElement>(null);
  const [agreed, setAgreed] = useState(false);
  useEffect(() => {
    const element = dialog.current;
    if (!answer || !element) return;
    setAgreed(false);
    if (element.showModal) element.showModal();
    else element.setAttribute("open", "");
    return () => {
      if (element.close) element.close();
      else element.removeAttribute("open");
    };
  }, [answer]);
  if (!answer) return null;
  const viewLicense = () => void import("@tauri-apps/plugin-shell").then((m) => m.open(CTRE_LICENSE_URL));
  return (
    <dialog ref={dialog} className="mx-dialog" aria-label="CTRE license agreement" onCancel={(e) => (e.preventDefault(), answer(false))}>
      <div className="mx-dialog-head">
        <div>
          <h2>CTRE License Agreement</h2>
          <p>Hoot log files are decoded with CTRE's owlet converter, which requires agreement to CTRE's end user license agreement. Read the full license agreement, then check the box if you agree to the terms.</p>
        </div>
        <button type="button" className="mx-icon-btn" aria-label="Decline" onClick={() => answer(false)}>
          <X size={18} />
        </button>
      </div>
      <div className="mx-dialog-section">
        <button type="button" className="mx-btn mx-btn-secondary mx-btn-md" onClick={viewLicense}>
          <ExternalLink size={16} />
          View license
        </button>
        <label className="mx-check">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /> I agree to CTRE's end user license agreement
        </label>
        <div className="mx-dialog-actions">
          <button type="button" className="mx-btn mx-btn-primary mx-btn-md" disabled={!agreed} onClick={() => answer(true)}>
            Continue
          </button>
          <button type="button" className="mx-btn mx-btn-secondary mx-btn-md" onClick={() => answer(false)}>
            Cancel
          </button>
        </div>
      </div>
    </dialog>
  );
}
