import { useState } from "react";
import { createStore, useStore, type StoreApi } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { interpolatePreviewFrame } from "./core/playback.ts";
import type { Frame } from "./core/runtime.ts";

/**
 * Where the auto preview is. Playback moves it on every display frame, so it lives outside React
 * state: only the parts that show the moving robot or clock subscribe, and the rest of the app
 * (every page and panel rendered from useSuiteProject) does not redraw 60 times a second.
 */
export interface Preview {
  /** The recorded run, one frame per 20 ms control step. */
  frames: Frame[];
  /** The recorded frame at or just before the playhead. */
  cursor: number;
  /** What to draw now: that frame, interpolated to the playhead's time. */
  frame: Frame;
}
export type PreviewStore = StoreApi<Preview>;

const at = (frames: Frame[], cursor: number, time: number): Preview => ({
  frames,
  cursor,
  frame: interpolatePreviewFrame(frames[Math.min(cursor, frames.length - 1)], frames[cursor + 1], time),
});

/** Moves the playhead (and, when given, replaces the recorded run). */
export function showPreview(store: PreviewStore, cursor: number, time: number, frames = store.getState().frames) {
  store.setState(at(frames, cursor, time), true);
}

export function usePreviewStore(first: () => Frame): PreviewStore {
  const [store] = useState(() => createStore<Preview>(() => at([first()], 0, 0)));
  return store;
}

/** Part of the preview; redraws the caller only when that part changes (compared one level deep). */
export function usePreview<T>(store: PreviewStore, select: (preview: Preview) => T): T {
  return useStore(store, useShallow(select));
}
