import { useEffect, useRef, useState } from "react";
import { Cloud, CloudAlert, CloudCheck, X } from "lucide-react";
import { activeDashboard, newId, type Dashboard } from "./core/layout";
import { useStudio } from "./store";

export type DashboardRequest = (body: Record<string, unknown> | null) => Promise<unknown>;
type Row = { id: string; revision: number; name: string; shared: boolean; mine: boolean };
type Link = Pick<Row, "id" | "revision"> & { saved: string };
const key = "mayhem.studio.sync.v1";
const state = useStudio.getState;
function readLinks(): Record<string, Link> {
  try { return JSON.parse(localStorage.getItem(key) || "{}") ?? {}; }
  catch { return {}; }
}

async function call<T>(request: DashboardRequest, body: Record<string, unknown> | null): Promise<T> {
  const result = await request(body);
  if (!result || typeof result !== "object") throw new Error("Invalid response from 3256 Tools.");
  if ("error" in result) throw new Error(String(result.error));
  return result as T;
}

export function CloudDashboards({ request, site }: { request: DashboardRequest; site: string }) {
  const workspace = useStudio((s) => s.workspace);
  const active = activeDashboard(workspace);
  const [links, setLinks] = useState(readLinks);
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(() => new URLSearchParams(location.search).has("dashboard"));
  const dialog = useRef<HTMLDialogElement>(null);
  const running = useRef(false);
  const linked = links[active.id];
  const requested = new URLSearchParams(location.search).get("dashboard");
  const change = (id: string, link?: Link) => {
    const next = { ...links };
    if (link) next[id] = link;
    else delete next[id];
    setLinks(next);
    localStorage.setItem(key, JSON.stringify(next));
  };
  const run = async (action: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { running.current = false; setBusy(false); }
  };
  const list = async () => {
    const result = await call<{ dashboards: Row[] }>(request, null);
    setRows(result.dashboards);
    return result.dashboards;
  };
  const load = (id: string) => call<Row & { layout: Dashboard }>(request, { action: "open", id });
  const save = async (layout: Dashboard, link?: Link) => {
    const result = await call<Row>(request, link
      ? { action: "save", id: link.id, revision: link.revision, layout }
      : { action: "create", layout });
    change(layout.id, { id: result.id, revision: result.revision, saved: JSON.stringify(layout) });
    if (show) await list();
  };
  const open = async (id: string) => {
    const remote = await load(id);
    const w = state().workspace;
    const existing = w.dashboards.find((d) => links[d.id]?.id === id);
    // On conflict keep the unsent edits in their own local tab.
    const clean = existing && JSON.stringify(existing) === links[existing.id].saved;
    const layout = { ...remote.layout, id: clean ? existing.id : newId("dash") };
    const dashboards = clean ? w.dashboards.map((d) => d === existing ? layout : d) : [...w.dashboards, layout];
    state().setWorkspace({ ...w, dashboards, active: layout.id });
    if (remote.mine) {
      const next = { ...links };
      if (existing) delete next[existing.id];
      next[layout.id] = { id, revision: remote.revision, saved: JSON.stringify(layout) };
      setLinks(next);
      localStorage.setItem(key, JSON.stringify(next));
    }
    setShow(false);
  };
  useEffect(() => {
    if (!show) return;
    const el = dialog.current!;
    el.showModal();
    void run(async () => { await list(); });
    return () => el.close();
  }, [show]);

  // Each save is conditional on the revision this device last read. A stale tab never overwrites a newer edit.
  useEffect(() => {
    if (busy || error) return;
    const dirty = workspace.dashboards.find((d) => links[d.id] && links[d.id].saved !== JSON.stringify(d));
    if (!dirty) return;
    const timer = setTimeout(() => void run(() => save(dirty, links[dirty.id])), 900);
    return () => clearTimeout(timer);
  }, [workspace, links, busy, error]);

  useEffect(() => {
    if (!linked || busy || show || error || linked.saved !== JSON.stringify(active)) return;
    const refresh = () => {
      if (document.hidden) return;
      void run(async () => {
        const meta = (await list()).find((r) => r.id === linked.id && r.mine);
        if (!meta || meta.revision <= linked.revision) return;
        const remote = await load(meta.id);
        const w = state().workspace;
        if (w.dashboards.find((d) => d.id === active.id) !== active || !remote.mine) return;
        const layout = { ...remote.layout, id: active.id };
        state().setWorkspace({ ...w, dashboards: w.dashboards.map((d) => d === active ? layout : d) });
        change(active.id, { id: meta.id, revision: remote.revision, saved: JSON.stringify(layout) });
      });
    };
    const timer = setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    return () => { clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [active, linked, busy, show, error, request]);

  const Icon = error ? CloudAlert : linked && !busy && linked.saved === JSON.stringify(active) ? CloudCheck : Cloud;
  return (
    <>
      <button className="st-icon-btn" title={error || (linked ? "Dashboard sync" : "Cloud dashboards")} aria-label="Cloud dashboards" onClick={() => setShow(true)}>
        <Icon size={16} />
      </button>
      {show && (
        <dialog ref={dialog} className="st-modal st-cloud" aria-label="Cloud dashboards" onCancel={() => setShow(false)} onKeyDown={(e) => e.stopPropagation()}>
          <div className="st-modal-head">
            <Cloud size={17} /><h2>3256 Tools dashboards</h2>
            <button className="st-icon-btn" aria-label="Close cloud dashboards" onClick={() => setShow(false)}><X size={16} /></button>
          </div>
          <div className="st-modal-body">
            <strong>{active.name}</strong>
            <p className="st-lib-note">Sync saves the layout and signal names across your devices. Recordings stay separate. Only you can see new dashboards until you share them.</p>
            <div className="st-cloud-actions">
              {linked && <button className="st-btn" disabled={busy} onClick={() => { change(active.id); setError(""); }}>Stop syncing</button>}
              <button className="st-btn st-btn-primary" disabled={busy} onClick={() => void run(() => save(active))}>{linked ? "Sync as new copy" : "Sync this dashboard"}</button>
              <button className="st-btn" disabled={busy} onClick={() => void run(async () => { await list(); })}>Refresh</button>
            </div>
            {error && <span role="alert">{error}</span>}
            {notice && <span role="status">{notice}</span>}
            {requested && !busy && !error && !rows.some((r) => r.id === requested) && <span>This link is unavailable for this account.</span>}
            {rows.slice().sort((a,b) => Number(b.id === requested) - Number(a.id === requested) || Number(b.mine) - Number(a.mine)).map((row) => (
              <div className="st-cloud-row" key={row.id}>
                <strong>{row.id === requested ? "Linked dashboard · " : ""}{row.name}</strong>
                <span className="st-lib-note">{row.mine ? row.shared ? "Shared with team" : "Private" : "From your team"} · v{row.revision}</span>
                <div className="st-cloud-actions">
                  <button className="st-btn st-btn-sm" disabled={busy} onClick={() => void run(() => open(row.id))}>{row.mine ? "Open" : "Open a copy"}</button>
                  {row.mine && <button className="st-btn st-btn-sm" disabled={busy} onClick={() => void run(async () => {
                    const result = await call<Row>(request, { action: "share", id: row.id, revision: row.revision, shared: !row.shared });
                    const local = Object.entries(links).find(([,link]) => link.id === row.id);
                    if (local && local[1].revision === row.revision) change(local[0], { ...local[1], revision: result.revision });
                    await list();
                  })}>{row.shared ? "Make private" : "Share with team"}</button>}
                  {row.shared && <button className="st-btn st-btn-sm" onClick={() => void run(async () => {
                    const url = new URL("/studio/index.html", site);
                    url.searchParams.set("dashboard", row.id);
                    const log = new URLSearchParams(location.search).get("log");
                    if (log) url.searchParams.set("log", log);
                    await navigator.clipboard.writeText(url.href);
                    setNotice("Team link copied.");
                  })}>Copy link</button>}
                  {row.mine && <button className="st-btn st-btn-sm" disabled={busy} onClick={() => {
                    if (!window.confirm("Delete this cloud dashboard? Local tabs will stay on this device.")) return;
                    void run(async () => {
                      await call(request, { action: "delete", id: row.id, revision: row.revision });
                      const local = Object.keys(links).find((k) => links[k].id === row.id);
                      if (local) change(local);
                      await list();
                    });
                  }}>Delete</button>}
                </div>
              </div>
            ))}
          </div>
        </dialog>
      )}
    </>
  );
}
