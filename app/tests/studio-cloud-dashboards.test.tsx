import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { emptyDashboard, type Dashboard } from "../src/studio/core/layout.ts";
import { useStudio } from "../src/studio/store.ts";
import { CloudSync, isDirty, openRow, rowFor, shareRow, stopSyncing, syncDashboard, useCloud } from "../src/studio/CloudDashboards.tsx";

type Row = { id: string; name: string; revision: number; shared: boolean; mine: boolean; layout: Dashboard };

/** The team site's dashboards API: every change needs the row's current revision, as its route checks. */
function site(rows: Row[] = []) {
  const request = async (body: Record<string, unknown> | null) => {
    if (!body) return { dashboards: rows.map(({ layout: _layout, ...r }) => ({ ...r })) };
    if (body.action === "create") {
      const layout = body.layout as Dashboard;
      const row = { id: `cloud-${rows.length + 1}`, name: layout.name, revision: 1, shared: false, mine: true, layout };
      rows.push(row);
      return { ...row };
    }
    const row = rows.find((r) => r.id === body.id);
    if (!row) return { error: "Dashboard unavailable or no longer shared." };
    if (body.action === "open") return { ...row };
    if (body.revision !== row.revision) return { error: "The cloud copy changed." };
    if (body.action === "delete") rows.splice(rows.indexOf(row), 1);
    else Object.assign(row, body.action === "share" ? { shared: body.shared } : { layout: body.layout, name: (body.layout as Dashboard).name }, { revision: row.revision + 1 });
    return { id: row.id, revision: row.revision };
  };
  return { rows, request };
}

const dashboards = () => useStudio.getState().workspace.dashboards;
const active = () => dashboards().find((d) => d.id === useStudio.getState().workspace.active)!;
const rename = (id: string, name: string) => {
  const w = useStudio.getState().workspace;
  useStudio.getState().setWorkspace({ ...w, dashboards: w.dashboards.map((d) => (d.id === id ? { ...d, name } : d)) });
};
const settled = () => waitFor(() => expect(!useCloud.getState().busy && !dashboards().some((d) => isDirty(d))).toBe(true), { timeout: 4000 });

let first: Dashboard;
beforeEach(() => {
  first = emptyDashboard("Main");
  useStudio.getState().setWorkspace({ version: 1, dashboards: [first], active: first.id });
  useCloud.setState({ links: {}, rows: [], error: "", offline: "", busy: false, notice: "" });
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  history.replaceState(null, "", "/");
});

describe("cloud dashboards", () => {
  it("can be made private and taken out of the cloud right after an edit was synced", async () => {
    const { rows, request } = site();
    render(<CloudSync request={request} />);
    await syncDashboard(request, first.id);
    rename(first.id, "Main 2");
    await waitFor(() => expect(rows[0].name).toBe("Main 2"), { timeout: 4000 });
    await settled();
    await shareRow(request, rowFor(first.id)!);
    expect(useCloud.getState().error).toBe("");
    expect(rows[0].shared).toBe(false);

    rename(first.id, "Main 3");
    await waitFor(() => expect(rows[0].name).toBe("Main 3"), { timeout: 4000 });
    await settled();
    await stopSyncing(request, first.id);
    expect(useCloud.getState().error).toBe("");
    expect(rows).toEqual([]);
  }, 15000);

  it("is taken out of the cloud when that is asked while an edit is being saved", async () => {
    const { rows, request } = site();
    let saving = () => {};
    const started = new Promise<void>((r) => (saving = r));
    const slow = async (body: Record<string, unknown> | null) => {
      if (body?.action === "save") {
        saving();
        await new Promise((r) => setTimeout(r, 50));
      }
      return request(body);
    };
    render(<CloudSync request={slow} />);
    await syncDashboard(slow, first.id);
    rename(first.id, "Main 2");
    await started;
    await stopSyncing(slow, first.id);
    expect(useCloud.getState().error).toBe("");
    expect(rows).toEqual([]);
    expect(useCloud.getState().links).toEqual({});
  }, 15000);

  it("still gets another device's edits after its tab was closed and opened again", async () => {
    const { rows, request } = site();
    render(<CloudSync request={request} />);
    await syncDashboard(request, first.id);
    const other = emptyDashboard("Other");
    useStudio.getState().setWorkspace({ version: 1, dashboards: [other], active: other.id });
    await openRow(request, rows[0].id);
    const reopened = active();
    expect(reopened.name).toBe("Main");
    // Another device saves.
    Object.assign(rows[0], { name: "From the pit", revision: rows[0].revision + 1, layout: { ...rows[0].layout, name: "From the pit" } });
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(dashboards().find((d) => d.id === reopened.id)?.name).toBe("From the pit"), { timeout: 3000 });
  }, 15000);

  it("a team link opens its dashboard once, however often the page is reloaded", async () => {
    const { request } = site([{ id: "team", name: "Pit", revision: 3, shared: true, mine: false, layout: emptyDashboard("Pit") }]);
    history.replaceState(null, "", "/?log=abc&dashboard=team");
    for (let load = 0; load < 2; load++) {
      render(<CloudSync request={request} />);
      await waitFor(() => expect(active().name).toBe("Pit"));
      await settled();
      cleanup();
    }
    expect(dashboards().map((d) => d.name)).toEqual(["Main", "Pit"]);
    expect(location.search).toBe("?log=abc");
  });

  it("a team link to a dashboard that already has a tab here shows that tab", async () => {
    const { rows, request } = site();
    await syncDashboard(request, first.id);
    const other = emptyDashboard("Other");
    useStudio.getState().setWorkspace({ version: 1, dashboards: [first, other], active: other.id });
    history.replaceState(null, "", `/?dashboard=${rows[0].id}`);
    render(<CloudSync request={request} />);
    await waitFor(() => expect(active().name).toBe("Main"));
    expect(dashboards()).toHaveLength(2);
  });
});
