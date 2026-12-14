import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronsLeft, ChevronsRight, Film, FolderOpen, KeyRound, Link2, Lock, LockOpen, Pause, Play, ScanLine, StepBack, StepForward, Trophy, X } from "lucide-react";
import type { Pane } from "../core/layout.ts";
import { useStudio } from "../store";
import { formatTime } from "./canvas";
import { openMenu } from "../Menu";
import { onSharedVideo, shareVideo, sharedVideos } from "../popout";
import { videoHost } from "../video/videoHost";
import { usePrefs } from "../prefs";
import { describeMatch, getMatchInfo, MatchType, tbaMatchKey, tbaMatchVideos } from "../video/tba";
import { autoSync } from "../video/autoSync";
import { videoControllers, type VideoController } from "../video/controllers";
import "../studio-nav.css";
import { viewTime } from "../timeSelection";

const NEEDS_DESKTOP = "Downloading YouTube and The Blue Alliance videos needs the Mayhem desktop app (it runs yt-dlp). In the browser, download the video yourself and open the file.";

interface Status {
  text: string;
  progress?: number;
  error?: boolean;
  cancel?: () => void;
}

const round = (v: number, digits = 3) => Math.round(v * 10 ** digits) / 10 ** digits;
const sniffType = (bytes: ArrayBuffer) => {
  const b = new Uint8Array(bytes, 0, Math.min(12, bytes.byteLength));
  return b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3 ? "video/webm" : "video/mp4";
};

/** A match video beside the log, as AdvantageScope's video tab: open a file, a YouTube link or the match's
 * video on The Blue Alliance; move through the video on its own (scrubber, frame steps, ±5 s) until it lines
 * up with the log, then lock it so it follows the log's cursor. Videos with a score overlay line up and lock
 * by themselves from the match timer. `offset` (pane option) is the video time at the log's first timestamp. */
export function VideoView({ pane }: { pane: Pane }) {
  const video = useRef<HTMLVideoElement>(null);
  const [src, setSrc] = useState<{ url: string; name: string } | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [entry, setEntry] = useState<"youtube" | "tba-key" | null>(null);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [fps, setFps] = useState(30);
  const [outside, setOutside] = useState<"before" | "after" | null>(null);
  const tbaChoices = useRef<{ id: string; title: string }[]>([]);
  const cancelSync = useRef<{ cancelled: boolean } | null>(null);
  const userLocked = useRef(false);
  const log = useStudio((s) => s.log);
  const tbaKey = usePrefs((s) => s.tbaKey);
  const options = pane.options ?? {};
  const offset = Number(options.offset ?? 0);
  // Panes saved before locking existed always followed the log.
  const locked = !!src && (options.locked === undefined ? options.offset !== undefined : !!options.locked);
  const setOptions = useCallback(
    (patch: Record<string, string | number | boolean | undefined>) =>
      useStudio.getState().updatePane(pane.id, (p) => {
        const next = { ...p.options };
        for (const [k, v] of Object.entries(patch)) if (v === undefined) delete next[k];
        else next[k] = v;
        return { ...p, options: next };
      }),
    [pane.id],
  );

  // A video shown in this pane in another window (or before this pane was last on screen) shows here too.
  const show = useCallback((blob: Blob, name: string) => {
    const url = URL.createObjectURL(blob);
    setSrc((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return { url, name };
    });
  }, []);
  useEffect(() => {
    const shared = sharedVideos.get(pane.id);
    if (shared?.blob) show(shared.blob, shared.name);
    return onSharedVideo((id, v) => {
      if (id !== pane.id) return;
      if (v?.blob) show(v.blob, v.name);
      else setSrc(null);
    });
  }, [pane.id, show]);
  useEffect(() => () => void (src && URL.revokeObjectURL(src.url)), [src]);

  const runAutoSync = useCallback(
    async (url: string) => {
      const l = useStudio.getState().log;
      if (!l) return "Open a log first.";
      cancelSync.current && (cancelSync.current.cancelled = true);
      const signal = { cancelled: false };
      cancelSync.current = signal;
      setStatus({ text: "Looking for the match timer on the score overlay…", progress: 0, cancel: () => (signal.cancelled = true) });
      const result = await autoSync(url, l, { signal, onProgress: (p) => setStatus({ text: `Looking for the match timer on the score overlay… ${formatTime(p.searched, 0)}`, progress: p.searched / Math.max(1, p.duration), cancel: () => (signal.cancelled = true) }) });
      if (signal.cancelled) {
        setStatus(null);
        return "Stopped.";
      }
      if (!result.ok) {
        setStatus({ text: `${result.reason} Line it up by hand: put the video and the log cursor on the same moment (the start of the match), then lock (↑).`, error: true });
        return result.reason;
      }
      // A lock the person set while this ran wins.
      if (!userLocked.current) setOptions({ offset: round(result.offset, 4), locked: true });
      const text = `Lined up from the score overlay: auto ends at ${formatTime(result.autoEndVideo, 2)} in the video.`;
      setStatus({ text });
      return text;
    },
    [setOptions],
  );

  /** A video the person chose: shown, shared with other windows, and lined up from its overlay. */
  const open = useCallback(
    (blob: Blob, name: string, youtube?: string) => {
      userLocked.current = false;
      show(blob, name);
      shareVideo(pane.id, { name, blob });
      setOptions({ video: name, youtube, locked: false });
      setEntry(null);
      const url = URL.createObjectURL(blob);
      void runAutoSync(url).finally(() => URL.revokeObjectURL(url));
    },
    [pane.id, runAutoSync, setOptions, show],
  );

  const download = useCallback(
    async (url: string, label: string) => {
      const host = videoHost();
      if (!host) throw new Error(NEEDS_DESKTOP);
      const job = await host.download(url);
      let stopped = false;
      const cancel = () => {
        stopped = true;
        void host.cancel(job);
        setStatus(null);
      };
      for (;;) {
        const j = await host.job(job);
        if (stopped || j.state === "cancelled") return;
        if (j.state === "error") throw new Error(j.detail ?? "The video could not be downloaded.");
        if (j.state === "done") break;
        setStatus({ text: j.state === "starting" ? "Getting yt-dlp (first download only)…" : `Downloading ${label}… ${Math.round(j.progress * 100)}%`, progress: j.state === "starting" ? undefined : j.progress, cancel });
        await new Promise((r) => setTimeout(r, 400));
      }
      setStatus({ text: `Opening ${label}…` });
      const bytes = await host.read(job);
      const id = /(?:v=|youtu\.be\/|^)([\w-]{11})/.exec(url)?.[1];
      open(new Blob([bytes], { type: sniffType(bytes) }), label, id);
    },
    [open],
  );
  const fail = (e: unknown) => setStatus({ text: e instanceof Error ? e.message : String(e), error: true });

  const openYouTube = useCallback(
    async (url: string) => {
      if (!/youtu\.?be/.test(url) && !/^[\w-]{11}$/.test(url.trim())) throw new Error("That is not a YouTube link. Copy the video's address (youtube.com/watch?v=… or youtu.be/…).");
      const id = /(?:v=|youtu\.be\/|\/shorts\/|\/embed\/|\/live\/|^)([\w-]{11})(?:[?&#]|$)/.exec(url.trim())?.[1];
      const title = id ? await videoHost()?.titles([id]).then((t) => t[0], () => null) : null;
      await download(url.trim(), title ?? (id ? `YouTube ${id}` : "YouTube video"));
    },
    [download],
  );

  /** The match's videos on The Blue Alliance: one downloads at once; several are offered in a menu. */
  const findTba = useCallback(async (): Promise<{ id: string; title: string }[]> => {
    const host = videoHost();
    if (!host) throw new Error(NEEDS_DESKTOP);
    const key = usePrefs.getState().tbaKey;
    if (!key) {
      setEntry("tba-key");
      throw new Error("Add your TBA API key (from thebluealliance.com/account) to get match videos.");
    }
    const l = useStudio.getState().log;
    if (!l) throw new Error("Open a log first: its match tells Studio which video to get.");
    const info = getMatchInfo(l);
    if (!info) throw new Error("This log doesn't say which match it is from (no event, match type and number from the FMS).");
    if (info.matchType === MatchType.Practice) throw new Error("The Blue Alliance has no videos of practice matches.");
    setStatus({ text: `Asking The Blue Alliance for ${describeMatch(info)}…` });
    const get = async (path: string) => JSON.parse(await host.tba(path, key)) as unknown;
    const ids = await tbaMatchVideos(await tbaMatchKey(info, get), get);
    if (!ids.length) throw new Error(`The Blue Alliance has no video of ${describeMatch(info)}.`);
    const titles = ids.length > 1 ? await host.titles(ids).catch(() => ids.map(() => null)) : [null];
    setStatus(null);
    return ids.map((id, i) => ({ id, title: titles[i] ?? `Video ${i + 1} (${id})` }));
  }, []);
  const chooseTba = useCallback(async (choice: { id: string; title: string }) => download(`https://www.youtube.com/watch?v=${choice.id}`, choice.title), [download]);
  const tba = async (at?: [number, number]) => {
    try {
      const choices = await findTba();
      tbaChoices.current = choices;
      if (choices.length === 1 || !at) await chooseTba(choices[0]);
      else openMenu(at[0], at[1], choices.map((c) => ({ label: c.title, run: () => void chooseTba(c).catch(fail) })));
    } catch (e) {
      fail(e);
    }
  };

  // Following the log while locked: seek to the cursor, and play along at the log's speed.
  useEffect(() => {
    const v = video.current;
    if (!locked || !v) return;
    let wasPlaying: boolean | null = null;
    const apply = (s: ReturnType<typeof useStudio.getState>) => {
      if (!s.log) return;
      const target = viewTime(s) - s.log.start + offset;
      const out = target < 0 ? "before" : v.duration && target > v.duration ? "after" : null;
      setOutside(out);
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
    return () => {
      unsubscribe();
      setOutside(null);
    };
  }, [locked, offset, fps, src]);

  // The video's own position and frame rate (measured from the frames it shows).
  useEffect(() => {
    const v = video.current;
    if (!v || !src) return;
    let frame = 0;
    const tick = () => {
      setTime(v.currentTime);
      if (!v.paused) frame = requestAnimationFrame(tick);
    };
    const onPlay = () => {
      setPlaying(true);
      frame = requestAnimationFrame(tick);
    };
    const onPause = () => {
      setPlaying(false);
      setTime(v.currentTime);
    };
    const onMeta = () => setDuration(v.duration || 0);
    const onSeeked = () => setTime(v.currentTime);
    v.addEventListener("play", onPlay);
    v.addEventListener("pause", onPause);
    v.addEventListener("loadedmetadata", onMeta);
    v.addEventListener("durationchange", onMeta);
    v.addEventListener("seeked", onSeeked);
    let handle = 0;
    let last = -1;
    const deltas: number[] = [];
    const rvfc = "requestVideoFrameCallback" in v;
    const onFrame = (_now: number, meta: VideoFrameCallbackMetadata) => {
      if (last >= 0 && !v.paused) {
        const d = meta.mediaTime - last;
        if (d > 0.004 && d < 0.1) deltas.push(d);
        if (deltas.length >= 8) {
          const sorted = [...deltas].sort((a, b) => a - b);
          setFps(Math.round(1 / sorted[sorted.length >> 1]));
          deltas.length = 0;
        }
      }
      last = meta.mediaTime;
      handle = v.requestVideoFrameCallback(onFrame);
    };
    if (rvfc) handle = v.requestVideoFrameCallback(onFrame);
    return () => {
      cancelAnimationFrame(frame);
      if (rvfc) v.cancelVideoFrameCallback(handle);
      v.removeEventListener("play", onPlay);
      v.removeEventListener("pause", onPause);
      v.removeEventListener("loadedmetadata", onMeta);
      v.removeEventListener("durationchange", onMeta);
      v.removeEventListener("seeked", onSeeked);
    };
  }, [src]);

  const seekVideo = useCallback((t: number) => {
    const v = video.current;
    if (!v) return;
    v.currentTime = Math.max(0, Math.min(v.duration || t, t));
    setTime(v.currentTime);
  }, []);
  const step = useCallback(
    (frames: number) => {
      const v = video.current;
      if (!v || locked) return;
      v.pause();
      // Land in the middle of the frame, so rounding never shows the one before.
      seekVideo((Math.floor(v.currentTime * fps + 1e-3) + frames + 0.5) / fps);
    },
    [fps, locked, seekVideo],
  );
  const skip = useCallback(
    (seconds: number) => {
      const v = video.current;
      if (v && !locked) seekVideo(v.currentTime + seconds);
    },
    [locked, seekVideo],
  );
  const playVideo = useCallback(
    (on: boolean) => {
      const v = video.current;
      if (!v || locked) return;
      if (on) void v.play().catch(() => undefined);
      else v.pause();
    },
    [locked],
  );
  const setLocked = useCallback(
    (on: boolean) => {
      const v = video.current;
      const s = useStudio.getState();
      if (!v || !s.log || !src) return;
      userLocked.current = true;
      if (on) {
        v.pause();
        // The frame on screen is the cursor's moment.
        setOptions({ locked: true, offset: round(v.currentTime - (s.time - s.log.start), 4) });
      } else setOptions({ locked: false });
    },
    [setOptions, src],
  );

  // AdvantageScope's video keys, while this pane is focused: / play, ←/→ frame, ,/. 5 s, ↑/↓ lock.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!src || useStudio.getState().focused !== pane.id || e.metaKey || e.ctrlKey || e.altKey) return;
      if ((e.target as HTMLElement).closest?.("input, textarea, select, [contenteditable=true]")) return;
      const handled = (() => {
        if (e.key === "ArrowUp" || e.key === "ArrowDown") return e.repeat || setLocked(!locked), true;
        if (locked) return false;
        if (e.key === "/") return playVideo(video.current?.paused ?? true), true;
        if (e.key === "ArrowLeft") return step(-1), true;
        if (e.key === "ArrowRight") return step(1), true;
        if (e.key === ",") return skip(-5), true;
        if (e.key === ".") return skip(5), true;
        return false;
      })();
      if (!handled) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [src, pane.id, locked, setLocked, playVideo, step, skip]);

  // Agents drive the pane through studio.video.
  const latest = useRef<VideoController | null>(null);
  latest.current = {
    status: () => ({
      pane: pane.id,
      video: src?.name ?? null,
      time: round(video.current?.currentTime ?? 0),
      duration: round(duration),
      fps,
      playing: !!video.current && !video.current.paused,
      locked,
      offset,
      status: status?.text ?? null,
    }),
    openYouTube,
    openTba: async () => {
      const choices = await findTba();
      tbaChoices.current = choices;
      if (choices.length === 1) await chooseTba(choices[0]);
      return choices.map((c) => c.title);
    },
    chooseTba: async (i) => {
      const c = tbaChoices.current[i];
      if (!c) throw new Error("No such video; call open_tba first.");
      await chooseTba(c);
    },
    autoSync: async () => (src ? runAutoSync(src.url) : "No video is open."),
    setLocked,
    play: playVideo,
    step,
    skip,
    seek: seekVideo,
    setOffset: (o) => setOptions({ offset: round(o, 4) }),
  };
  useEffect(() => {
    const proxy: VideoController = {
      status: () => latest.current!.status(),
      openYouTube: (u) => latest.current!.openYouTube(u),
      openTba: () => latest.current!.openTba(),
      chooseTba: (i) => latest.current!.chooseTba(i),
      autoSync: () => latest.current!.autoSync(),
      setLocked: (on) => latest.current!.setLocked(on),
      play: (on) => latest.current!.play(on),
      step: (n) => latest.current!.step(n),
      skip: (s) => latest.current!.skip(s),
      seek: (t) => latest.current!.seek(t),
      setOffset: (o) => latest.current!.setOffset(o),
    };
    videoControllers.set(pane.id, proxy);
    return () => void (videoControllers.get(pane.id) === proxy && videoControllers.delete(pane.id));
  }, [pane.id]);
  useEffect(() => () => void (cancelSync.current && (cancelSync.current.cancelled = true)), []);

  const fileInput = (
    <input
      type="file"
      accept="video/*,.mkv,.mov,.m4v,.webm,.mp4"
      hidden
      aria-label="Video file"
      onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (f) open(f, f.name);
      }}
    />
  );
  const youtubeForm = entry === "youtube" && (
    <form
      className="st-video-row"
      onSubmit={(e) => {
        e.preventDefault();
        const url = String(new FormData(e.currentTarget).get("url") ?? "");
        setEntry(null);
        void openYouTube(url).catch(fail);
      }}
    >
      <input name="url" type="text" autoFocus placeholder="https://www.youtube.com/watch?v=…" aria-label="YouTube link" spellCheck={false} />
      <button className="st-btn st-btn-sm st-btn-primary" type="submit">
        Download
      </button>
      <button className="st-btn st-btn-sm" type="button" onClick={() => setEntry(null)}>
        Cancel
      </button>
    </form>
  );
  const keyForm = entry === "tba-key" && (
    <form
      className="st-video-row"
      onSubmit={(e) => {
        e.preventDefault();
        usePrefs.getState().set({ tbaKey: String(new FormData(e.currentTarget).get("key") ?? "") });
        setEntry(null);
        setStatus(null);
      }}
    >
      <input name="key" type="password" autoFocus defaultValue={tbaKey} placeholder="TBA API key" aria-label="TBA API key" spellCheck={false} />
      <button className="st-btn st-btn-sm st-btn-primary" type="submit">
        Save key
      </button>
      <a className="st-btn st-btn-sm" href="https://www.thebluealliance.com/account" target="_blank" rel="noreferrer">
        Get a key
      </a>
    </form>
  );
  const askYouTube = () => {
    if (!videoHost()) return fail(new Error(NEEDS_DESKTOP));
    setEntry("youtube");
  };
  const sourceButtons = (
    <>
      <label className="st-btn st-btn-sm">
        <FolderOpen size={13} /> Video file…
        {fileInput}
      </label>
      <button className="st-btn st-btn-sm" onClick={askYouTube}>
        <Link2 size={13} /> YouTube link
      </button>
      <button className="st-btn st-btn-sm" onClick={(e) => void tba([e.clientX, e.clientY])} title={tbaKey ? "This match's video on The Blue Alliance" : "Needs a TBA API key"}>
        <Trophy size={13} /> The Blue Alliance
      </button>
    </>
  );

  const disabled = !src || locked;
  return (
    <div className="st-video">
      {src && (
        <div className="st-opts">
          <Film size={13} />
          <span className="st-video-name" title={src.name}>
            {src.name.length > 42 ? `${src.name.slice(0, 40)}…` : src.name}
          </span>
          <button
            className="st-btn st-btn-sm"
            onClick={(e) =>
              openMenu(e.clientX, e.clientY, [
                { label: "Video file…", run: () => (document.querySelector(`[data-pane="${CSS.escape(pane.id)}"] input[aria-label="Video file"]`) as HTMLInputElement | null)?.click() },
                { label: "YouTube link…", run: askYouTube },
                { label: "The Blue Alliance", run: () => void tba([e.clientX, e.clientY]) },
                { separator: true },
                { label: "TBA API key…", run: () => setEntry("tba-key") },
                { label: "Close video", danger: true, run: () => (setSrc(null), shareVideo(pane.id, null), setOptions({ video: undefined, youtube: undefined, locked: false })) },
              ])
            }
          >
            Change video
          </button>
          {fileInput}
          <button className="st-btn st-btn-sm" disabled={!log} onClick={() => void runAutoSync(src.url)} title="Find the match timer on the score overlay and lock the video to the log">
            <ScanLine size={13} /> Sync from overlay
          </button>
          <span className="st-sep" />
          <label title="Video time at the log's first timestamp, seconds">
            Offset
            <input type="number" step={round(1 / fps, 4)} value={offset} disabled={!locked} onChange={(e) => setOptions({ offset: Number(e.target.value) || 0 })} aria-label="Video offset in seconds" />
            <span className="st-unit">s</span>
          </label>
        </div>
      )}
      {src && (youtubeForm || keyForm) && <div className="st-opts">{youtubeForm || keyForm}</div>}
      {status && (
        <div className={`st-video-status ${status.error ? "is-error" : ""}`} role="status">
          <span>{status.text}</span>
          {status.progress !== undefined && <progress max={1} value={status.progress} aria-label="Progress" />}
          {status.cancel ? (
            <button className="st-btn st-btn-sm" onClick={status.cancel}>
              Stop
            </button>
          ) : (
            <button className="st-icon-btn" aria-label="Dismiss" onClick={() => setStatus(null)}>
              <X size={12} />
            </button>
          )}
        </div>
      )}
      <div className="st-video-stage">
        {src ? (
          <video ref={video} src={src.url} controls={false} muted playsInline preload="auto" aria-label="Match video" />
        ) : (
          <div className="st-video-start">
            <Film size={22} />
            <strong>Add a match video</strong>
            <p>Open a video file, download one from YouTube, or get this match's video from The Blue Alliance. Videos with a score overlay line up with the log by themselves.</p>
            <div className="st-video-row">{sourceButtons}</div>
            {youtubeForm}
            {keyForm}
            {!videoHost() && <p className="st-muted">YouTube and The Blue Alliance downloads need the Mayhem desktop app.</p>}
            {videoHost() && !tbaKey && entry !== "tba-key" && (
              <button className="st-btn st-btn-sm" onClick={() => setEntry("tba-key")}>
                <KeyRound size={13} /> Add a TBA API key
              </button>
            )}
          </div>
        )}
        {src && outside && <div className="st-empty-hint">{outside === "before" ? "The video hasn't started at this point in the log" : "The video has ended at this point in the log"}</div>}
      </div>
      {src && (
        <div className="st-video-controls" role="toolbar" aria-label="Video controls">
          <button className={`st-icon-btn ${locked ? "is-locked" : ""}`} aria-label={locked ? "Unlock video from the log" : "Lock video to the log"} aria-pressed={locked} title={locked ? "Unlock: move the video on its own (↑/↓)" : "Lock: the frame on screen is the log cursor's moment; the video then follows the log (↑/↓)"} disabled={!log} onClick={() => setLocked(!locked)}>
            {locked ? <Lock size={14} /> : <LockOpen size={14} />}
          </button>
          <button className="st-icon-btn" aria-label="Video back 5 seconds" title="Back 5 s (,)" disabled={disabled} onClick={() => skip(-5)}>
            <ChevronsLeft size={15} />
          </button>
          <button className="st-icon-btn" aria-label="Previous frame" title="Previous frame (←)" disabled={disabled} onClick={() => step(-1)}>
            <StepBack size={14} />
          </button>
          <button className="st-icon-btn" aria-label={playing && !locked ? "Pause video" : "Play video"} title="Play / pause the video (/)" disabled={disabled} onClick={() => playVideo(!playing)}>
            {playing && !locked ? <Pause size={14} /> : <Play size={14} />}
          </button>
          <button className="st-icon-btn" aria-label="Next frame" title="Next frame (→)" disabled={disabled} onClick={() => step(1)}>
            <StepForward size={14} />
          </button>
          <button className="st-icon-btn" aria-label="Video forward 5 seconds" title="Forward 5 s (.)" disabled={disabled} onClick={() => skip(5)}>
            <ChevronsRight size={15} />
          </button>
          <div className="st-video-scrub">
            <input type="range" min={0} max={duration || 1} step={1 / fps} value={Math.min(time, duration || 1)} disabled={disabled} aria-label="Video position" onChange={(e) => seekVideo(Number(e.target.value))} />
          </div>
          <span className="st-video-time" aria-label="Video time">
            {formatTime(time, 2)} / {formatTime(duration, 1)}
          </span>
          <span className="st-video-sync">{locked ? `locked · ${offset >= 0 ? "+" : ""}${offset.toFixed(2)} s` : `${fps} fps`}</span>
        </div>
      )}
    </div>
  );
}
