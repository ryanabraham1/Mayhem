import type { LogData } from "./core/source.ts";
import type { FieldRole, Pane } from "./core/layout.ts";
import { relatedSignals } from "./core/related.ts";
import type { MenuItem } from "./Menu";
import { revealSignal } from "./signalTree";
import { useStudio } from "./store";

/** Long menus stay on screen: the most related signals offered one by one. */
const MOST = 6;
const label = (id: string) => id.replace("\u0000", " ").replace("#", " › ");

/** The signals sidebar's items: go to a related signal, or pick them all (to drag or add together). */
export function relatedSidebarItems(log: LogData | null, id: string, select: (ids: string[]) => void): MenuItem[] {
  const related = log ? relatedSignals(log, id) : [];
  if (!related.length) return [];
  return [
    { separator: true },
    { heading: "Related signals" },
    ...related.slice(0, MOST).map((r) => ({ label: `Go to ${label(r)}`, run: () => revealSignal(r) })),
    { label: `Select all ${related.length + 1}`, title: "Select this signal and every related one, to drag or add them together", run: () => select([id, ...related]) },
  ];
}

/** A signal in a view: swap it for a related one, keeping its color and settings, or show both. */
export function relatedPaneItems(log: LogData | null, pane: Pane, sig: { id: string; role?: FieldRole }): MenuItem[] {
  const related = log ? relatedSignals(log, sig.id).slice(0, MOST) : [];
  if (!related.length) return [];
  const shown = new Set(pane.signals.filter((s) => s.role === sig.role).map((s) => s.id));
  return [
    { separator: true },
    { heading: "Related signals" },
    ...related.flatMap((r) => [
      { label: `Replace with ${label(r)}`, disabled: shown.has(r), run: () => useStudio.getState().replaceSignal(pane.id, sig, r) },
      { label: `Add ${label(r)}`, disabled: shown.has(r), run: () => useStudio.getState().addSignal(pane.id, { id: r, role: sig.role }) },
    ]),
  ];
}
