/** The Signals sidebar's state that outlives it being hidden: which branches are open, and a signal to reveal. */
import { create } from "zustand";

export const useSignalTree = create<{ open: Set<string>; reveal: { id: string; at: number } | null }>(() => ({ open: new Set(), reveal: null }));

/** Shows a signal in the Signals list: the sidebar opens, its folders expand (others stay as they were), and it is selected. */
export const revealSignal = (id: string) => useSignalTree.setState({ reveal: { id, at: Date.now() } });

export function toggleBranch(id: string, open?: boolean) {
  useSignalTree.setState((s) => {
    const next = new Set(s.open);
    if (open ?? !next.has(id)) next.add(id);
    else next.delete(id);
    return { open: next };
  });
}
