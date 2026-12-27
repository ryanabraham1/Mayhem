import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { isExtraWindow } from "./windows";
import { desktop, invoke, nativeRead, type RemoteLog } from "./native";
import type { ReceiptOptions, StoredLog } from "./storage";
import { countsAfterMove, countsAfterRename, inFolder, normalizeFolder, renamedFolder, type FolderCount } from "./logFolders";

export interface SyncConfig {
  /** Where logs come from: the robot over SFTP, or a local folder (simulation, USB stick). */
  source: "robot" | "folder";
  folder: string;
  directory: string;
  selected: string[];
  /** Poll the robot while Mayhem is open. */
  autoPull: boolean;
  /** Collect every log on the robot that is not already in the library. */
  collectAll: boolean;
  /** Also collect future logs whose name contains `nameContains`. */
  includeNew: boolean;
  nameContains: string;
  autoUpload: boolean;
  site: string;
  cloudPaused: boolean;
  /** How much detail team uploads keep (log_compact.rs): every value change, numbers capped at 100 Hz, or light. */
  uploadDetail: UploadDetail;
  /** Largest compacted upload, in MB. */
  maxUploadMB: number;
  /** The team folder new uploads go into ("" for none), e.g. "Week 2/Quals". */
  uploadFolder: string;
}
export type UploadDetail = "full" | "standard" | "light";
export const SYNC_KEY = "mayhem.log-transfer.v1";
export const syncDefaults: SyncConfig = {
  source: "robot",
  folder: "",
  directory: "/home/lvuser/wpilogs",
  selected: [],
  autoPull: false,
  collectAll: false,
  includeNew: false,
  nameContains: "",
  autoUpload: false,
  site: "https://3256-apps.vercel.app",
  cloudPaused: false,
  uploadDetail: "standard",
  maxUploadMB: 50,
  uploadFolder: "",
};
export function teamSite(site: string): string {
  const trimmed = site.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  const address = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  if (/^https:\/\/(?:(?:www\.)?warriorb\.org|3256tools\.vercel\.app)$/i.test(address)) return syncDefaults.site;
  return address;
}
export function dashboardRequest(body: Record<string, unknown> | null): Promise<unknown> {
  return invoke("team_dashboards", { site: loadSyncConfig().site, body });
}
export function loadSyncConfig(): SyncConfig {
  try {
    const saved = JSON.parse(localStorage.getItem(SYNC_KEY) ?? "{}");
    const result = { ...syncDefaults };
    for (const key of Object.keys(syncDefaults) as (keyof SyncConfig)[]) {
      if (key === "selected") {
        if (
          Array.isArray(saved[key]) &&
          saved[key].every((v: unknown) => typeof v === "string")
        )
          result.selected = saved[key];
      } else if (typeof saved[key] === typeof syncDefaults[key])
        Object.assign(result, { [key]: saved[key] });
    }
    result.site = teamSite(result.site);
    if (!["full", "standard", "light"].includes(result.uploadDetail)) result.uploadDetail = syncDefaults.uploadDetail;
    if (!(result.maxUploadMB > 0)) result.maxUploadMB = syncDefaults.maxUploadMB;
    try {
      result.uploadFolder = normalizeFolder(result.uploadFolder) ?? "";
    } catch {
      result.uploadFolder = "";
    }
    return result;
  } catch {
    return syncDefaults;
  }
}
export const POLL_MS = 15000;
/** Robot/folder files whose recordings were deleted, so automatic collection doesn't bring them back. */
export const DELETED_KEY = "mayhem.deleted-sources.v1";
export function deletedSources(): Set<string> {
  try {
    const saved = JSON.parse(localStorage.getItem(DELETED_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((v) => typeof v === "string") : []);
  } catch {
    return new Set();
  }
}
export function forgetSources(sources: string[] = []) {
  if (!sources.length) return;
  const all = [...deletedSources(), ...sources];
  try {
    localStorage.setItem(DELETED_KEY, JSON.stringify([...new Set(all)].slice(-2000)));
  } catch {
    /* Without storage a deleted robot log may be collected again; nothing else is affected. */
  }
}
const sourceKey = (origin: string, log: RemoteLog) =>
  `${origin}:${log.path}:${log.size}`;

export type RobotReach = "unknown" | "reachable" | "unreachable";

/** A recording in the team website's shared library. */
export interface TeamLog {
  sha256: string;
  name: string;
  size: number;
  /** ISO time the recording finished uploading. */
  uploaded: string;
  /** Name of the device that uploaded it, if known. */
  device: string | null;
  /** The full recording's SHA-256 (its id in a local library) when the site stores a compacted copy. */
  source?: string | null;
  /** The full recording's size, and what the website stores (compacted and gzipped). */
  sourceSize?: number | null;
  storedSize?: number | null;
  /** The team folder it is filed in (null: unfiled). */
  folder?: string | null;
}
/** Who this computer is signed in to the team website as (team_auth.rs). Never holds the token. */
export interface TeamAccount {
  site: string;
  /** This computer, as the site's Connected devices lists it. */
  device: string;
  /** The teammate who approved it; empty for a pasted device token. */
  name: string;
  email: string;
  team: string;
  method: "sign-in" | "token";
}
/** What an upload sent (logs.rs upload_team_log). */
export interface Uploaded {
  url: string;
  sha256: string;
  size: number;
  storedSize: number;
  alreadyUploaded: boolean;
}
const isAccount = (value: unknown): value is TeamAccount =>
  !!value && typeof value === "object" && typeof (value as TeamAccount).site === "string" && typeof (value as TeamAccount).device === "string";
export const megabytes = (bytes: number) => {
  const mb = bytes / 1e6;
  return `${mb >= 10 ? mb.toFixed(0) : mb.toFixed(1)} MB`;
};
export interface TeamCloud {
  logs: TeamLog[];
  next: string | null;
  /** Every team folder and how many recordings are directly in it (the website's count). */
  folders: FolderCount[];
  loading: boolean;
  loaded: boolean;
  error: string;
}
const cloudEmpty: TeamCloud = { logs: [], next: null, folders: [], loading: false, loaded: false, error: "" };
const byNewest = (a: TeamLog, b: TeamLog) => b.uploaded.localeCompare(a.uploaded);
export const cloudLink = (site: string, sha256: string) =>
  new URL(`/logs?log=${sha256}`, teamSite(site)).toString();

/**
 * Robot log collection and team upload. Runs at app level so collection
 * continues whichever screen is open.
 */
export function useLogSync({
  host,
  logs,
  received,
  updateLog,
  notify,
}: {
  host: string;
  logs: StoredLog[];
  received: (
    buffer: ArrayBuffer,
    name: string,
    path?: string,
    options?: ReceiptOptions,
  ) => Promise<void>;
  updateLog: (id: string, patch: Partial<Omit<StoredLog, "id">>) => Promise<void>;
  notify: (message: string) => void;
}) {
  const [config, setConfig] = useState(loadSyncConfig);
  const site = teamSite(config.site);
  // Signed in through the team website (or a pasted device token); the token itself stays in Rust.
  const [account, setAccount] = useState<TeamAccount | null>(null);
  const [accountChecked, setAccountChecked] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const signedIn = !!account;
  const [remote, setRemote] = useState<RemoteLog[]>([]);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [status, setStatus] = useState("");
  const [reach, setReach] = useState<RobotReach>("unknown");
  const [lastChecked, setLastChecked] = useState<number | null>(null);
  const observed = useRef(new Map<string, number>());
  const pulled = useRef(new Set<string>());
  const inFlight = useRef(false);
  const uploadInFlight = useRef(false);
  const [cloud, setCloud] = useState<TeamCloud>(cloudEmpty);
  const [saving, setSaving] = useState<string[]>([]);
  const cloudRequest = useRef(0);

  const update = useCallback(
    (change: Partial<SyncConfig>) =>
      setConfig((previous) => {
        const next = { ...previous, ...change };
        try {
          localStorage.setItem(SYNC_KEY, JSON.stringify(next));
        } catch (e) {
          notify(`Could not save collection preferences: ${String(e)}`);
        }
        return next;
      }),
    [notify],
  );
  // Legacy web-storage tokens have no origin. Only use the native account bound to this site.
  useEffect(() => {
    if (!desktop || !site) return;
    let live = true;
    setAccountChecked(false);
    void (async () => {
      let found: TeamAccount | null = null;
      try {
        const saved = await invoke<unknown>("team_account", { site });
        found = isAccount(saved) ? saved : null;
      } catch {
        /* Not signed in; the Team cloud offers Sign in with 3256 Tools. */
      }
      if (!live) return;
      setAccount(found);
      setAccountChecked(true);
    })();
    return () => {
      live = false;
    };
  }, [site]);

  /** Sign in with 3256 Tools: the browser opens the team site, the teammate approves, Mayhem gets a token. */
  const signIn = async () => {
    if (signingIn) return;
    setSigningIn(true);
    try {
      const { url } = await invoke<{ url: string }>("team_sign_in_start", { site });
      await (await import("@tauri-apps/plugin-shell")).open(url);
      const signed = await invoke<TeamAccount>("team_sign_in_finish", {});
      setAccount(signed);
      notify(`Signed in to team ${signed.team}${signed.name ? ` as ${signed.name}` : ""}.`);
    } catch (e) {
      if (!/cancelled/i.test(String(e))) notify(`Could not sign in: ${String(e)}`);
    } finally {
      setSigningIn(false);
    }
  };
  const cancelSignIn = () => void invoke("team_sign_in_cancel", {}).catch(() => {});
  const signOut = async () => {
    try {
      await invoke("team_sign_out", {});
      setAccount(null);
      notify("Signed out. This computer can no longer read or upload team logs.");
    } catch (e) {
      notify(String(e));
    }
  };
  /** Advanced: use a device token from the site (robots, CI). It is kept like a sign-in. */
  const saveDeviceToken = async (token: string) => {
    try {
      const signed = await invoke<TeamAccount>("team_use_token", { site, token });
      setAccount(signed);
      notify("Device token saved for this computer.");
      return true;
    } catch (e) {
      notify(String(e));
      return false;
    }
  };

  const fromFolder = config.source === "folder";
  const origin = fromFolder ? "local" : host;
  // A different robot or folder invalidates everything observed so far.
  const target = `${origin}|${fromFolder ? config.folder : config.directory}`;
  const previousTarget = useRef(target);
  useEffect(() => {
    if (previousTarget.current === target) return;
    previousTarget.current = target;
    observed.current.clear();
    pulled.current.clear();
    setRemote([]);
    setReach("unknown");
  }, [target]);
  // A different website or account sees a different library. A layout effect, so the reset lands
  // before the Team cloud's own effect starts loading the new library (not after, discarding it).
  const accountKey = account ? `${account.site}|${account.device}|${account.email}` : "";
  const library = useRef("");
  useLayoutEffect(() => {
    cloudRequest.current++;
    library.current = `${site}|${accountKey}`;
    setCloud(cloudEmpty);
  }, [site, accountKey]);

  const refreshCloud = useCallback(
    async (more = false) => {
      if (!signedIn) {
        setCloud({ ...cloudEmpty, loaded: true });
        return;
      }
      const request = ++cloudRequest.current;
      setCloud((c) => ({ ...c, loading: true, error: "" }));
      try {
        const page = await invoke<{ logs: TeamLog[]; next: string | null; folders?: FolderCount[] }>("list_team_logs", {
          site,
          before: more ? cloud.next : null,
        });
        if (request !== cloudRequest.current) return;
        setCloud((c) => {
          const logs = more ? [...c.logs, ...page.logs] : page.logs;
          return {
            logs: logs.filter((log, i) => logs.findIndex((l) => l.sha256 === log.sha256) === i),
            next: page.next,
            folders: page.folders ?? [],
            loading: false,
            loaded: true,
            error: "",
          };
        });
      } catch (e) {
        if (request !== cloudRequest.current) return;
        setCloud((c) => ({ ...c, loading: false, loaded: true, error: String(e) }));
      }
    },
    [site, signedIn, cloud.next],
  );

  /** The next page of one folder's recordings, older than those loaded. */
  const loadCloudFolder = async (path: string) => {
    const oldest = cloud.logs.filter((l) => l.folder === path).at(-1)?.uploaded;
    const asked = library.current;
    try {
      const page = await invoke<{ logs: TeamLog[]; folders?: FolderCount[] }>("list_team_logs", { site, before: oldest ?? null, folder: path });
      if (asked !== library.current) return;
      setCloud((c) => ({
        ...c,
        logs: [...c.logs, ...page.logs.filter((l) => !c.logs.some((o) => o.sha256 === l.sha256))].sort(byNewest),
        folders: page.folders ?? c.folders,
      }));
    } catch (e) {
      if (asked === library.current) notify(`Could not load ${path}: ${String(e)}`);
    }
  };
  // The latest cloud list, so a refused change restores what was there just before it.
  const cloudNow = useRef(cloud);
  useEffect(() => {
    cloudNow.current = cloud;
  });
  /** Files team recordings into `folder` (null: out of their folder). Shown at once, undone if the website refuses. */
  const moveCloudLogs = async (ids: string[], folder: string | null) => {
    const before = new Map(cloudNow.current.logs.filter((l) => ids.includes(l.sha256)).map((l) => [l.sha256, l.folder ?? null]));
    const changed = ids.filter((id) => before.get(id) !== folder);
    if (!changed.length) return;
    const countsBefore = cloudNow.current.folders;
    const what = changed.length === 1 ? (cloudNow.current.logs.find((l) => l.sha256 === changed[0])?.name ?? "the recording") : `${changed.length} recordings`;
    setCloud((c) => ({
      ...c,
      logs: c.logs.map((l) => (changed.includes(l.sha256) ? { ...l, folder } : l)),
      folders: countsAfterMove(countsBefore, changed.map((id) => ({ from: before.get(id) ?? null, to: folder }))),
    }));
    try {
      for (let i = 0; i < changed.length; i += 100) await invoke("move_team_logs", { site, ids: changed.slice(i, i + 100), folder });
      notify(folder ? `Moved ${what} to ${folder}.` : `Removed ${what} from its folder.`);
    } catch (e) {
      setCloud((c) => ({
        ...c,
        logs: c.logs.map((l) => (before.has(l.sha256) && l.folder === folder ? { ...l, folder: before.get(l.sha256) } : l)),
        folders: countsBefore,
      }));
      notify(`Couldn't move ${what}: ${String(e).replace(/^Error: /, "")}`);
    }
  };
  /** Renames team folder `from` (and the folders inside it); null deletes it, leaving its recordings unfiled. */
  const renameCloudFolder = async (from: string, to: string | null) => {
    if (from === to) return;
    const before = new Map(cloudNow.current.logs.filter((l) => inFolder(l.folder, from)).map((l) => [l.sha256, l.folder ?? null]));
    const countsBefore = cloudNow.current.folders;
    setCloud((c) => ({
      ...c,
      logs: c.logs.map((l) => (before.has(l.sha256) ? { ...l, folder: renamedFolder(l.folder, from, to) } : l)),
      folders: countsAfterRename(countsBefore, from, to),
    }));
    try {
      await invoke("rename_team_log_folder", { site, from, to });
      notify(to ? `Renamed ${from} to ${to}.` : `Deleted the folder ${from}. Its recordings are unfiled.`);
    } catch (e) {
      setCloud((c) => ({
        ...c,
        logs: c.logs.map((l) => (before.has(l.sha256) ? { ...l, folder: before.get(l.sha256) } : l)),
        folders: countsBefore,
      }));
      notify(`Couldn't ${to ? "rename" : "delete"} the folder ${from}: ${String(e).replace(/^Error: /, "")}`);
    }
  };
  // Local copies of team recordings remember the team folder, so Studio's library can group by it.
  useEffect(() => {
    for (const team of cloud.logs) {
      const local = logs.find((l) => l.id === team.sha256 || (!!team.source && l.id === team.source));
      if (local && (local.teamFolder ?? null) !== (team.folder ?? null))
        void updateLog(local.id, { teamFolder: team.folder ?? undefined }).catch(() => {});
    }
  }, [cloud.logs, logs, updateLog]);

  /** Download a team recording, verify it, and add it to the local library. */
  const saveFromCloud = async (log: TeamLog) => {
    if (saving.includes(log.sha256)) return;
    setSaving((s) => [...s, log.sha256]);
    try {
      const path = await invoke<string>("download_team_log", {
        site,
        sha256: log.sha256,
        name: log.name,
      });
      await received(await nativeRead(path), log.name, path, {
        source: `cloud:${log.sha256}`,
        background: true,
      });
      await updateLog(log.sha256, {
        upload: "uploaded",
        uploadSite: site,
        cloudUrl: cloudLink(site, log.sha256),
        uploadError: undefined,
        retryAt: undefined,
        teamFolder: log.folder ?? undefined,
      });
      notify(`Saved ${log.name} to the library.`);
    } catch (e) {
      notify(`Could not download ${log.name}: ${String(e)}`);
    } finally {
      setSaving((s) => s.filter((h) => h !== log.sha256));
    }
  };

  const changeDirectory = (directory: string) =>
    update({ directory, selected: [], autoPull: false });

  const pull = useCallback(
    async (files: RemoteLog[], background = false) => {
      const failures: string[] = [];
      for (const [index, log] of files.entries()) {
        setStatus(`Downloading ${log.name} (${index + 1} of ${files.length})`);
        try {
          const path = fromFolder
            ? log.path
            : await invoke<string>("download_robot_log", {
                host,
                remote: log.path,
                expectedSize: log.size,
              });
          await received(await nativeRead(path), log.name, path, {
            queueSite: config.autoUpload ? site : undefined,
            source: sourceKey(origin, log),
            background,
          });
          pulled.current.add(sourceKey(origin, log));
        } catch (e) {
          failures.push(`${log.name}: ${String(e)}`);
        }
      }
      setStatus(
        files.length
          ? `${files.length - failures.length} downloaded${failures.length ? `, ${failures.length} will retry` : ""}`
          : "Up to date",
      );
      if (failures.length && !background)
        notify(failures.slice(0, 3).join("\n"));
    },
    [host, origin, fromFolder, config.autoUpload, site, received, notify],
  );

  const refresh = useCallback(
    async (automatic = false) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setBusy(true);
      try {
        if (fromFolder && !config.folder.trim())
          throw new Error("Choose a folder to collect logs from.");
        const files = fromFolder
          ? await invoke<RemoteLog[]>("list_local_logs", { directory: config.folder })
          : await invoke<RemoteLog[]>("list_robot_logs", {
              host,
              directory: config.directory,
            });
        if (previousTarget.current !== target) return; // another robot or folder is chosen now
        setRemote(files);
        setReach("reachable");
        setLastChecked(Date.now());
        const stable = new Set(
          files
            .filter(
              (log) =>
                log.size > 0 &&
                observed.current.get(`${origin}:${log.path}`) === log.size,
            )
            .map((log) => log.path),
        );
        observed.current = new Map(
          files.map((log) => [`${origin}:${log.path}`, log.size]),
        );
        if (automatic) {
          const filter = config.nameContains.trim().toLowerCase();
          const deleted = deletedSources();
          const wanted = files
            .filter(
              (log) =>
                stable.has(log.path) &&
                (config.collectAll ||
                  config.selected.includes(log.path) ||
                  (config.includeNew &&
                    !!filter &&
                    log.name.toLowerCase().includes(filter))) &&
                !pulled.current.has(sourceKey(origin, log)) &&
                !deleted.has(sourceKey(origin, log)) &&
                !logs.some((saved) =>
                  saved.sources?.includes(sourceKey(origin, log)),
                ),
            )
            .sort((a, b) => b.name.localeCompare(a.name));
          if (wanted.length) await pull(wanted, true);
          else setStatus("Up to date");
        }
      } catch (e) {
        if (previousTarget.current !== target) return;
        setReach("unreachable");
        setLastChecked(Date.now());
        // Background polling is expected to fail while the robot is unplugged.
        if (automatic) setStatus(fromFolder ? "Folder not available" : "Waiting for the robot");
        else notify(String(e));
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [
      host,
      origin,
      target,
      fromFolder,
      config.folder,
      config.directory,
      config.selected,
      config.collectAll,
      config.includeNew,
      config.nameContains,
      pull,
      notify,
      logs,
    ],
  );
  const refreshLatest = useRef(refresh);
  refreshLatest.current = refresh;
  useEffect(() => {
    // Logs are collected by the app's first window; another window collecting too would pull each twice.
    if (!config.autoPull || !desktop || isExtraWindow()) return;
    const timer = setInterval(() => {
      void refreshLatest.current(true);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [config.autoPull]);

  const downloadSelected = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await pull(remote.filter((log) => config.selected.includes(log.path)));
    } catch (e) {
      notify(String(e));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  // Upload queue: one file at a time with exponential retry.
  useEffect(() => {
    if (!desktop || !signedIn || config.cloudPaused || isExtraWindow()) return;
    const upload = async () => {
      if (uploadInFlight.current) return;
      const log = logs.find(
        (log) =>
          log.nativePath &&
          (!log.uploadSite || teamSite(log.uploadSite) === site) &&
          (log.upload === "queued" || log.upload === "error") &&
          (log.retryAt ?? 0) <= Date.now(),
      );
      if (!log) return;
      uploadInFlight.current = true;
      setUploading(true);
      try {
        const sent = await invoke<Uploaded>("upload_team_log", {
          path: log.nativePath,
          site,
          name: log.name,
          expectedHash: log.id,
          detail: config.uploadDetail,
          maxBytes: Math.round(config.maxUploadMB * 1e6),
          folder: config.uploadFolder || null,
        });
        await updateLog(log.id, {
          upload: "uploaded",
          uploadSite: site,
          cloudUrl: sent.url,
          uploadError: undefined,
          retryAt: undefined,
          ...(config.uploadFolder && !log.teamFolder ? { teamFolder: config.uploadFolder } : {}),
        });
        if (!sent.alreadyUploaded)
          notify(`Shared ${log.name} with the team: ${megabytes(sent.size)} → ${megabytes(sent.storedSize)} uploaded.`);
      } catch (e) {
        const attempts = (log.attempts ?? 0) + 1;
        await updateLog(log.id, {
          upload: "error",
          attempts,
          retryAt:
            Date.now() + Math.min(300000, 5000 * 2 ** Math.min(attempts, 6)),
          uploadError: String(e),
        }).catch((error) => notify(String(error)));
      } finally {
        uploadInFlight.current = false;
        setUploading(false);
      }
    };
    void upload();
    const timer = setInterval(() => {
      void upload();
    }, 5000);
    return () => clearInterval(timer);
  }, [logs, signedIn, site, config.cloudPaused, config.uploadDetail, config.maxUploadMB, config.uploadFolder, updateLog, notify]);

  const queued = logs.filter(
    (l) => l.upload === "queued" || l.upload === "error",
  ).length;
  return {
    host,
    origin,
    fromFolder,
    config,
    update,
    changeDirectory,
    account,
    accountChecked,
    signedIn,
    signingIn,
    signIn,
    cancelSignIn,
    signOut,
    saveDeviceToken,
    remote,
    busy,
    uploading,
    status,
    reach,
    lastChecked,
    queued,
    refresh,
    downloadSelected,
    cloud,
    refreshCloud,
    loadCloudFolder,
    moveCloudLogs,
    renameCloudFolder,
    saveFromCloud,
    saving,
    toggleSelected: (path: string, on: boolean) =>
      update({
        selected: on
          ? [...config.selected, path]
          : config.selected.filter((p) => p !== path),
      }),
    /** Choose or drop several logs at once, leaving the rest of the choice alone. */
    select: (paths: string[], on: boolean) => {
      const rest = config.selected.filter((p) => !paths.includes(p));
      update({ selected: on ? [...rest, ...paths] : rest });
    },
  };
}
export type LogSync = ReturnType<typeof useLogSync>;
