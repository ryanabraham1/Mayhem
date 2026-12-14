import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
vi.mock("../src/suite/native", () => ({
  desktop: true,
  invoke: vi.fn(),
  nativeRead: vi.fn(async () => new Uint8Array([1]).buffer),
}));
const openInBrowser = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@tauri-apps/plugin-shell", () => ({ open: openInBrowser }));
import { invoke } from "../src/suite/native";
import { dashboardRequest, useLogSync, POLL_MS, SYNC_KEY, forgetSources, loadSyncConfig, teamSite, cloudLink } from "../src/suite/logSync";
import { LogActions, TeamCloud } from "../src/suite/logs/LogsPage";
import type { StoredLog } from "../src/suite/storage";
import { useStudioLink } from "../src/suite/studio/studioLink";

const files = [
  { name: "a.wpilog", path: "/home/lvuser/logs/a.wpilog", size: 10 },
  { name: "b.wpilog", path: "/home/lvuser/logs/b.wpilog", size: 20 },
];
const host = "robot.local";
function setup(logs: StoredLog[] = []) {
  const received = vi.fn(async () => {}),
    notify = vi.fn(),
    updateLog = vi.fn(async () => {});
  const view = renderHook(
    (props: { logs: StoredLog[] }) =>
      useLogSync({ host, logs: props.logs, received, updateLog, notify }),
    { initialProps: { logs } },
  );
  return { view, received, notify, updateLog };
}
beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.mocked(invoke).mockReset();
});
afterEach(() => vi.useRealTimers());
const account = { device: "Mayhem on Pit laptop", name: "Sam", email: "sam@example.com", team: "3256", method: "sign-in" };
/** This computer is signed in to the team site (team_auth.rs); other native calls go to `impl`. */
function signedIn(impl: (name: string, args: Record<string, unknown>) => unknown = () => undefined) {
  vi.mocked(invoke).mockImplementation(async (name, args) =>
    (name === "team_account" ? { ...account, site: (args as { site: string }).site } : await impl(name, args as Record<string, unknown>)) as any,
  );
}
/** Let the account check finish. */
const settle = () => act(async () => {});

it("moves a team website saved under the old address to the new domain", () => {
  localStorage.setItem(SYNC_KEY, JSON.stringify({ site: "https://3256tools.vercel.app/" }));
  expect(loadSyncConfig().site).toBe("https://3256-apps.vercel.app");
  localStorage.setItem(SYNC_KEY, JSON.stringify({ site: "https://example.org" }));
  expect(loadSyncConfig().site).toBe("https://example.org");
});

it("accepts bare team domains and whitespace without changing explicit protocols", () => {
  expect(teamSite("  warriorb.org/  ")).toBe("https://3256-apps.vercel.app");
  expect(teamSite("www.warriorb.org")).toBe("https://3256-apps.vercel.app");
  expect(teamSite("team.example:8443/")).toBe("https://team.example:8443");
  expect(teamSite("http://team.example")).toBe("http://team.example");
  expect(teamSite("  ")).toBe("");
  expect(cloudLink("warriorb.org", "abc")).toBe("https://3256-apps.vercel.app/logs?log=abc");
  localStorage.setItem(SYNC_KEY, JSON.stringify({ site: "warriorb.org" }));
  expect(loadSyncConfig().site).toBe("https://3256-apps.vercel.app");
});

it("normalizes a typed bare domain before requesting the team library", async () => {
  signedIn(() => ({ logs: [], next: null }));
  const { view } = setup();
  act(() => view.result.current.update({ site: "warriorb.org" }));
  await settle();
  await act(() => view.result.current.refreshCloud());
  expect(invoke).toHaveBeenCalledWith("list_team_logs", expect.objectContaining({
    site: "https://3256-apps.vercel.app",
  }));
});

it("keeps polling through library updates and skips robot recordings already saved in prior sessions", async () => {
  localStorage.setItem(SYNC_KEY, JSON.stringify({ selected: [files[0].path], autoPull: true }));
  vi.mocked(invoke).mockResolvedValue(files);
  let logs: StoredLog[] = [
    { id: "saved", name: "a.wpilog", bytes: 10, added: 1, sources: [`${host}:${files[0].path}:10`] },
  ];
  const { view, received } = setup(logs);
  for (let i = 0; i < 4; i++) {
    await act(() => vi.advanceTimersByTimeAsync(5000));
    logs = logs.map((log) => ({ ...log, attempts: i }));
    view.rerender({ logs });
  }
  expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === "list_robot_logs")).toHaveLength(1);
  expect(received).not.toHaveBeenCalled();
});

it("continues collecting the remaining selected files after one robot transfer fails", async () => {
  localStorage.setItem(SYNC_KEY, JSON.stringify({ selected: files.map((f) => f.path) }));
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "list_robot_logs") return files as any;
    if (args.remote === files[0].path) throw new Error("Recording is still changing");
    return "/saved/b.wpilog" as any;
  });
  const { view, received, notify } = setup();
  await act(() => view.result.current.refresh());
  await act(() => view.result.current.downloadSelected());
  expect(received).toHaveBeenCalledOnce();
  expect((received.mock.calls[0] as unknown[])[1]).toBe("b.wpilog");
  expect(notify).toHaveBeenCalledWith(expect.stringContaining("still changing"));
});

it("accepts a custom season log folder and clears selection and polling when it changes", async () => {
  vi.mocked(invoke).mockResolvedValue([]);
  localStorage.setItem(SYNC_KEY, JSON.stringify({ selected: [files[0].path], autoPull: true }));
  const { view } = setup();
  act(() => view.result.current.changeDirectory("/U/wpilogs"));
  const saved = JSON.parse(localStorage.getItem(SYNC_KEY)!);
  expect(saved.directory).toBe("/U/wpilogs");
  expect(saved.selected).toEqual([]);
  expect(saved.autoPull).toBe(false);
  await act(() => view.result.current.refresh());
  expect(invoke).toHaveBeenCalledWith("list_robot_logs", expect.objectContaining({ directory: "/U/wpilogs" }));
});

it("opens the selected recording in Studio, with no outside viewer and no duplicate web viewer links", async () => {
  vi.mocked(invoke).mockResolvedValue(undefined);
  useStudioLink.setState({ pending: null });
  render(
    <LogActions
      log={{ id: "hash", name: "match.wpilog", bytes: 1, added: 1, nativePath: "/saved/match.wpilog", cloudUrl: "https://team.example/logs?log=hash" }}
      update={vi.fn(async () => {})}
      notify={vi.fn()}
    />,
  );
  expect(screen.queryByRole("button", { name: /AdvantageScope/ })).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Open match.wpilog in Studio" })));
  expect(useStudioLink.getState().pending).toBe("hash");
  expect(invoke).not.toHaveBeenCalled();
  expect(screen.queryAllByRole("link")).toHaveLength(0);
});

it("automatically imports only after the robot file stops growing across consecutive checks", async () => {
  localStorage.setItem(SYNC_KEY, JSON.stringify({ selected: [files[0].path], autoPull: true }));
  let size = 10;
  vi.mocked(invoke).mockImplementation(async (name) =>
    name === "list_robot_logs" ? ([{ ...files[0], size }] as any) : ("/saved/a.wpilog" as any),
  );
  const { received } = setup();
  await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
  expect(received).not.toHaveBeenCalled();
  size = 20;
  await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
  expect(received).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
  expect(received).toHaveBeenCalledOnce();
  expect(invoke).toHaveBeenCalledWith("download_robot_log", expect.objectContaining({ expectedSize: 20 }));
  await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
  expect(received).toHaveBeenCalledOnce();
});

it("collects every new robot log when take-all is on, newest first", async () => {
  localStorage.setItem(SYNC_KEY, JSON.stringify({ autoPull: true, collectAll: true }));
  vi.mocked(invoke).mockImplementation(async (name, args) =>
    name === "list_robot_logs" ? (files as any) : (`/saved/${String(args.remote).split("/").pop()}` as any),
  );
  const { received } = setup();
  await act(() => vi.advanceTimersByTimeAsync(POLL_MS * 2));
  expect((received.mock.calls as unknown[][]).map((c) => c[1])).toEqual(["b.wpilog", "a.wpilog"]);
});

it("stays quiet while the robot is unplugged instead of raising an error every poll", async () => {
  localStorage.setItem(SYNC_KEY, JSON.stringify({ autoPull: true, collectAll: true }));
  vi.mocked(invoke).mockRejectedValue(new Error("Robot SFTP failed: no route to host"));
  const { view, notify } = setup();
  await act(() => vi.advanceTimersByTimeAsync(POLL_MS * 3));
  expect(notify).not.toHaveBeenCalled();
  expect(view.result.current.reach).toBe("unreachable");
  expect(view.result.current.status).toBe("Waiting for the robot");
});

it("collects from a local folder (simulation or USB) without SFTP, keeping the original file", async () => {
  localStorage.setItem(SYNC_KEY, JSON.stringify({ source: "folder", folder: "/sim/logs", autoPull: true, collectAll: true }));
  vi.mocked(invoke).mockImplementation(async (name) =>
    name === "list_local_logs" ? ([{ name: "FRC_sim.wpilog", path: "/sim/logs/FRC_sim.wpilog", size: 30 }] as any) : undefined,
  );
  const { received } = setup();
  await act(() => vi.advanceTimersByTimeAsync(POLL_MS * 2));
  expect(invoke).toHaveBeenCalledWith("list_local_logs", { directory: "/sim/logs" });
  expect(invoke).not.toHaveBeenCalledWith("download_robot_log", expect.anything());
  expect(received).toHaveBeenCalledWith(expect.anything(), "FRC_sim.wpilog", "/sim/logs/FRC_sim.wpilog", expect.objectContaining({ source: "local:/sim/logs/FRC_sim.wpilog:30" }));
});


it("signs in through the team website in the browser, then signs out", async () => {
  let saved: unknown = null;
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "team_account") return saved as any;
    if (name === "team_sign_in_start") return { url: `${(args as { site: string }).site}/connect/mayhem?state=s` } as any;
    if (name === "team_sign_in_finish") return (saved = { ...account, site: "https://3256-apps.vercel.app" }) as any;
    if (name === "team_sign_out") return (saved = null) as any;
    throw new Error(name);
  });
  const { view, notify } = setup();
  await settle();
  expect(view.result.current.signedIn).toBe(false);
  expect(view.result.current.accountChecked).toBe(true);
  await act(() => view.result.current.signIn());
  expect(openInBrowser).toHaveBeenCalledWith("https://3256-apps.vercel.app/connect/mayhem?state=s");
  expect(view.result.current.account).toMatchObject({ name: "Sam", team: "3256" });
  expect(notify).toHaveBeenCalledWith("Signed in to team 3256 as Sam.");
  await act(() => view.result.current.signOut());
  expect(view.result.current.signedIn).toBe(false);
  expect(invoke).toHaveBeenCalledWith("team_sign_out", {});
});

it("stays quiet when the sign-in is cancelled, and reports other failures", async () => {
  vi.mocked(invoke).mockImplementation(async (name) => {
    if (name === "team_account") return null as any;
    if (name === "team_sign_in_start") return { url: "https://3256-apps.vercel.app/connect/mayhem" } as any;
    throw new Error("Sign-in cancelled.");
  });
  const { view, notify } = setup();
  await settle();
  await act(() => view.result.current.signIn());
  expect(notify).not.toHaveBeenCalled();
  expect(view.result.current.signingIn).toBe(false);
});

it("never imports an unscoped legacy token into a migrated or custom account", async () => {
  localStorage.setItem("mayhem.upload-token.v1", "mhm_old_token");
  localStorage.setItem(SYNC_KEY, JSON.stringify({ site: "https://www.warriorb.org/" }));
  const { view } = setup();
  await settle();
  expect(invoke).toHaveBeenCalledWith("team_account", { site: "https://3256-apps.vercel.app" });
  act(() => view.result.current.update({ site: "team.example" }));
  await settle();
  expect(invoke).not.toHaveBeenCalledWith("team_use_token", expect.anything());
  expect(view.result.current.account).toBeNull();
});

it("uses the current site for each dashboard request and preserves conflict responses", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ dashboards: [] }).mockResolvedValueOnce({ error: "conflict" });
  await expect(dashboardRequest(null)).resolves.toEqual({ dashboards: [] });
  expect(invoke).toHaveBeenCalledWith("team_dashboards", { site: "https://3256-apps.vercel.app", body: null });
  localStorage.setItem(SYNC_KEY, JSON.stringify({ site: "team.example:8443/" }));
  const body = { revision: 2 };
  await expect(dashboardRequest(body)).resolves.toEqual({ error: "conflict" });
  expect(invoke).toHaveBeenCalledWith("team_dashboards", { site: "https://team.example:8443", body });
});

it("keeps upload detail and size limit with the other collection preferences", () => {
  localStorage.setItem(SYNC_KEY, JSON.stringify({ site: "https://team.example", autoPull: true, uploadDetail: "nonsense", maxUploadMB: -4 }));
  expect(loadSyncConfig()).toMatchObject({ site: "https://team.example", autoPull: true, uploadDetail: "standard", maxUploadMB: 50 });
  localStorage.setItem(SYNC_KEY, JSON.stringify({ uploadDetail: "light", maxUploadMB: 20 }));
  expect(loadSyncConfig()).toMatchObject({ uploadDetail: "light", maxUploadMB: 20 });
});

const teamLog = (n: string, extra = {}) => ({
  sha256: n.repeat(64),
  name: `${n}.wpilog`,
  size: 2048,
  uploaded: "2026-11-11T00:00:00Z",
  device: "Pit laptop",
  ...extra,
});

it("lists the team cloud for the signed-in computer and pages without duplicates", async () => {
  signedIn((name, args) => {
    if (name !== "list_team_logs") throw new Error(name);
    return args.before
      ? { logs: [teamLog("b"), teamLog("c")], next: null }
      : { logs: [teamLog("a"), teamLog("b")], next: "2026-11-10T00:00:00Z" };
  });
  const { view } = setup();
  await settle();
  await act(() => view.result.current.refreshCloud());
  // The token stays in the desktop side; the web view never sends one.
  expect(invoke).toHaveBeenCalledWith("list_team_logs", { site: "https://3256-apps.vercel.app", before: null });
  await act(() => view.result.current.refreshCloud(true));
  expect(invoke).toHaveBeenLastCalledWith("list_team_logs", expect.objectContaining({ before: "2026-11-10T00:00:00Z" }));
  expect(view.result.current.cloud.logs.map((l) => l.name)).toEqual(["a.wpilog", "b.wpilog", "c.wpilog"]);
  expect(view.result.current.cloud.next).toBeNull();
});

it("saves a downloaded team recording into the library, already marked as uploaded", async () => {
  signedIn(() => "/data/logs/1-a.wpilog");
  const { view, received, updateLog, notify } = setup();
  await settle();
  await act(() => view.result.current.saveFromCloud(teamLog("a")));
  expect(invoke).toHaveBeenCalledWith("download_team_log", expect.objectContaining({ sha256: "a".repeat(64), name: "a.wpilog" }));
  expect(received).toHaveBeenCalledWith(expect.any(ArrayBuffer), "a.wpilog", "/data/logs/1-a.wpilog", {
    source: `cloud:${"a".repeat(64)}`,
    background: true,
  });
  expect(updateLog).toHaveBeenCalledWith("a".repeat(64), expect.objectContaining({
    upload: "uploaded",
    cloudUrl: `https://3256-apps.vercel.app/logs?log=${"a".repeat(64)}`,
  }));
  expect(notify).toHaveBeenCalledWith("Saved a.wpilog to the library.");
  expect(view.result.current.saving).toEqual([]);
});

it("shows team cloud errors without touching the library", async () => {
  signedIn(() => {
    throw "The team website refused this computer's sign-in.";
  });
  const { view, received } = setup();
  await settle();
  await act(() => view.result.current.refreshCloud());
  expect(view.result.current.cloud.error).toContain("refused");
  await act(() => view.result.current.saveFromCloud(teamLog("a")));
  expect(received).not.toHaveBeenCalled();
});

it("offers download for new team recordings and open for ones already in the library", async () => {
  vi.useRealTimers();
  // "c" is a compacted copy of a recording this computer has in full.
  signedIn(() => ({ logs: [teamLog("a"), teamLog("b"), teamLog("c", { source: "f".repeat(64) })], next: null }));
  const { view } = setup();
  await settle();
  const open = vi.fn();
  const saved: StoredLog = { id: "b".repeat(64), name: "b.wpilog", bytes: 2048, added: 1 };
  const full: StoredLog = { id: "f".repeat(64), name: "c.wpilog", bytes: 9000, added: 1 };
  const { rerender } = render(<TeamCloud sync={view.result.current} logs={[saved, full]} query="" open={open} openRobot={() => {}} />);
  await act(async () => {});
  rerender(<TeamCloud sync={view.result.current} logs={[saved, full]} query="" open={open} openRobot={() => {}} />);
  expect(screen.getByRole("button", { name: "Download a.wpilog to the library" })).toBeTruthy();
  expect(screen.getByText(/Team 3256 · Sam/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open b.wpilog from the library" }));
  expect(open).toHaveBeenCalledWith(saved);
  fireEvent.click(screen.getByRole("button", { name: "Open c.wpilog from the library" }));
  expect(open).toHaveBeenCalledWith(full);
});

it("offers Sign in with 3256 Tools in the team cloud when this computer is not signed in", async () => {
  vi.useRealTimers();
  vi.mocked(invoke).mockImplementation(async (name) => {
    if (name === "team_account") return null as any;
    if (name === "team_sign_in_start") return { url: "https://3256-apps.vercel.app/connect/mayhem" } as any;
    return new Promise(() => {}) as any; // still waiting for the browser
  });
  const { view } = setup();
  await settle();
  const ui = () => <TeamCloud sync={view.result.current} logs={[]} query="" open={vi.fn()} openRobot={() => {}} />;
  const { rerender } = render(ui());
  expect(screen.queryByText(/device token/)).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Sign in with 3256 Tools" })));
  rerender(ui());
  expect(screen.getByRole("status").textContent).toContain("Finish signing in in your browser");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(invoke).toHaveBeenCalledWith("team_sign_in_cancel", {});
});

it("shows a saved recording's file in the system file manager", async () => {
  vi.mocked(invoke).mockResolvedValue(undefined);
  render(
    <LogActions
      log={{ id: "hash", name: "match.wpilog", bytes: 1, added: 1, nativePath: "/saved/match.wpilog" }}
      update={vi.fn(async () => {})}
      notify={vi.fn()}
    />,
  );
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Show in .+ \(match\.wpilog\)$/ })));
  expect(invoke).toHaveBeenCalledWith("reveal_log_file", { path: "/saved/match.wpilog" });
});

it("disables the file manager button for browser imports without a file on disk", () => {
  render(<LogActions log={{ id: "web", name: "web.wpilog", bytes: 1, added: 1 }} update={vi.fn(async () => {})} notify={vi.fn()} />);
  expect((screen.getByRole("button", { name: /^Show in .+ \(web\.wpilog\)$/ }) as HTMLButtonElement).disabled).toBe(true);
});

it("does not automatically re-collect a robot log the user deleted", async () => {
  localStorage.setItem(SYNC_KEY, JSON.stringify({ collectAll: true, autoPull: true }));
  forgetSources([`${host}:${files[0].path}:10`]);
  vi.mocked(invoke).mockImplementation(async (name) => (name === "list_robot_logs" ? files : "/saved/b.wpilog") as any);
  const { view, received } = setup();
  await act(() => view.result.current.refresh(true));
  await act(() => view.result.current.refresh(true));
  expect(received).toHaveBeenCalledOnce();
  expect((received.mock.calls[0] as unknown[])[1]).toBe("b.wpilog");
});
