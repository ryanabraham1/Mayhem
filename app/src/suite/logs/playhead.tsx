import { useState, type ReactNode } from "react";
import { createStore, useStore, type StoreApi } from "zustand";

/**
 * Where a recording's replay is, in seconds. Playback moves it on every display frame, so it lives
 * outside React state: only what is drawn inside an AtPlayhead moves with it, and the rest of the
 * Logs page (the library, the findings, lists of hundreds of signals) does not redraw 60 times a second.
 */
export type Playhead = StoreApi<{ time: number }>;

export function usePlayhead(): Playhead {
  const [playhead] = useState(() => createStore(() => ({ time: 0 })));
  return playhead;
}

/** Draws its children at the playhead's time, again each time it moves. */
export function AtPlayhead({ playhead, children }: { playhead: Playhead; children: (time: number) => ReactNode }) {
  return children(useStore(playhead, (p) => p.time));
}
