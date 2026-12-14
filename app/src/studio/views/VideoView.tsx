import { useEffect, useRef, useState } from "react";
import { Film, Link2 } from "lucide-react";
import type { Pane } from "../core/layout.ts";
import { useStudio } from "../store";
import { formatTime } from "./canvas";

/** A match video played in step with the log. `offset` is the video time at the log's first timestamp;
 * "Sync here" sets it so the current video frame matches the cursor. */
export function VideoView({ pane }: { pane: Pane }) {
  const video = useRef<HTMLVideoElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [name, setName] = useState("");
  const offset = Number(pane.options?.offset ?? 0);
  const setOffset = (v: number) => useStudio.getState().updatePane(pane.id, (p) => ({ ...p, options: { ...p.options, offset: Math.round(v * 1000) / 1000 } }));
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  useEffect(
    () =>
      useStudio.subscribe((s, prev) => {
        const v = video.current;
        if (!v || !s.log || !url) return;
        const target = s.time - s.log.start + offset;
        if (s.playing !== prev.playing) {
          v.playbackRate = s.speed;
          if (s.playing) void v.play().catch(() => undefined);
          else v.pause();
        }
        if (s.speed !== v.playbackRate) v.playbackRate = Math.min(16, s.speed);
        // While playing, the video runs on its own clock; correct only real drift.
        if (Math.abs(v.currentTime - target) > (s.playing ? 0.25 : 0.02) && target >= 0 && target <= (v.duration || Infinity)) v.currentTime = target;
      }),
    [url, offset],
  );
  return (
    <div className="st-video">
      <div className="st-pane-options">
        <label className="st-btn st-btn-sm">
          <Film size={13} /> {url ? "Change video" : "Open video"}
          <input
            type="file"
            accept="video/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              setUrl(URL.createObjectURL(f));
              setName(f.name);
            }}
          />
        </label>
        {url && (
          <>
            <button
              className="st-btn st-btn-sm"
              onClick={() => {
                const s = useStudio.getState();
                if (video.current && s.log) setOffset(video.current.currentTime - (s.time - s.log.start));
              }}
              title="Make the frame on screen line up with the cursor"
            >
              <Link2 size={13} /> Sync here
            </button>
            <label>
              Offset
              <input type="number" step={0.05} value={offset} onChange={(e) => setOffset(Number(e.target.value) || 0)} aria-label="Video offset in seconds" />
            </label>
            <span className="st-muted" title={name}>
              {formatTime(offset, 2)}
            </span>
          </>
        )}
      </div>
      {url ? <video ref={video} src={url} controls={false} muted playsInline aria-label="Match video" /> : <div className="st-empty-hint">Open a match video; use Sync here to line it up with the log</div>}
    </div>
  );
}
