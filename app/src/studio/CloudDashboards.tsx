import { useEffect } from "react";
import { create } from "zustand";
import { newId, type Dashboard } from "./core/layout";
import { useStudio } from "./store";

/** Cloud dashboards: a local tab dragged into the tab bar's Cloud section syncs to 3256 Tools; dragged back out it stops. */
export type DashboardRequest = (body: Record<string, unknown> | null) => Promise<unknown>;
export type CloudHost = { request: DashboardRequest; site: string };
export type CloudRow = { id: string; revision: number; name: string; shared: boolean; mine: boolean };
type Link = Pick<CloudRow, "id" | "revision"> & { saved: string };
/** `offline`: 3256 Tools couldn't be reached or isn't signed in (a state, not a sync failure); `error`: a sync failed. */
type Cloud = { links: Record<string, Link>; rows: CloudRow[]; error: string; offline: string; busy: boolean; notice: string };

const key = "mayhem.studio.sync.v1";
const studio = useStudio.getState;
function readLinks(): Record<string, Link> {
  try { return JSON.parse(localStorage.getItem(key) || "{}") ?? {}; }
  catch { return {}; }
}

export const useCloud = create<Cloud>(() => ({ links: readLinks(), rows: [], error: "", offline: "", busy: false, notice: "" }));
const cloud = useCloud.getState;

function setLinks(links: Record<string, Link>) {
  useCloud.setState({ links });
  localStorage.setItem(key, JSON.stringify(links));
}
function link(local: string, value?: Link) {
  const next = { ...cloud().links };
  if (value) next[local] = value;
  else delete next[local];
  setLinks(next);
}
const savedAs = (d: Dashboard) => JSON.stringify(d);
/** The local tab synced to a cloud row, if any (a closed tab keeps its link, for when it is reopened). */
export const localFor = (rowId: string) => studio().workspace.dashboards.find((d) => cloud().links[d.id]?.id === rowId)?.id;
/** The row as it is known now: a menu's copy can be older than the last save. */
const latest = (row: CloudRow) => cloud().rows.find((r) => r.id === row.id) ?? row;
export const rowFor = (localId: string) => {
  const l = cloud().links[localId];
  return l && cloud().rows.find((r) => r.id === l.id);
};
/** A synced dashboard with edits not yet in the cloud. */
export const isDirty = (d: Dashboard, links = cloud().links) => !!links[d.id] && links[d.id].saved !== savedAs(d);

async function call<T>(request: DashboardRequest, body: Record<string, unknown> | null): Promise<T> {
  const result = await request(body);
  if (!result || typeof result !== "object") throw new Error("Invalid response from 3256 Tools.");
  if ("error" in result) throw new Error(String(result.error));
  return result as T;
}

// One request at a time, in order: a drop made while an edit is saving waits for it.
let queue = Promise.resolve();
let pending = 0;
function run(action: () => Promise<void>) {
  pending++;
  useCloud.setState({ busy: true, error: "", notice: "" });
  queue = queue.then(action).catch((e) => useCloud.setState({ error: e instanceof Error ? e.message : String(e) })).finally(() => {
    if (--pending === 0) useCloud.setState({ busy: false });
  });
  return queue;
}

async function list(request: DashboardRequest) {
  const { dashboards } = await call<{ dashboards: CloudRow[] }>(request, null);
  useCloud.setState({ rows: dashboards, offline: "" });
  return dashboards;
}
const load = (request: DashboardRequest, id: string) => call<CloudRow & { layout: Dashboard }>(request, { action: "open", id });

async function save(request: DashboardRequest, layout: Dashboard) {
  const was = cloud().links[layout.id];
  const result = await call<CloudRow>(request, was
    ? { action: "save", id: was.id, revision: was.revision, layout }
    : { action: "create", layout });
  link(layout.id, { id: result.id, revision: result.revision, saved: savedAs(layout) });
  useCloud.setState({ rows: cloud().rows.map((r) => (r.id === result.id ? { ...r, revision: result.revision, name: layout.name } : r)) });
}

/** Start syncing a local dashboard. It is shared with the team at once, which is what the Cloud section is for;
 *  "Make private" in its menu takes it back. */
export const syncDashboard = (request: DashboardRequest, id: string) => run(async () => {
  const d = studio().workspace.dashboards.find((x) => x.id === id);
  if (!d || cloud().links[id]) return;
  await save(request, d);
  const l = cloud().links[id];
  if (l) {
    const shared = await call<CloudRow>(request, { action: "share", id: l.id, revision: l.revision, shared: true });
    if (cloud().links[id]?.revision === l.revision) link(id, { ...cloud().links[id], revision: shared.revision });
  }
  await list(request);
});

/** Stop syncing: the tab stays on this device and its cloud copy is deleted. */
export function stopSyncing(request: DashboardRequest, id: string) {
  const was = cloud().links[id];
  if (!was) return;
  const row = rowFor(id);
  if (row?.shared && !window.confirm("Your team can see this dashboard. Stop syncing it and remove it from the cloud? The tab stays on this device.")) return;
  link(id);
  return run(async () => {
    // A save that was on its way linked the tab again, at a newer revision.
    const revision = Math.max(was.revision, row ? latest(row).revision : 0, cloud().links[id]?.revision ?? 0);
    link(id);
    await call(request, { action: "delete", id: was.id, revision });
    await list(request);
  });
}

/** Open a cloud dashboard: yours comes back as a synced tab, a teammate's as a local copy. */
export const openRow = (request: DashboardRequest, rowId: string) => run(async () => {
  const remote = await load(request, rowId);
  const w = studio().workspace;
  const existing = w.dashboards.find((d) => cloud().links[d.id]?.id === rowId);
  // On a conflict keep the unsent edits in their own local tab.
  const clean = existing && !isDirty(existing);
  const layout = { ...remote.layout, id: clean ? existing.id : newId("dash") };
  const dashboards = clean ? w.dashboards.map((d) => (d === existing ? layout : d)) : [...w.dashboards, layout];
  studio().setWorkspace({ ...w, dashboards, active: layout.id });
  if (remote.mine) {
    // One tab per cloud dashboard: not the one just replaced, nor one closed earlier.
    const next = Object.fromEntries(Object.entries(cloud().links).filter(([, l]) => l.id !== rowId));
    next[layout.id] = { id: rowId, revision: remote.revision, saved: savedAs(layout) };
    setLinks(next);
  }
});

export const shareRow = (request: DashboardRequest, row: CloudRow) => run(async () => {
  const { revision } = latest(row);
  const result = await call<CloudRow>(request, { action: "share", id: row.id, revision, shared: !row.shared });
  const local = localFor(row.id);
  if (local && cloud().links[local].revision === revision) link(local, { ...cloud().links[local], revision: result.revision });
  await list(request);
});

/** The team site's page that signs a teammate in, then opens Studio there with this log and/or this cloud dashboard
 *  (3256 Tools' /logs/studio forwards both to /studio/index.html). */
export function teamLink(site: string, { log, dashboard }: { log?: string; dashboard?: string }) {
  const url = new URL("/logs/studio", site);
  if (log) url.searchParams.set("log", log);
  if (dashboard) url.searchParams.set("dashboard", dashboard);
  return url.href;
}

export const copyLink = (site: string, row: CloudRow) => run(async () => {
  await navigator.clipboard.writeText(teamLink(site, { dashboard: row.id, log: new URLSearchParams(location.search).get("log") ?? undefined }));
  useCloud.setState({ notice: "Team link copied." });
});

/** Lists the cloud dashboards again (after signing in, say); false when 3256 Tools can't be reached or isn't signed in. */
export async function cloudReachable(request: DashboardRequest): Promise<boolean> {
  try {
    await list(request);
    return true;
  } catch (e) {
    useCloud.setState({ offline: e instanceof Error ? e.message : String(e) });
    return false;
  }
}

/** Where a dashboard stands for a team link: not in the cloud, in it but private, or shared (with its cloud id). */
export function dashboardShare(id: string): { state: "local" | "private" } | { state: "shared"; row: string } {
  const l = cloud().links[id];
  if (!l) return { state: "local" };
  const row = cloud().rows.find((r) => r.id === l.id);
  return row?.shared ? { state: "shared", row: row.id } : { state: "private" };
}

/** Syncs and shares a dashboard with the team (whatever it takes from where it stands) and gives its cloud id. */
export async function shareForLink(request: DashboardRequest, id: string): Promise<string> {
  if (!cloud().links[id]) await syncDashboard(request, id);
  const l = cloud().links[id];
  const row = l && cloud().rows.find((r) => r.id === l.id);
  if (row && !row.shared) await shareRow(request, row);
  const now = dashboardShare(id);
  if (now.state !== "shared") throw new Error(cloud().error || "The dashboard could not be shared with the team.");
  return now.row;
}

/** Delete a cloud dashboard that has no tab here (one synced from another device). */
export function deleteRow(request: DashboardRequest, row: CloudRow) {
  if (!window.confirm(`Delete “${row.name}” from the cloud?${row.shared ? " Your team will lose it too." : ""}`)) return;
  return run(async () => {
    await call(request, { action: "delete", id: row.id, revision: latest(row).revision });
    const local = localFor(row.id);
    if (local) link(local);
    await list(request);
  });
}

/** A link's dashboard is opened once: a reload then shows it as it was left, not another copy of it. */
function openedLink() {
  const url = new URL(location.href);
  url.searchParams.delete("dashboard");
  history.replaceState(history.state, "", url);
}

/** Keeps synced tabs and the cloud in step: lists on start, saves edits, pulls newer copies from other devices. */
export function CloudSync({ request }: { request: DashboardRequest }) {
  const workspace = useStudio((s) => s.workspace);
  const links = useCloud((s) => s.links);
  const busy = useCloud((s) => s.busy);
  const error = useCloud((s) => s.error);

  useEffect(() => {
    void run(async () => {
      let rows: CloudRow[];
      try {
        rows = await list(request);
      } catch (e) {
        // Signed out or offline: nothing has failed to sync, so it isn't an error.
        useCloud.setState({ offline: e instanceof Error ? e.message : String(e) });
        return;
      }
      const requested = new URLSearchParams(location.search).get("dashboard");
      if (!requested) return;
      const here = localFor(requested);
      if (here) {
        studio().setWorkspace({ ...studio().workspace, active: here });
        return openedLink();
      }
      if (!rows.some((r) => r.id === requested)) throw new Error("This dashboard link is unavailable for this account.");
      const remote = await load(request, requested);
      const w = studio().workspace;
      const layout = { ...remote.layout, id: newId("dash") };
      studio().setWorkspace({ ...w, dashboards: [...w.dashboards, layout], active: layout.id });
      if (remote.mine) link(layout.id, { id: requested, revision: remote.revision, saved: savedAs(layout) });
      openedLink();
    });
  }, [request]);

  // Each save is conditional on the revision this device last read, so a stale tab never overwrites a newer edit.
  // After a conflict (error) saving stops and the edits stay local.
  useEffect(() => {
    if (busy || error) return;
    const dirty = workspace.dashboards.find((d) => isDirty(d, links));
    if (!dirty) return;
    const timer = setTimeout(() => void run(() => save(request, dirty)), 900);
    return () => clearTimeout(timer);
  }, [workspace, links, busy, error, request]);

  useEffect(() => {
    if (!Object.keys(links).length) return;
    const refresh = () => {
      if (document.hidden || cloud().busy || cloud().error) return;
      void run(async () => {
        for (const meta of await list(request)) {
          const local = localFor(meta.id);
          const l = local && cloud().links[local];
          if (!local || !l || !meta.mine || meta.revision <= l.revision) continue;
          const d = studio().workspace.dashboards.find((x) => x.id === local);
          if (!d || isDirty(d)) continue;
          const remote = await load(request, meta.id);
          const w = studio().workspace;
          if (w.dashboards.find((x) => x.id === local) !== d) continue;
          const layout = { ...remote.layout, id: local };
          studio().setWorkspace({ ...w, dashboards: w.dashboards.map((x) => (x === d ? layout : x)) });
          link(local, { id: meta.id, revision: remote.revision, saved: savedAs(layout) });
        }
      });
    };
    const timer = setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    return () => { clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [links, request]);
  return null;
}
