import { useStudio } from "./store";

/** Merges a view's own settings into one signal of a pane (PaneSignal.options); undefined removes a setting. */
export function setSignalOptions(paneId: string, signalId: string, patch: Record<string, string | number | undefined>) {
  useStudio.getState().updatePane(paneId, (p) => ({
    ...p,
    signals: p.signals.map((s) => {
      if (s.id !== signalId) return s;
      const options: Record<string, string | number> = { ...s.options };
      for (const [k, v] of Object.entries(patch)) if (v === undefined || v === "") delete options[k];
      else options[k] = v;
      const { options: _old, ...rest } = s;
      return Object.keys(options).length ? { ...rest, options } : rest;
    }),
  }));
}
