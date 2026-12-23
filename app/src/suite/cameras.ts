/** Camera recordings from Orion vision coprocessors, on the desktop. The Orions on the robot are found by
 * themselves: each is a NetworkTables client of the robot named `orion-<device name>`, and the robot's
 * `$clients` list says where each one connects from. Mayhem lists what each Orion recorded, has it convert a
 * recording to MP4 when it hasn't yet, copies the videos to this computer (src-tauri/src/cameras.rs), on
 * request or by itself after each match, and gives Studio's Cameras view what it plays
 * (studio/video/cameraHost.ts). */
import { useRef, useEffect } from "react";
import { create } from "zustand";
import { camerasChanged, type CameraFile, type CameraHost, type CameraRecording } from "../studio/video/cameraHost";
import { robotAddress } from "../studio/core/nt4.ts";
import { decodeMsgpack } from "../studio/core/msgpack.ts";
import { decodeNT4 } from "./core/nt4.ts";
import { desktop, invoke } from "./native";

/** An Orion recording as Orion's `GET /recordings` lists it (docs/API.md in orion-vision). */
export type OrionRecording = Omit<CameraRecording, "host" | "device" | "downloadedAt" | "key" | "files"> & {
  files: (CameraFile & { complete?: boolean; interrupted?: boolean })[];
};
export type LocalRecording = CameraRecording & { dir: string };

/** An Orion to get recordings from: found on the robot (named by its NetworkTables name), or typed. */
export interface OrionDevice {
  name: string;
  host: string;
  source: "robot" | "typed";
}

interface ExportState {
  state: "idle" | "running" | "paused" | "done" | "failed" | "canceled";
  recording: string | null;
  index: number;
  count: number;
  frame: number;
  frames: number;
  error: string | null;
  available: boolean;
  unavailableReason: string | null;
}

interface CameraJob {
  state: "downloading" | "done" | "error" | "cancelled";
  doneBytes: number;
  detail?: string | null;
}

const SCHEME = "mayhem-camera";
const SETTINGS_KEY = "mayhem.orion.v1";
/** Orion's own address on a robot network (docs/IMAGE.md there), tried when nothing else is known. */
export const DEFAULT_ORION = "orion.local";
/** How often auto-download looks for new recordings. */
const AUTO_MS = 60_000;

export interface OrionSettings {
  /** Orions to ask besides those found on the robot: addresses separated by commas. */
  hosts: string;
  /** Download each new recording by itself. */
  auto: boolean;
}
export function loadOrionSettings(): OrionSettings {
  try {
    const v = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") as Partial<OrionSettings>;
    return { hosts: typeof v.hosts === "string" ? v.hosts : "", auto: v.auto === true };
  } catch {
    return { hosts: "", auto: false };
  }
}
function saveOrionSettings(s: OrionSettings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    /* Only the settings are lost; they can be set again. */
  }
}
export const splitHosts = (hosts: string) => [...new Set(hosts.split(/[,\s]+/).map((h) => h.trim()).filter(Boolean))];

/** The Orions in a robot's NetworkTables `$clients` list (`[{ id, conn }]`, conn = "ip:port"): clients named
 * `orion-<name>` (ntcore adds `@n` to a repeated name). */
export function orionsInClients(clients: unknown): OrionDevice[] {
  if (!Array.isArray(clients)) return [];
  const out: OrionDevice[] = [];
  for (const c of clients) {
    if (!c || typeof c !== "object") continue;
    const { id, conn } = c as { id?: unknown; conn?: unknown };
    const m = typeof id === "string" ? /^orion-(.+?)(?:@\d+)?$/.exec(id) : null;
    const host = typeof conn === "string" ? conn.replace(/^\[(.*)\]:\d+$/, "$1").replace(/^([^:]+):\d+$/, "$1") : "";
    if (m && host && !out.some((d) => d.host === host)) out.push({ name: m[1], host, source: "robot" });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Asks the robot's NetworkTables server which Orions are connected to it. */
export function orionsOnRobot(address: string, timeoutMs = 4000): Promise<OrionDevice[]> {
  const { host, port } = robotAddress(address);
  return new Promise((resolve, reject) => {
    let ws: WebSocket;
    let clientsId = -1;
    const finish = (result: OrionDevice[] | Error) => {
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    const timer = setTimeout(() => finish(new Error(`The robot at ${host} didn't say which Orions are connected.`)), timeoutMs);
    try {
      ws = new WebSocket(`ws://${host}:${port}/nt/mayhem-orion-finder`, ["v4.1.networktables.first.wpi.edu", "networktables.first.wpi.edu"]);
    } catch {
      return finish(new Error(`Can't reach the robot at ${host}.`));
    }
    ws.binaryType = "arraybuffer";
    ws.onopen = () => ws.send(JSON.stringify([{ method: "subscribe", params: { topics: ["$clients"], subuid: 1, options: {} } }]));
    ws.onerror = () => finish(new Error(`Can't reach the robot at ${host}.`));
    ws.onmessage = (e) => {
      if (typeof e.data === "string") {
        for (const m of JSON.parse(e.data) as { method?: string; params?: { name?: string; id?: number } }[])
          if (m.method === "announce" && m.params?.name === "$clients" && typeof m.params.id === "number") clientsId = m.params.id;
        return;
      }
      for (const v of decodeNT4(e.data as ArrayBuffer)) {
        if (v[0] !== clientsId || !(v[3] instanceof Uint8Array)) continue;
        try {
          return finish(orionsInClients(decodeMsgpack(v[3])));
        } catch {
          return finish(new Error("The robot's client list couldn't be read."));
        }
      }
    };
  });
}

export async function orionRecordings(host: string): Promise<OrionRecording[]> {
  const list = JSON.parse(await invoke<string>("orion_recordings", { host })) as unknown;
  if (!Array.isArray(list)) throw new Error(`Orion at ${host} sent something that isn't a list of recordings.`);
  return list as OrionRecording[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export interface Progress {
  text: string;
  /** 0–1 when known. */
  fraction?: number;
}
export interface Cancel {
  cancelled: boolean;
}

/** Recorded to the end (not still recording); a recording cut by a crash counts. */
export const finished = (r: OrionRecording) => r.files.length > 0 && r.files.every((f) => f.complete !== false || f.interrupted);

/** Waits for the Orion to convert a recording's videos to MP4 (asking it to, when it hasn't); returns the
 * recording as Orion lists it afterwards, every camera with its MP4. */
async function converted(host: string, rec: OrionRecording, onProgress: (p: Progress) => void, cancel: Cancel): Promise<OrionRecording> {
  const missing = () => rec.files.filter((f) => !f.mp4);
  if (!missing().length) return rec;
  let asked = false;
  for (;;) {
    if (cancel.cancelled) throw new Error("Stopped.");
    let s = JSON.parse(await invoke<string>("orion_export_state", { host })) as ExportState;
    if (!s.available) throw new Error(`Orion can't make MP4s: ${s.unavailableReason ?? "it has no ffmpeg with an H.264 encoder"}.`);
    const ours = s.recording === rec.id;
    const running = s.state === "running" || s.state === "paused";
    if (ours && asked && !running) {
      if (s.state === "failed") throw new Error(`Orion couldn't convert ${rec.id}: ${s.error ?? "the conversion failed"}.`);
      if (s.state === "canceled") throw new Error("The conversion was stopped on the Orion.");
      const again = (await orionRecordings(host)).find((r) => r.id === rec.id);
      if (!again) throw new Error(`Orion no longer has ${rec.id}.`);
      rec = again;
      if (!missing().length) return rec;
      throw new Error(`Orion finished converting but ${missing().map((f) => f.camera).join(", ")} still has no MP4.`);
    }
    if (!ours && running) {
      onProgress({ text: `Waiting: Orion is converting another recording (${s.recording ?? "?"})…` });
      await sleep(1500);
      continue;
    }
    if (!running) {
      try {
        s = JSON.parse(await invoke<string>("orion_export", { host, id: rec.id })) as ExportState;
        asked = true;
      } catch (e) {
        // Busy: another conversion started, or Orion is recording; wait and try again.
        if (!/busy|recording|in progress/i.test(e instanceof Error ? e.message : String(e))) throw e;
        onProgress({ text: "Waiting: Orion is busy (recording or converting)…" });
        await sleep(2000);
        continue;
      }
    }
    const part = s.frames > 0 ? s.frame / s.frames : 0;
    onProgress({
      text: s.state === "paused" ? "Waiting: Orion pauses conversions while it records…" : `Orion is converting to MP4${s.count > 1 ? ` (${s.index + 1} of ${s.count})` : ""}…`,
      fraction: s.count > 0 ? Math.min(1, (s.index + part) / s.count) : undefined,
    });
    await sleep(1000);
  }
}

/** Copies an Orion recording to this computer, converting it to MP4 on the Orion first if needed. */
async function downloadRecording(device: OrionDevice, rec: OrionRecording, onProgress: (p: Progress) => void, cancel: Cancel): Promise<void> {
  const ready = await converted(device.host, rec, onProgress, cancel);
  const job = await invoke<string>("camera_download", { host: device.host, device: device.name, recording: JSON.stringify(ready) });
  for (;;) {
    if (cancel.cancelled) await invoke<void>("camera_cancel", { job });
    const j = await invoke<CameraJob>("camera_job", { job });
    if (j.state === "done") return;
    if (j.state === "cancelled") throw new Error("Stopped.");
    if (j.state === "error") throw new Error(j.detail ?? "The download failed.");
    onProgress({ text: `Downloading… ${(j.doneBytes / 1e6).toFixed(0)} MB` });
    await sleep(400);
  }
}

/** Where an Orion's recording is in the store: `<device>/<recording id>`. */
export const recordingKey = (device: string, id: string) => `${device}/${id}`;

interface OrionStore {
  settings: OrionSettings;
  /** The Orions last asked: found on the robot, then typed. */
  devices: OrionDevice[];
  /** What finding Orions on the robot came to (null before trying). */
  robotNote: { ok: boolean; text: string } | null;
  /** Each Orion's recordings by device name, or why they couldn't be listed. */
  listings: Record<string, { recordings: OrionRecording[]; error?: string }>;
  local: LocalRecording[];
  loading: boolean;
  /** Downloads under way and failed, by recordingKey. */
  progress: Record<string, Progress>;
  failed: Record<string, string>;
}

export const useOrions = create<OrionStore>(() => ({
  settings: loadOrionSettings(),
  devices: [],
  robotNote: null,
  listings: {},
  local: [],
  loading: false,
  progress: {},
  failed: {},
}));

const cancels = new Map<string, Cancel>();
let queue: Promise<unknown> = Promise.resolve();
let latestLook = 0;

export async function loadLocal() {
  if (!desktop) return;
  try {
    useOrions.setState({ local: await invoke<LocalRecording[]>("camera_list", {}) });
  } catch {
    useOrions.setState({ local: [] });
  }
}

export function setOrionSettings(patch: Partial<OrionSettings>) {
  const settings = { ...useOrions.getState().settings, ...patch };
  saveOrionSettings(settings);
  useOrions.setState({ settings });
}

/** Finds the Orions (on the robot at `robot`, plus the typed ones) and lists each one's recordings. */
export async function refreshOrions(robot: string) {
  if (!desktop) return;
  const look = ++latestLook;
  useOrions.setState({ loading: true });
  const { settings } = useOrions.getState();
  let found: OrionDevice[] = [];
  let robotNote: OrionStore["robotNote"] = null;
  if (robot.trim()) {
    try {
      found = await orionsOnRobot(robot);
      robotNote = { ok: true, text: found.length ? `On the robot: ${found.map((d) => `${d.name} (${d.host})`).join(", ")}` : "No Orion is connected to the robot." };
    } catch (e) {
      robotNote = { ok: false, text: e instanceof Error ? e.message : String(e) };
    }
  }
  const typed = splitHosts(settings.hosts).filter((h) => !found.some((d) => d.host === h || d.name === h));
  const devices: OrionDevice[] = [...found, ...typed.map((h) => ({ name: h, host: h, source: "typed" as const })), ...(!found.length && !typed.length ? [{ name: DEFAULT_ORION, host: DEFAULT_ORION, source: "typed" as const }] : [])];
  const listings: OrionStore["listings"] = {};
  await Promise.all(
    devices.map(async (d) => {
      try {
        listings[d.name] = { recordings: (await orionRecordings(d.host)).sort((a, b) => b.id.localeCompare(a.id)) };
      } catch (e) {
        listings[d.name] = { recordings: [], error: e instanceof Error ? e.message : String(e) };
      }
    }),
  );
  // A robot or address chosen meanwhile has its own look, which shows instead.
  if (look !== latestLook) return;
  useOrions.setState({ devices, robotNote, listings, loading: false });
  await loadLocal();
}

/** Whether this computer has an Orion's recording. */
export const haveLocally = (local: LocalRecording[], device: string, id: string) => local.some((r) => r.device === device && r.id === id);

/** Downloads one recording (after any already queued); resolves whether it arrived. */
export function downloadOne(device: OrionDevice, rec: OrionRecording): Promise<boolean> {
  const k = recordingKey(device.name, rec.id);
  if (cancels.has(k)) return Promise.resolve(false);
  const cancel: Cancel = { cancelled: false };
  cancels.set(k, cancel);
  const set = (p: Progress | null) =>
    useOrions.setState((s) => {
      const progress = { ...s.progress };
      if (p) progress[k] = p;
      else delete progress[k];
      return { progress };
    });
  set({ text: "Queued…" });
  useOrions.setState((s) => {
    const failed = { ...s.failed };
    delete failed[k];
    return { failed };
  });
  const run = queue.then(async () => {
    try {
      if (cancel.cancelled) throw new Error("Stopped.");
      set({ text: "Starting…" });
      await downloadRecording(device, rec, set, cancel);
      await loadLocal();
      camerasChanged();
      return true;
    } catch (e) {
      if (!cancel.cancelled) useOrions.setState((s) => ({ failed: { ...s.failed, [k]: e instanceof Error ? e.message : String(e) } }));
      return false;
    } finally {
      cancels.delete(k);
      set(null);
    }
  });
  queue = run;
  return run;
}

export function cancelDownload(device: string, id: string) {
  const c = cancels.get(recordingKey(device, id));
  if (c) c.cancelled = true;
}

/** Every finished recording on the Orions that isn't on this computer yet (and isn't downloading or failed). */
export function missingRecordings(s: OrionStore = useOrions.getState()): [OrionDevice, OrionRecording][] {
  return s.devices.flatMap((d) =>
    (s.listings[d.name]?.recordings ?? [])
      .filter((r) => finished(r) && !haveLocally(s.local, d.name, r.id) && !s.progress[recordingKey(d.name, r.id)] && !s.failed[recordingKey(d.name, r.id)])
      .map((r) => [d, r] as [OrionDevice, OrionRecording]),
  );
}

export async function downloadMissing() {
  const results = await Promise.all(missingRecordings().map(([d, r]) => downloadOne(d, r)));
  return results.filter(Boolean).length;
}

export async function deleteLocalRecording(key: string) {
  await invoke<void>("camera_delete", { key });
  await loadLocal();
  camerasChanged();
}

/** App-wide (the log library mounts it): lists what's on this computer, and with auto-download on, looks for
 * new recordings on the robot's Orions every minute and downloads them. */
export function useCameraSync(robot: string, notify: (m: string) => void) {
  const auto = useOrions((s) => s.settings.auto);
  const tell = useRef(notify);
  tell.current = notify;
  useEffect(() => {
    void loadLocal();
  }, []);
  useEffect(() => {
    if (!desktop || !auto) return;
    let stopped = false;
    const tick = async () => {
      await refreshOrions(robot);
      if (stopped) return;
      const got = await downloadMissing();
      if (got && !stopped) tell.current(`Downloaded ${got} new camera recording${got === 1 ? "" : "s"} from Orion.`);
    };
    void tick();
    const timer = setInterval(() => void tick(), AUTO_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [auto, robot]);
}

let toUrl: ((path: string, protocol: string) => string) | null = null;

/** Studio's Cameras view on the desktop: videos play from the cameras folder through Mayhem's camera scheme. */
export const desktopCameraHost: CameraHost = {
  list: async () => {
    toUrl ??= (await import("@tauri-apps/api/core")).convertFileSrc;
    return invoke<LocalRecording[]>("camera_list", {});
  },
  url: (r, f) => (toUrl && f.mp4 ? toUrl(`${r.key}/${f.mp4}`, SCHEME) : ""),
  frameTimes: (r, f) => invoke<number[]>("camera_frame_times", { key: r.key, index: f.index }),
  orions: async (robot) => {
    const found = await orionsOnRobot(robot).catch(() => []);
    // No robot list (a simulator, or a robot that didn't say): Orion's own name on the network.
    return found.length ? found : [{ name: "orion", host: "orion.local" }];
  },
  orionCameras: async (host) => {
    const list = JSON.parse(await invoke<string>("orion_cameras", { host })) as unknown;
    if (!Array.isArray(list)) return [];
    return list.flatMap((c) => {
      const cam = c as { id?: unknown; nickname?: unknown; config?: { nickname?: unknown; enabled?: unknown } };
      const nickname = cam.config?.nickname ?? cam.nickname;
      if (typeof cam.id !== "string" || typeof nickname !== "string" || cam.config?.enabled === false) return [];
      return [{ id: cam.id, nickname }];
    });
  },
};
