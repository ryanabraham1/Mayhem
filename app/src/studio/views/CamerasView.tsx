import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Camera, Maximize2, Minimize2, Plus, RefreshCw } from "lucide-react";
import type { Pane } from "../core/layout.ts";
import { useStudio } from "../store";
import { openMenu } from "../Menu";
import { cameraHost, onCamerasChanged, type CameraFile, type CameraRecording } from "../video/cameraHost";
import { frameIndexOffset, logClock, pairCameras, recordingName, robotClockOffset, type CameraPairing } from "../video/cameraSync";
import { followLog, type Outside } from "../video/follow";
import "../studio-nav.css";

const key = (r: CameraRecording, f: CameraFile) => `${r.key}/${f.camera}`;

/** One camera, following the log's cursor from the offset Orion's robot-clock stamps give it. */
function CameraTile({ pairing, offset, big, toggle }: { pairing: CameraPairing; offset: number | null | undefined; big: boolean; toggle: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [outside, setOutside] = useState<Outside>(null);
  const host = cameraHost();
  const url = useMemo(() => host?.url(pairing.recording, pairing.file) ?? "", [host, pairing.recording, pairing.file]);
  useEffect(() => {
    const v = video.current;
    if (!v || typeof offset !== "number") return;
    return followLog(v, offset, 30, setOutside);
  }, [offset, url]);
  const from = pairing.recording.device || recordingName(pairing.recording);
  const name = from === pairing.file.camera ? from : `${pairing.file.camera} · ${from}`;
  const note =
    offset === undefined
      ? "Lining up…"
      : offset === null
        ? "Can't place this video on the log's time line: Orion wasn't synced with the robot and the log has no frame indices for it."
        : outside === "before"
          ? "Not recording yet at this point in the log"
          : outside === "after"
            ? "Recording ended before this point in the log"
            : null;
  return (
    <figure className={`st-camera ${big ? "is-big" : ""}`} aria-label={`Camera ${pairing.file.camera}`}>
      <video ref={video} src={url} muted playsInline preload="auto" aria-label={`${pairing.file.camera} camera video`} />
      {note && <div className="st-camera-note">{note}</div>}
      <figcaption>
        <span title={name}>{name}</span>
        <button className="st-icon-btn" aria-label={big ? `Show all cameras` : `Enlarge ${pairing.file.camera}`} title={big ? "Show all cameras" : "Enlarge"} onClick={toggle}>
          {big ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
        </button>
      </figcaption>
    </figure>
  );
}

/** Every Orion camera recording that goes with the open log, side by side and lined up with it by the robot
 * clock Orion stamps on each frame (video/cameraSync.ts). Recordings are downloaded from Orion on the Logs page.
 * `cameras` (pane option): recordings added by hand, as `<recording key>/<camera>` keys separated by commas. */
export function CamerasView({ pane }: { pane: Pane }) {
  const log = useStudio((s) => s.log);
  const [recordings, setRecordings] = useState<CameraRecording[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offsets, setOffsets] = useState<Record<string, number | null>>({});
  const [big, setBig] = useState<string | null>(null);
  const host = cameraHost();
  const added = useMemo(() => String(pane.options?.cameras ?? "").split(",").filter(Boolean), [pane.options?.cameras]);

  const load = useCallback(() => {
    const h = cameraHost();
    if (!h) return;
    h.list().then(
      (list) => {
        setRecordings(list);
        setError(null);
      },
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );
  }, []);
  useEffect(() => {
    load();
    return onCamerasChanged(load);
  }, [load]);

  const clock = useMemo(() => (log ? logClock(log) : null), [log]);
  const shown = useMemo(() => {
    if (!clock || !recordings) return [];
    const paired = pairCameras(clock, recordings);
    const have = new Set(paired.map((p) => key(p.recording, p.file)));
    for (const k of added) {
      if (have.has(k)) continue;
      const r = recordings.find((x) => k.startsWith(`${x.key}/`));
      const f = r?.files.find((x) => key(r, x) === k && x.mp4);
      if (r && f) paired.push({ recording: r, file: f, named: false, overlap: null });
    }
    return paired;
  }, [clock, recordings, added]);

  // Each camera's offset: from Orion's robot-clock stamp, else from the frame indices the log captured.
  useEffect(() => {
    if (!clock) return;
    let live = true;
    const next: Record<string, number | null> = {};
    const pending: Promise<void>[] = [];
    for (const p of shown) {
      const k = key(p.recording, p.file);
      const direct = robotClockOffset(clock, p.file);
      if (direct !== null) next[k] = direct;
      else if (!clock.frameIndex.has(p.file.camera)) next[k] = null;
      else
        pending.push(
          (cameraHost()?.frameTimes(p.recording, p.file) ?? Promise.resolve([])).then(
            (times) => void (next[k] = frameIndexOffset(clock, p.file, times)),
            () => void (next[k] = null),
          ),
        );
    }
    setOffsets({ ...next });
    void Promise.all(pending).then(() => live && setOffsets({ ...next }));
    return () => void (live = false);
  }, [clock, shown]);

  const setAdded = (keys: string[]) =>
    useStudio.getState().updatePane(pane.id, (p) => {
      const options = { ...p.options };
      if (keys.length) options.cameras = keys.join(",");
      else delete options.cameras;
      return { ...p, options };
    });
  const addMenu = (e: React.MouseEvent) => {
    const showing = new Set(shown.map((p) => key(p.recording, p.file)));
    const items = (recordings ?? []).flatMap((r) =>
      r.files.filter((f) => f.mp4 && !showing.has(key(r, f))).map((f) => ({ label: `${recordingName(r)} · ${r.device} · ${f.camera}`, run: () => setAdded([...added, key(r, f)]) })),
    );
    openMenu(e.clientX, e.clientY, items.length ? items : [{ label: "Every downloaded camera is showing", disabled: true, run: () => undefined }]);
  };

  if (!host)
    return (
      <div className="st-video-start">
        <Camera size={22} />
        <strong>Orion camera recordings</strong>
        <p>Camera recordings from Orion play here in the Mayhem desktop app, lined up with the log.</p>
      </div>
    );
  if (!log)
    return (
      <div className="st-video-start">
        <Camera size={22} />
        <strong>Open a log</strong>
        <p>The Orion camera recordings made while it was being written show here, lined up with it.</p>
      </div>
    );
  const focus = big && shown.some((p) => key(p.recording, p.file) === big) ? big : null;
  const tiles = focus ? shown.filter((p) => key(p.recording, p.file) === focus) : shown;
  const synced = shown.filter((p) => typeof offsets[key(p.recording, p.file)] === "number").length;
  return (
    <div className="st-video st-cameras">
      <div className="st-opts">
        <Camera size={13} />
        <span>
          {shown.length ? `${[...new Set(shown.map((p) => recordingName(p.recording)))].join(", ")} · ${shown.length} camera${shown.length === 1 ? "" : "s"} · ${synced === shown.length ? "lined up by the robot clock" : `${synced} lined up`}` : recordings ? "No cameras for this log" : "Looking for camera recordings…"}
        </span>
        <span className="st-sep" />
        <button className="st-btn st-btn-sm" onClick={addMenu} disabled={!recordings?.length}>
          <Plus size={13} /> Add camera
        </button>
        {added.length > 0 && (
          <button className="st-btn st-btn-sm" onClick={() => setAdded([])}>
            Remove added
          </button>
        )}
        <button className="st-icon-btn" aria-label="Look for camera recordings again" title="Look again" onClick={load}>
          <RefreshCw size={13} />
        </button>
      </div>
      {error && (
        <div className="st-video-status is-error" role="alert">
          {error}
        </div>
      )}
      {shown.length ? (
        <div className={`st-camera-grid is-${Math.min(tiles.length, 4)}`}>
          {tiles.map((p) => {
            const k = key(p.recording, p.file);
            return <CameraTile key={k} pairing={p} offset={offsets[k]} big={focus === k} toggle={() => setBig(focus === k ? null : k)} />;
          })}
        </div>
      ) : (
        recordings && (
          <div className="st-video-start">
            <Camera size={22} />
            <strong>No camera recordings for this log</strong>
            <p>
              {recordings.length
                ? "None of the downloaded Orion recordings were made while this log was being written. Add one by hand if it belongs here."
                : "Download Orion's camera recordings on the Logs page (Cameras). Each one then shows with the logs it was recorded alongside."}
            </p>
          </div>
        )
      )}
    </div>
  );
}
