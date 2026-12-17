import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Cloud, LogIn, Moon, RefreshCw, Search, Sun, X } from "lucide-react";
import { StudioApp } from "../StudioApp";
import type { StudioHost } from "../commands";
import { useStudio } from "../store";
import { FolderGroupedList } from "../LibraryFolders";
import type { FolderCount } from "../../suite/logFolders";
import { download, fetchCloud, hostConfig, listCloud, nameFromUrl, SignInError, useDownload, type CloudLog, type HostConfig } from "./remote";

const fail = (e: unknown) => useStudio.setState({ error: e instanceof Error ? e.message : String(e) });

/** The open team log's id, in the address bar so the page can be shared and reloaded. */
function rememberLog(id: string | null) {
  const url = new URL(location.href);
  url.searchParams.delete("url");
  if (id) url.searchParams.set("log", id);
  else url.searchParams.delete("log");
  history.replaceState(history.state, "", url);
}

export async function openFromUrl(url: string) {
  try {
    const name = nameFromUrl(url);
    await useStudio.getState().openBuffer(name, await download(url, name));
  } catch (e) {
    fail(e);
  }
}

function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === "dark");
  const toggle = () => {
    const next = !dark;
    document.documentElement.dataset.theme = next ? "dark" : "light";
    try {
      localStorage.setItem("mayhem.theme", next ? "dark" : "light");
    } catch {
      /* storage blocked: the choice lasts for this page */
    }
    setDark(next);
  };
  return [dark, toggle] as const;
}

function Brand({ config }: { config: HostConfig }) {
  const [dark, toggle] = useTheme();
  return (
    <div className="sw-brand">
      {config.back && (
        <a className="st-icon-btn" href={config.back.href} aria-label={config.back.label} title={config.back.label}>
          <ArrowLeft size={15} />
        </a>
      )}
      <span className="sw-mark" aria-hidden="true" />
      <strong className="sw-name">Mayhem Studio</strong>
      <button className="st-icon-btn" onClick={toggle} aria-label={dark ? "Switch to light mode" : "Switch to dark mode"} title={dark ? "Light mode" : "Dark mode"}>
        {dark ? <Sun size={15} /> : <Moon size={15} />}
      </button>
    </div>
  );
}

const mb = (bytes: number) => `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

/** The team site's logs, newest first, when Studio is hosted on the site. */
function CloudSection({ api, login, current, open }: { api: string; login?: string; current: string | null; open: (id: string) => Promise<void> }) {
  const [logs, setLogs] = useState<CloudLog[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [folders, setFolders] = useState<FolderCount[]>([]);
  const [problem, setProblem] = useState<{ text: string; signIn: boolean } | null>(null);
  const [filter, setFilter] = useState("");
  const [opening, setOpening] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let live = true;
    setProblem(null);
    listCloud(api)
      .then((page) => live && (setLogs(page.logs), setNext(page.next), setFolders(page.folders ?? [])))
      .catch((e) => live && setProblem({ text: e instanceof Error ? e.message : String(e), signIn: e instanceof SignInError }));
    return () => void (live = false);
  }, [api, reload]);
  const more = async () => {
    try {
      const page = await listCloud(api, next);
      setLogs((l) => [...(l ?? []), ...page.logs.filter((n) => !l?.some((o) => o.sha256 === n.sha256))]);
      setNext(page.next);
    } catch (e) {
      fail(e);
    }
  };
  /** The next page of one folder's logs, older than those loaded. */
  const moreIn = async (folder: string) => {
    try {
      const oldest = logs?.filter((l) => l.folder === folder).at(-1)?.created_at;
      const page = await listCloud(api, oldest, folder);
      setLogs((l) => [...(l ?? []), ...page.logs.filter((n) => !l?.some((o) => o.sha256 === n.sha256))].sort((a, b) => b.created_at.localeCompare(a.created_at)));
      setFolders(page.folders ?? folders);
    } catch (e) {
      fail(e);
    }
  };
  const words = filter.trim().toLowerCase();
  const shown = logs?.filter((l) => `${l.name} ${l.device?.name ?? ""}`.toLowerCase().includes(words));
  const signIn = `${login ?? "/login"}?next=${encodeURIComponent(location.pathname + location.search)}`;
  return (
    <section className="st-lib-section is-grow" aria-label="Team logs">
      <div className="st-lib-head">
        <h2>
          <Cloud size={13} className="sw-head-icon" /> Team logs
        </h2>
        {logs ? <span className="st-lib-count">{logs.length}{next ? "+" : ""}</span> : null}
        <button className="st-icon-btn" aria-label="Refresh team logs" title="Refresh" onClick={() => setReload((n) => n + 1)}>
          <RefreshCw size={13} />
        </button>
      </div>
      {problem ? (
        <>
          <p className="st-lib-note">{problem.text}</p>
          {problem.signIn && (
            <a className="st-btn st-btn-sm sw-self-start" href={signIn}>
              <LogIn size={13} /> Sign in
            </a>
          )}
        </>
      ) : !logs ? (
        <p className="st-lib-note">Loading…</p>
      ) : logs.length === 0 ? (
        <p className="st-lib-note">No logs uploaded yet. Robots and the Mayhem app upload them on the Logs page.</p>
      ) : (
        <>
          {logs.length > 6 && (
            <label className="st-search">
              <Search size={13} />
              <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter team logs" aria-label="Filter team logs" />
              {filter && (
                <button className="st-icon-btn" aria-label="Clear filter" onClick={() => setFilter("")}>
                  <X size={12} />
                </button>
              )}
            </label>
          )}
          <ul className="st-lib-list sw-cloud-list">
            <FolderGroupedList
              items={shown!}
              folders={folders}
              filtering={!!words}
              storageKey="mayhem.studio.team-folders.v1"
              more={(folder, count) => (
                <button className="st-link-btn sw-folder-more" onClick={() => void moreIn(folder)}>
                  Show {count} older in this folder
                </button>
              )}
              item={(l) => (
              <li key={l.sha256}>
                <button
                  className="st-lib-item sw-cloud-item"
                  aria-current={current === l.sha256 ? "true" : undefined}
                  disabled={opening !== null}
                  title={`${l.name}${l.device?.name ? ` · ${l.device.name}` : ""}`}
                  onClick={async () => {
                    setOpening(l.sha256);
                    try {
                      await open(l.sha256);
                    } finally {
                      setOpening(null);
                    }
                  }}
                >
                  <span>{l.name}</span>
                  <em>{opening === l.sha256 ? "Opening…" : `${day(l.created_at)} · ${mb(l.size)}`}</em>
                </button>
              </li>
              )}
            />
          </ul>
          {next && (
            <button className="st-btn st-btn-sm sw-self-start" onClick={more}>
              Load older logs
            </button>
          )}
        </>
      )}
    </section>
  );
}

function DownloadToast() {
  const d = useDownload((s) => s.current);
  if (!d) return null;
  const pct = d.total ? Math.min(100, Math.round((d.loaded / d.total) * 100)) : null;
  return (
    <div className="sw-toast" role="status" aria-label="Download">
      <span className="sw-toast-text">
        Downloading {d.name} · {pct !== null ? `${pct}%` : mb(d.loaded)}
      </span>
      <span className="sw-bar">
        <i style={{ width: pct !== null ? `${pct}%` : "30%" }} className={pct === null ? "is-indeterminate" : undefined} />
      </span>
      <button className="st-btn st-btn-sm" onClick={d.abort}>
        Cancel
      </button>
    </div>
  );
}

let started = false;

/** Studio on the web: open files, URLs (?url=) and, on the team site, the team's logs (?log=<sha256>). */
export function WebStudio() {
  const config = useMemo(() => hostConfig(), []);
  const [current, setCurrent] = useState<{ id: string; name: string } | null>(null);
  const host = useMemo<StudioHost>(() => {
    if (!config.cloud) return {};
    const api = config.cloud;
    return {
      dashboards: {
        site: location.origin,
        request: async (body) => {
          const res = await fetch(api + "/dashboards", {
            method: body ? "POST" : "GET", cache: "no-store", credentials: "same-origin",
            headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
          });
          return res.json();
        },
      },
      // The team log in the address bar (rememberLog keeps it there only while that log is open).
      teamLog: () => {
        const id = new URLSearchParams(location.search).get("log");
        return id ? { id, site: location.origin } : { reason: "Only a log from Team logs has a link. Open it from there, or upload it to the team from the Mayhem app first." };
      },
      openLibraryLog: async (id) => {
        const { name, bytes } = await fetchCloud(api, id);
        await useStudio.getState().openBuffer(name, bytes);
        setCurrent({ id, name });
        rememberLog(id);
      },
    };
  }, [config]);
  // A log opened some other way (a file), or closed, is not the team log in the address bar any more.
  const logName = useStudio((s) => s.log?.name);
  const status = useStudio((s) => s.status);
  useEffect(() => {
    if (current && status !== "loading" && logName !== current.name) (setCurrent(null), rememberLog(null));
  }, [logName, status, current]);
  const openCloud = (id: string) => host.openLibraryLog!(id).catch(fail);

  useEffect(() => {
    if (started) return;
    started = true;
    const params = new URLSearchParams(location.search);
    const log = params.get("log");
    const url = params.get("url");
    if (log) {
      if (host.openLibraryLog) void host.openLibraryLog(log).catch(fail);
      else fail("This Studio is not connected to a team log library. Open the log from the team site.");
    } else if (url) void openFromUrl(url);
  }, [host]);

  return (
    <>
      <StudioApp
        host={host}
        brand={<Brand config={config} />}
        libraryExtra={config.cloud ? <CloudSection api={config.cloud} login={config.login} current={current?.id ?? null} open={openCloud} /> : undefined}
      />
      <DownloadToast />
    </>
  );
}
