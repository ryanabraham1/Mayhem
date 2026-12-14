/** Lines a match video up with the log from the score overlay's timer (AdvantageScope's automatic
 * synchronization): find when auto ends in the video (timerOcr.ts) and when the robot was first disabled in
 * the log, and return the pane offset that puts the two together. Runs on a hidden copy of the video, so the
 * one on screen can be watched meanwhile. */
import type { LogData } from "../core/source.ts";
import { firstDisable } from "./tba";
import { findAutoEnd, readDigits, renderTemplates, timerBoxes, type SyncProgress, type Template } from "./timerOcr";

let templates: Template[] | null = null;

export type SyncResult = { ok: true; offset: number; autoEndVideo: number } | { ok: false; reason: string };

/** The pane offset (video time at the log's start) that puts the video's end of auto on the log's first
 * disable. */
export const offsetFor = (autoEndVideo: number, autoEndLog: number, logStart: number) => autoEndVideo - (autoEndLog - logStart);

export async function autoSync(src: string, log: LogData, opts: { onProgress?: (p: SyncProgress) => void; signal: { cancelled: boolean } }): Promise<SyncResult> {
  const autoEndLog = firstDisable(log);
  if (autoEndLog === null) return { ok: false, reason: "The log has no enabled and disabled times to line the video up with." };
  templates ??= renderTemplates();
  const video = document.createElement("video");
  video.muted = true;
  video.preload = "auto";
  video.src = src;
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(new Error("The video could not be read."));
    });
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    if (!ctx) return { ok: false, reason: "This browser can't read video frames." };
    const read = async (t: number) => {
      // A seek to the time on screen fires no "seeked"; a stuck one gives up after a few seconds.
      if (Math.abs(video.currentTime - t) > 1e-4 || video.seeking)
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("The video stopped answering seeks.")), 8000);
          video.onseeked = () => (clearTimeout(timer), resolve());
          video.currentTime = t;
        });
      return timerBoxes(ctx, video, video.videoWidth, video.videoHeight).map((g) => readDigits(g, templates!));
    };
    const end = await findAutoEnd(read, video.duration, { onProgress: opts.onProgress, signal: opts.signal });
    if (opts.signal.cancelled) return { ok: false, reason: "Stopped." };
    if (end === null) return { ok: false, reason: "No match timer was found on the video's score overlay." };
    return { ok: true, offset: offsetFor(end, autoEndLog, log.start), autoEndVideo: end };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  } finally {
    video.removeAttribute("src");
    video.load();
  }
}
