import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  analyze,
  parsePowerMapping,
  type PowerMapping,
} from "./core/analysis.ts";
import {
  deleteLog,
  listLogs,
  patchLog,
  readLog,
  setLogArchived,
  storeLog,
  type LogSummary,
  type ReceiptOptions,
  type StoredLog,
} from "./storage";
import { desktop, invoke, nativeRead } from "./native";
import { forgetSources, loadSyncConfig, teamSite, useLogSync } from "./logSync";
import { useCameraSync } from "./cameras";
import { buildOf } from "./core/review/build.ts";
import { unpackLog, type LogReply, type LogRequest } from "./logTransfer.ts";

/** Largest log read in the app (the robot download and disk limit in src-tauri/src/logs.rs match). */
export const MAX_LOG_BYTES = 512 * 1024 * 1024;
type Parsed = ReturnType<typeof unpackLog>;
/** A read log, with its file's bytes back from the log reader. */
type Read = Parsed & { buffer: ArrayBuffer };

/** A library log's bytes: the stored copy, or on the desktop the file it was collected to. */
export async function readStoredLog(log: StoredLog): Promise<ArrayBuffer> {
  try {
    return await readLog(log.id);
  } catch (e) {
    if (!log.nativePath) throw e;
    return nativeRead(log.nativePath);
  }
}

export function summarize({ recording, analysis }: Parsed): LogSummary {
  const revision = buildOf(recording);
  return {
    duration: recording.duration,
    channels: recording.channels.length,
    errors: analysis.findings.filter((f) => f.severity === "error").length,
    warnings: analysis.findings.filter((f) => f.severity === "warning").length,
    minVoltage: analysis.power.minVoltage,
    peakCurrent: analysis.power.peakCurrent,
    ...(revision ? { revision } : {}),
  };
}

const mappingKey = (id: string) => `robot-log-mapping:${id}`;
const withSavedMapping = <T extends Parsed>(id: string, result: T, policy: unknown): T => {
  try {
    const raw = localStorage.getItem(mappingKey(id));
    if (!raw) return result;
    const mapping = parsePowerMapping(JSON.parse(raw), result.recording.channels);
    return { ...result, analysis: analyze(result.recording, mapping, policy as never) };
  } catch {
    return result; // Outdated or unavailable; keep automatic detection.
  }
};

function useLogLibraryState({
  policy,
  notify,
  host,
}: {
  policy: unknown;
  notify: (message: string) => void;
  host: string;
}) {
  const [logs, setLogs] = useState<StoredLog[]>([]);
  const [current, setCurrent] = useState<(Parsed & { id: string }) | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const worker = useRef<Worker | null>(null);
  const sequence = useRef(0);
  const requests = useRef(
    new Map<
      number,
      { resolve: (result: Read) => void; reject: (error: Error) => void }
    >(),
  );

  /** The latest log asked for; one that takes longer to read doesn't replace it. */
  const wanted = useRef(0);

  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    // The library can close before storage answers (a page change, a test ending).
    let open = true;
    listLogs()
      .then((found) => open && setLogs(found))
      .catch((e) => open && notify(`Log storage unavailable: ${String(e)}`));
    const pendingRequests = requests.current;
    return () => {
      open = false;
      closed.current = true;
      worker.current?.terminate();
      worker.current = null;
      for (const pending of pendingRequests.values())
        pending.reject(new Error("Log library closed."));
      pendingRequests.clear();
    };
  }, [notify]);

  // Most sessions never parse a log. Start one shared reader on first use.
  const startReader = useCallback(() => {
    const instance = new Worker(new URL("./log.worker.ts", import.meta.url), {
      type: "module",
    });
    instance.onmessage = ({ data }: MessageEvent<LogReply>) => {
      const pending = requests.current.get(data.id);
      if (!pending) return;
      requests.current.delete(data.id);
      if ("error" in data) pending.reject(new Error(data.error));
      else pending.resolve({ ...unpackLog(data.log), buffer: data.buffer });
    };
    instance.onerror = () => {
      if (worker.current !== instance) return;
      instance.terminate();
      worker.current = null;
      for (const pending of requests.current.values())
        pending.reject(new Error("The log reader stopped unexpectedly."));
      requests.current.clear();
    };
    return instance;
  }, []);

  /** Reads a log. The reader takes `buffer` (it is empty afterwards); use the one in the result. */
  const parse = useCallback(
    (buffer: ArrayBuffer, name: string) =>
      new Promise<Read>((resolve, reject) => {
        if (closed.current) throw new Error("Log library closed.");
        const reader = worker.current ??= startReader();
        const id = ++sequence.current;
        requests.current.set(id, { resolve, reject });
        const request: LogRequest = { id, buffer, name, policy };
        try {
          reader.postMessage(request, [buffer]);
        } catch (error) {
          requests.current.delete(id);
          reject(error);
        }
      }),
    [policy, startReader],
  );

  const received = useCallback(
    async (
      file: ArrayBuffer,
      name: string,
      nativePath?: string,
      options: ReceiptOptions = {},
    ) => {
      if (file.byteLength > MAX_LOG_BYTES)
        throw new Error("Logs larger than 512 MB can't be imported yet.");
      const { buffer, ...result } = await parse(file, name);
      const digest = await crypto.subtle.digest("SHA-256", buffer);
      const id = [...new Uint8Array(digest)]
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      const previous = (await listLogs()).find((l) => l.id === id);
      const savedPath = nativePath
        ? await invoke<string>("archive_log_file", {
            path: nativePath,
            expectedHash: id,
          })
        : previous?.nativePath;
      const log: StoredLog = {
        ...previous,
        id,
        name,
        bytes: buffer.byteLength,
        added: previous?.added ?? Date.now(),
        nativePath: savedPath,
        sources: [
          ...new Set([
            ...(previous?.sources ?? []),
            ...(options.source ? [options.source] : []),
          ]),
        ],
        archived: false,
        summary: summarize(result),
        uploadSite: options.queueSite ?? previous?.uploadSite,
        upload:
          previous?.upload === "uploaded" &&
          (!options.queueSite || teamSite(previous.uploadSite ?? "") === options.queueSite)
            ? "uploaded"
            : options.queueSite
              ? "queued"
              : previous?.upload,
      };
      await storeLog(log, savedPath ? undefined : buffer);
      setLogs((previous) => [log, ...previous.filter((p) => p.id !== id)]);
      if (!options.background) setCurrent({ ...withSavedMapping(id, result, policy), id });
    },
    [parse, policy],
  );

  const updateLog = useCallback(
    async (id: string, patch: Partial<Omit<StoredLog, "id">>) => {
      const log = await patchLog(id, patch);
      setLogs((previous) => previous.map((p) => (p.id === id ? log : p)));
    },
    [],
  );

  const bytesOf = readStoredLog;

  const open = async (log: StoredLog) => {
    const asked = ++wanted.current;
    setBusy(true);
    try {
      const { buffer: _, ...result } = await parse(await bytesOf(log), log.name);
      if (asked === wanted.current) setCurrent({ ...withSavedMapping(log.id, result, policy), id: log.id });
      const summary = summarize(result);
      if (JSON.stringify(summary) !== JSON.stringify(log.summary))
        await updateLog(log.id, { summary }).catch(() => {});
    } catch (e) {
      notify(String(e));
    } finally {
      if (asked === wanted.current) setBusy(false);
    }
  };

  const importFile = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    try {
      const config = loadSyncConfig();
      await received(await file.arrayBuffer(), file.name, undefined, {
        queueSite: config.autoUpload ? config.site : undefined,
      });
    } catch (e) {
      notify(String(e));
    } finally {
      setBusy(false);
    }
  };
  const importNative = async () => {
    setBusy(true);
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const path = await open({
        multiple: false,
        filters: [{ name: "Robot logs", extensions: ["wpilog", "json"] }],
      });
      if (typeof path === "string") {
        const config = loadSyncConfig();
        await received(
          await nativeRead(path),
          path.split(/[\\/]/).at(-1) ?? path,
          path,
          { queueSite: config.autoUpload ? config.site : undefined },
        );
      }
    } catch (e) {
      notify(String(e));
    } finally {
      setBusy(false);
    }
  };

  /** Apply a mapping and remember it for this recording. Returns false if storage is unavailable. */
  const remap = (mapping: PowerMapping, persist = true) => {
    let saved = true;
    if (current && persist) {
      try {
        localStorage.setItem(mappingKey(current.id), JSON.stringify(mapping));
      } catch {
        saved = false;
      }
    }
    setCurrent((c) =>
      c ? { ...c, analysis: analyze(c.recording, mapping, policy) } : c,
    );
    return saved;
  };
  const resetMapping = () => {
    if (!current) return;
    try {
      localStorage.removeItem(mappingKey(current.id));
    } catch {
      /* ignore */
    }
    setCurrent((c) => (c ? { ...c, analysis: analyze(c.recording, undefined, policy) } : c));
  };

  const archive = async (log: StoredLog, archived: boolean) => {
    try {
      await setLogArchived(log.id, archived);
      setLogs(await listLogs());
    } catch (e) {
      notify(String(e));
    }
  };

  /** Permanently delete recordings from this computer. Team cloud and robot copies are untouched. */
  const remove = async (targets: StoredLog[]) => {
    const failed: string[] = [];
    for (const log of targets) {
      try {
        await deleteLog(log.id);
        forgetSources(log.sources);
        try {
          localStorage.removeItem(mappingKey(log.id));
        } catch {
          /* ignore */
        }
        if (log.nativePath && desktop)
          await invoke("delete_library_file", { path: log.nativePath }).catch((e) =>
            failed.push(`${log.name}: removed from the library, but its file stayed on disk (${String(e)})`),
          );
      } catch (e) {
        failed.push(`${log.name}: ${String(e)}`);
      }
    }
    const ids = new Set(targets.map((l) => l.id));
    setCurrent((c) => (c && ids.has(c.id) ? null : c));
    try {
      setLogs(await listLogs());
    } catch {
      setLogs((previous) => previous.filter((l) => !ids.has(l.id)));
    }
    if (failed.length) notify(failed.slice(0, 3).join("\n"));
  };

  const sync = useLogSync({ host, logs, received, updateLog, notify });
  useCameraSync(host, notify);

  return {
    logs,
    current,
    busy,
    open,
    importFile,
    importNative,
    received,
    updateLog,
    bytesOf,
    remap,
    resetMapping,
    archive,
    remove,
    close: () => setCurrent(null),
    sync,
    /** The robot's address, where the Cameras panel looks for Orions. */
    robot: host,
  };
}
export type LogLibrary = ReturnType<typeof useLogLibraryState>;
const LogContext = createContext<LogLibrary | null>(null);
export function LogLibraryProvider({
  children,
  ...props
}: {
  children: ReactNode;
  policy: unknown;
  notify: (message: string) => void;
  host: string;
}) {
  const value = useLogLibraryState(props);
  return <LogContext.Provider value={value}>{children}</LogContext.Provider>;
}

export function useLogLibrary() {
  const value = useContext(LogContext);
  if (!value)
    throw new Error("useLogLibrary must be used inside LogLibraryProvider.");
  return value;
}
