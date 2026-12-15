import { useEffect, useRef, type ReactNode } from "react";

/**
 * A full-window layer for Studio's overlays (command palette, keyboard shortcuts, export): a real modal
 * <dialog>, so the page behind it is inert. Tab and clicks can't reach the covered controls, and screen
 * readers treat it as modal. A click on the layer itself (outside the panel) or Escape closes it.
 */
export function ModalLayer({ className, label, close, children }: { className: string; label: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    if (el.showModal) el.showModal();
    else el.setAttribute("open", "");
    return () => {
      if (el.close) el.close();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className={`st-modal-layer ${className}`}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onPointerDown={(e) => e.target === e.currentTarget && close()}
    >
      {children}
    </dialog>
  );
}
