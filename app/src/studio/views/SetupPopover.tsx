import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, SlidersHorizontal } from "lucide-react";

/**
 * A view's calibration (sizes, speeds): one "Setup" button in the tools row that opens its fields, so values
 * set once don't take a row of the pane. Escape or a click outside closes it.
 */
export function SetupPopover({ summary, children }: { summary?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", down, true);
    return () => window.removeEventListener("pointerdown", down, true);
  }, [open]);
  useEffect(() => {
    if (open) box.current?.querySelector<HTMLElement>("input, select, button:not(.st-setup-btn)")?.focus();
  }, [open]);
  return (
    <div
      className="st-setup"
      ref={box}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }}
    >
      <button ref={button} type="button" className="st-tool-btn st-setup-btn" aria-expanded={open} aria-controls={id} title={summary ? `Setup: ${summary}` : "Setup"} onClick={() => setOpen((o) => !o)}>
        <SlidersHorizontal size={14} aria-hidden />
        Setup
        <ChevronDown size={13} aria-hidden />
      </button>
      {open && (
        <div className="st-setup-pop" id={id} role="dialog" aria-label="Setup">
          {children}
        </div>
      )}
    </div>
  );
}
