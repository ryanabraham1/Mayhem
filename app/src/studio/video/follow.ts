import { useStudio } from "../store";
import { viewTime } from "../timeSelection";

export type Outside = "before" | "after" | null;

/** Keeps a video on the log's cursor: seeks it to `view time − log start + offset` (`offset`: the video time
 * at the log's first timestamp) and plays along at the log's speed, correcting only real drift while playing.
 * `onOutside` hears when the cursor is before the video starts or after it ends. Returns the stop function. */
export function followLog(v: HTMLVideoElement, offset: number, fps: number, onOutside: (o: Outside) => void): () => void {
  let wasPlaying: boolean | null = null;
  const apply = (s: ReturnType<typeof useStudio.getState>) => {
    if (!s.log) return;
    const target = viewTime(s) - s.log.start + offset;
    const out = target < 0 ? "before" : v.duration && target > v.duration ? "after" : null;
    onOutside(out);
    const rate = Math.min(16, Math.max(0.0625, s.speed));
    if (v.playbackRate !== rate) v.playbackRate = rate;
    if (s.playing !== wasPlaying || out) {
      wasPlaying = s.playing;
      if (s.playing && !out) void v.play().catch(() => undefined);
      else v.pause();
    }
    // While playing, the video runs on its own clock; correct only real drift.
    if (!out && Math.abs(v.currentTime - target) > (s.playing ? 0.25 : 0.5 / fps)) v.currentTime = target;
  };
  apply(useStudio.getState());
  const unsubscribe = useStudio.subscribe(apply);
  // A video that loads after this started (its duration was unknown) gets placed again.
  const placed = () => {
    wasPlaying = null;
    apply(useStudio.getState());
  };
  v.addEventListener("loadedmetadata", placed);
  return () => {
    unsubscribe();
    v.removeEventListener("loadedmetadata", placed);
    onOutside(null);
  };
}
