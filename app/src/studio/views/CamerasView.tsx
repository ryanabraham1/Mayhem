import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Camera, Maximize2, Minimize2, Plus, RefreshCw } from "lucide-react";
import type { Pane } from "../core/layout.ts";
import { useStudio } from "../store";
import { openMenu } from "../Menu";
import { cameraHost, onCamerasChanged, orionStreamUrl, type CameraFile, type CameraRecording } from "../video/cameraHost";
import { cameraNow, orionCameras, orionSimActive, toRendered, verticalFov, type OrionCamera } from "../core/orion.ts";
import { sourceKey } from "./fieldObjects";
import { viewTime } from "../timeSelection";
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
function RecordedCameras({ pane }: { pane: Pane }) {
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

const Field3D = lazy(() => import("./Field3D"));

/** The cameras of an Orion in a log or a live session. With the simulator's true camera poses (camera_pose), each
 * camera's view drawn from the 3D field; live from a real robot, Orion's own preview video; otherwise the
 * recordings downloaded from Orion, lined up with the log. One view, whatever the source. */
export function CamerasView({ pane }: { pane: Pane }) {
  const live = useStudio((s) => s.live);
  // The camera names (and which of them the simulator poses): a live log's entries grow, so read them each update.
  const names = useStudio((s) => (s.log ? orionCameras(s.log).map((c) => `${c.name}${c.cameraPose ? "*" : ""}`).join(",") : ""));
  const simulated = names.split(",").filter((n) => n.endsWith("*")).length > 0;
  if (simulated) return <SimulatedCameras pane={pane} />;
  if (live) return <LiveCameras />;
  return <RecordedCameras pane={pane} />;
}

/** The tiles, one per camera; one enlarged fills the view. */
function useBig() {
  const [big, setBig] = useState<string | null>(null);
  return { big, toggle: (name: string) => setBig((b) => (b === name ? null : name)) };
}

function TileCaption({ name, stats, big, toggle }: { name: string; stats: string; big: boolean; toggle: () => void }) {
  return (
    <figcaption>
      <span title={name}>{name}</span>
      {stats && <span className="st-camera-stats">{stats}</span>}
      <button className="st-icon-btn" aria-label={big ? "Show all cameras" : `Enlarge ${name}`} title={big ? "Show all cameras" : "Enlarge"} onClick={toggle}>
        {big ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
      </button>
    </figcaption>
  );
}

const statsText = (fps?: number, latencyMs?: number) => [fps !== undefined ? `${fps.toFixed(0)} fps` : "", latencyMs !== undefined ? `${latencyMs.toFixed(0)} ms` : ""].filter(Boolean).join(" · ");

/** The season the dashboard's field views are set to (the Cameras view draws the same field). */
function useSeasonOption(): string | undefined {
  return useStudio((s) => {
    for (const d of s.workspace.dashboards)
      for (const p of Object.values(d.panes)) if ((p.kind === "field3d" || p.kind === "field2d") && p.options?.season !== undefined) return String(p.options.season);
    return undefined;
  });
}

/** Orion's simulator: each camera's view of the 3D field from its true pose and lens, with the tags it detected outlined on it. */
function SimulatedCameras({ pane }: { pane: Pane }) {
  const log = useStudio((s) => s.log);
  const time = useStudio(viewTime);
  const { big, toggle } = useBig();
  const cams = useMemo(() => (log ? orionCameras(log).filter((c) => c.cameraPose) : []), [log, log?.entries.length]);
  if (!log) return null;
  const active = orionSimActive(log, time);
  const tiles = big && cams.some((c) => c.name === big) ? cams.filter((c) => c.name === big) : cams;
  return (
    <div className="st-video st-cameras">
      <div className="st-opts">
        <Camera size={13} />
        <span>
          Orion simulator · {cams.length} camera{cams.length === 1 ? "" : "s"} · {active ? "drawn from each camera's pose" : "not running at this point"}
        </span>
      </div>
      <div className={`st-camera-grid is-${Math.min(tiles.length, 4)}`}>
        {tiles.map((c) => (
          <SimulatedCamera key={c.name} paneId={pane.id} cam={c} time={time} big={big === c.name} toggle={() => toggle(c.name)} />
        ))}
      </div>
    </div>
  );
}

function SimulatedCamera({ paneId, cam, time, big, toggle }: { paneId: string; cam: OrionCamera; time: number; big: boolean; toggle: () => void }) {
  const log = useStudio((s) => s.log)!;
  const season = useSeasonOption();
  const now = cameraNow(log, cam, time);
  const info = now.info;
  const fov = info ? Math.round(verticalFov(info) * 100) / 100 : 50;
  const aspect = info ? info.width / info.height : 4 / 3;
  // A 3D field of its own, looking out of the camera (Field3D's robot camera with a camera override pose).
  const inner = useMemo<Pane>(
    () => ({
      id: `${paneId}:orion:${cam.name}`,
      kind: "field3d",
      signals: [{ id: cam.cameraPose! }],
      options: { embedded: true, camera: "fixed", fov, cameraAspect: aspect, [sourceKey({ id: cam.cameraPose! })]: JSON.stringify({ type: "camera" }), ...(season ? { season } : {}) },
    }),
    [paneId, cam.name, cam.cameraPose, fov, aspect, season],
  );
  const w = info?.width ?? 4,
    h = info?.height ?? 3;
  const seen = now.observation?.tags ?? [];
  const stale = now.age !== undefined && now.age > 1;
  return (
    <figure className={`st-camera st-camera-sim ${big ? "is-big" : ""} ${now.tagIds.length ? "sees-tags" : ""}`} aria-label={`Camera ${cam.name}`} data-tags={now.tagIds.join(",")}>
      <div className="st-camera-render">
        <Suspense fallback={null}>
          <Field3D pane={inner} />
        </Suspense>
        {info && (
          <svg className="st-camera-overlay" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label={seen.length ? `Tags seen: ${seen.map((t) => t.id).join(", ")}` : "No tags seen"}>
            {seen.map((t) => {
              const pts = t.corners.map(([u, v]) => toRendered(info, u, v));
              const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length,
                cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
              return (
                <g key={t.id} className={t.usedInPose ? "is-used" : ""}>
                  <polygon points={pts.map((p) => p.join(",")).join(" ")} vectorEffect="non-scaling-stroke" />
                  <text x={cx} y={cy} fontSize={Math.max(12, h / 22)} textAnchor="middle" dominantBaseline="central">
                    {t.id}
                  </text>
                </g>
              );
            })}
          </svg>
        )}
      </div>
      {!info && <div className="st-camera-note">Waiting for the camera's lens (camera_info)…</div>}
      {info && !now.observation && now.tagIds.length > 0 && <div className="st-camera-note">Sees tags {now.tagIds.join(", ")}</div>}
      {stale && <div className="st-camera-note">No frame from this camera for {now.age!.toFixed(1)} s</div>}
      <TileCaption name={cam.name} stats={[statsText(now.fps, now.latencyMs), now.tagIds.length ? `tags ${now.tagIds.join(", ")}` : "no tags"].filter(Boolean).join(" · ")} big={big} toggle={toggle} />
    </figure>
  );
}

interface Stream {
  name: string;
  url?: string;
}

/** A real robot, live: each Orion camera's preview video, from the Orions connected to the robot. */
function LiveCameras() {
  const live = useStudio((s) => s.live)!;
  const log = useStudio((s) => s.log);
  const time = useStudio(viewTime);
  const names = useStudio((s) => (s.log ? orionCameras(s.log).map((c) => c.name).join(",") : ""));
  const host = cameraHost();
  const { big, toggle } = useBig();
  const [streams, setStreams] = useState<Stream[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!host?.orions || !host.orionCameras || live.state !== "connected") return;
    let gone = false;
    setError(null);
    void (async () => {
      const found: Stream[] = [];
      const problems: string[] = [];
      for (const o of await host.orions!(live.host)) {
        try {
          for (const c of await host.orionCameras!(o.host)) found.push({ name: c.nickname, url: orionStreamUrl(o.host, c.id) });
        } catch (e) {
          problems.push(e instanceof Error ? e.message : String(e));
        }
      }
      if (gone) return;
      setStreams(found);
      setError(found.length ? null : (problems[0] ?? null));
    })();
    return () => void (gone = true);
  }, [host, live.host, live.state, tries]);

  const cams = useMemo(() => (log ? orionCameras(log) : []), [log, names]);
  // Every camera the robot's NetworkTables names, and any other camera an Orion streams.
  const all = [...new Set([...cams.map((c) => c.name), ...(streams ?? []).map((s) => s.name)])].sort();
  const tiles = big && all.includes(big) ? [big] : all;
  return (
    <div className="st-video st-cameras">
      <div className="st-opts">
        <Camera size={13} />
        <span>{all.length ? `Live from ${live.host} · ${all.length} camera${all.length === 1 ? "" : "s"}` : streams === null && host ? "Looking for Orion cameras…" : "No Orion cameras on this robot"}</span>
        <span className="st-sep" />
        <button className="st-icon-btn" aria-label="Look for Orion cameras again" title="Look again" onClick={() => setTries((n) => n + 1)}>
          <RefreshCw size={13} />
        </button>
      </div>
      {error && (
        <div className="st-video-status is-error" role="alert">
          {error}
        </div>
      )}
      {all.length > 0 && (
        <div className={`st-camera-grid is-${Math.min(tiles.length, 4)}`}>
          {tiles.map((name) => {
            const cam = cams.find((c) => c.name === name);
            const now = cam && log ? cameraNow(log, cam, time) : undefined;
            return (
              <LiveCamera
                key={name}
                name={name}
                url={streams?.find((s) => s.name === name)?.url}
                desktop={!!host?.orions}
                stats={now ? [statsText(now.fps, now.latencyMs), now.tagIds.length ? `tags ${now.tagIds.join(", ")}` : ""].filter(Boolean).join(" · ") : ""}
                big={big === name}
                toggle={() => toggle(name)}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

function LiveCamera({ name, url, desktop, stats, big, toggle }: { name: string; url?: string; desktop: boolean; stats: string; big: boolean; toggle: () => void }) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => setFailed(false), [url]);
  return (
    <figure className={`st-camera ${big ? "is-big" : ""}`} aria-label={`Camera ${name}`}>
      {url && !failed && <img src={attempt ? `${url}&try=${attempt}` : url} alt={`${name} live video`} onError={() => setFailed(true)} />}
      {url && failed && (
        <div className="st-camera-note">
          Orion stopped sending video (too many viewers, or the field's bandwidth limit).{" "}
          <button className="st-btn st-btn-sm" onClick={() => (setFailed(false), setAttempt((n) => n + 1))}>
            Try again
          </button>
        </div>
      )}
      {!url && <div className="st-camera-note">{desktop ? "No video: this camera's Orion isn't reachable from this computer." : "Live video plays in the Mayhem desktop app."}</div>}
      <TileCaption name={name} stats={stats} big={big} toggle={toggle} />
    </figure>
  );
}
