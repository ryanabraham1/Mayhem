/** Which downloaded Orion camera recordings go with a robot log, and where each video sits on the log's time
 * line. No guessing is involved: Orion stamps every frame with the robot's clock (the roboRIO's FPGA time it
 * keeps in sync over NetworkTables), the clock robot logs are written in.
 *
 * - A recording goes with a log when the log names it (Orion publishes `/orion/<camera>/recording/file`, and a
 *   log that captures NetworkTables keeps it), or when its robot-clock span overlaps the log's. The robot clock
 *   restarts when the roboRIO boots, so where both say when they were made (Orion's wall-clock start, the
 *   log's logged system time) those have to agree too.
 * - The video's offset (Studio's video `offset`: the video time at the log's first timestamp) comes from
 *   `videoStartServerUs`, the robot time of video time 0. A recording made before Orion synced its clock has
 *   none; then the `/orion/<camera>/recording/frame_index` values the log captured, each stamped with that
 *   frame's capture time, place it against the recording's own frame times. Web-safe. */
import type { LogData } from "../core/source.ts";
import { SYSTEM_TIME_KEYS } from "./tba.ts";
import type { CameraFile, CameraRecording } from "./cameraHost.ts";

/** What lining cameras up needs from a log. Times are seconds of the robot clock. */
export interface LogClock {
  start: number;
  end: number;
  /** Wall-clock milliseconds since 1970 at robot time 0 (robot time t was wall time `wallMs + t·1000`); null
   * when the log has no system time. */
  wallMs: number | null;
  /** The `/orion/<camera>/recording/file` values the log captured, in time order. */
  files: { camera: string; t: number; file: string }[];
  /** The `/orion/<camera>/recording/frame_index` values the log captured, by camera. */
  frameIndex: Map<string, { t: ArrayLike<number>; v: ArrayLike<number> }>;
}

const ORION_TOPIC = /(?:^|\/)orion\/([^/]+)\/recording\/(file|frame_index)$/;
/** Two clocks that disagree by more than this are not the same session (a roboRIO reboot restarts its clock). */
const WALL_TOLERANCE_MS = 15 * 60 * 1000;

/** Milliseconds since 1970 from a logged clock in seconds, milliseconds or microseconds; null if implausible. */
export function epochMs(value: number): number | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  const ms = value > 1e14 ? value / 1e3 : value > 1e11 ? value : value * 1e3;
  const year = new Date(ms).getUTCFullYear();
  return year >= 2022 && year <= 2100 ? ms : null;
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** Seconds a log opened with others was moved from its own clock to line them up: the one Orion's values are in, else
 * the first. */
function movedBy(log: LogData): number {
  if (!log.merge) return 0;
  const orion = log.entries.find((e) => ORION_TOPIC.test(e.key));
  const from = orion && log.merge.sources.find((s) => s.prefix && orion.key.startsWith(`${s.prefix}/`));
  return log.merge.shift + (from?.offset ?? 0);
}

export function logClock(log: LogData): LogClock {
  const moved = movedBy(log);
  const files: LogClock["files"] = [];
  const frameIndex: LogClock["frameIndex"] = new Map();
  const seenFiles = new Set<string>();
  for (const e of log.entries) {
    const m = ORION_TOPIC.exec(e.key);
    if (!m) continue;
    const camera = m[1];
    // The same topic can be in a log twice (NT: and an AdvantageKit copy); one is enough.
    if (m[2] === "file") {
      if (seenFiles.has(camera)) continue;
      const s = log.texts(e.key);
      if (!s) continue;
      seenFiles.add(camera);
      for (let i = 0; i < s.v.length; i++) files.push({ camera, t: s.t[i] - moved, file: s.v[i] });
    } else if (!frameIndex.has(camera)) {
      const s = log.numbers(e.key);
      if (s) frameIndex.set(camera, moved ? { t: Array.from(s.t, (t) => t - moved), v: s.v } : s);
    }
  }
  files.sort((a, b) => a.t - b.t);
  let wallMs: number | null = null;
  const timeKey = SYSTEM_TIME_KEYS.find((k) => log.signal(k));
  const clock = timeKey ? log.numbers(timeKey) : null;
  if (clock) {
    const offsets: number[] = [];
    for (let i = 0; i < clock.v.length && offsets.length < 64; i++) {
      const ms = epochMs(clock.v[i]);
      if (ms !== null) offsets.push(ms - (clock.t[i] - moved) * 1000);
    }
    wallMs = median(offsets);
  }
  return { start: log.start - moved, end: log.end - moved, wallMs, files, frameIndex };
}

export interface CameraPairing {
  recording: CameraRecording;
  file: CameraFile;
  /** The log names this recording (it captured Orion's `recording/file` topic). */
  named: boolean;
  /** Seconds of the video that fall inside the log, when known. */
  overlap: number | null;
}

/** Where a camera's video sits on the robot clock: [start, end] seconds, or null if Orion never synced. */
export function videoSpan(recording: CameraRecording, file: CameraFile): [number, number] | null {
  if (file.videoStartServerUs === null || !Number.isFinite(file.videoStartServerUs)) return null;
  const start = file.videoStartServerUs / 1e6;
  return [start, start + Math.max(0, recording.durationS)];
}

/** The cameras that go with a log, the ones it names first, then by camera name. */
export function pairCameras(clock: LogClock, recordings: CameraRecording[]): CameraPairing[] {
  const named = new Set(clock.files.map((f) => f.file).filter(Boolean));
  const out: CameraPairing[] = [];
  for (const recording of recordings) {
    const started = recording.startedAt ? Date.parse(recording.startedAt) : NaN;
    for (const file of recording.files) {
      if (!file.mp4) continue;
      const span = videoSpan(recording, file);
      const overlap = span ? Math.min(span[1], clock.end) - Math.max(span[0], clock.start) : null;
      const isNamed = named.has(file.video);
      // Both clocks known: the video's start in wall time has to be about when Orion says it started.
      const sameSession = !span || clock.wallMs === null || !Number.isFinite(started) || Math.abs(clock.wallMs + span[0] * 1000 - started) < WALL_TOLERANCE_MS;
      if (isNamed || (overlap !== null && overlap > 1 && sameSession)) out.push({ recording, file, named: isNamed, overlap });
    }
  }
  return out.sort((a, b) => Number(b.named) - Number(a.named) || a.file.camera.localeCompare(b.file.camera) || (b.overlap ?? 0) - (a.overlap ?? 0));
}

/** Studio's video offset (video time at the log's first timestamp) from Orion's robot-clock stamp. */
export function robotClockOffset(clock: Pick<LogClock, "start">, file: CameraFile): number | null {
  return file.videoStartServerUs === null || !Number.isFinite(file.videoStartServerUs) ? null : clock.start - file.videoStartServerUs / 1e6;
}

/** Studio's video offset from the frame indices the log captured while this file was being recorded, against
 * the recording's frame times (µs of video time by frame index); null when the log has none for it. */
export function frameIndexOffset(clock: LogClock, file: CameraFile, frameTimesUs: ArrayLike<number>): number | null {
  const series = clock.frameIndex.get(file.camera);
  if (!series) return null;
  const names = clock.files.filter((f) => f.camera === file.camera);
  if (!names.some((f) => f.file === file.video)) return null;
  const offsets: number[] = [];
  let at = -1;
  for (let i = 0; i < series.t.length; i++) {
    const t = series.t[i];
    while (at + 1 < names.length && names[at + 1].t <= t) at++;
    if (at < 0 || names[at].file !== file.video) continue;
    const n = series.v[i];
    const videoUs = Number.isInteger(n) && n >= 0 && n < frameTimesUs.length ? frameTimesUs[n] : -1;
    if (videoUs < 0) continue;
    offsets.push(clock.start - (t - videoUs / 1e6));
  }
  return median(offsets);
}

/** A short name for a recording in lists: its match, or its label, or its id. */
export function recordingName(r: Pick<CameraRecording, "match" | "label" | "id">) {
  return r.match || r.label || r.id;
}
