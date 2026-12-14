import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error plain ES module without types
import { bridgeState, createBridge } from "../../scripts/desktop-bridge.mjs";

const NO_FAKE = /has no fake for the desktop command/;

/** Every native command the app's source invokes, and the plugin calls its imports make. */
function commandsInSource(dir = join(process.cwd(), "src")): Set<string> {
  const found = new Set<string>();
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) commandsInSource(path).forEach((c) => found.add(c));
    else if (/\.tsx?$/.test(name) && !name.includes(".test.")) {
      const text = readFileSync(path, "utf8");
      for (const m of text.matchAll(/invoke(?:<[^>]*>)?\(\s*["']([a-z_]+)["']/g)) found.add(m[1]);
      for (const m of text.matchAll(/["']@tauri-apps\/plugin-(\w+)["']/g)) found.add(`plugin:${m[1]}|`);
      // @tauri-apps/api modules that call into the app (core's invoke is covered above; event is plugin:event).
      if (/["']@tauri-apps\/api\/app["']/.test(text)) found.add("plugin:app|version");
      if (/["']@tauri-apps\/api\/event["']/.test(text)) found.add("plugin:event|listen");
    }
  }
  return found;
}

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "bridge-"));
  execFileSync("git", ["init", "-q", "-b", "main", dir]);
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "base"]);
  return dir;
}

describe("desktop bridge", () => {
  it("lists the robot repo's own robot model first, as the team's", async () => {
    const dir = repo();
    const robot = join(dir, "tools/sim/advantagescope/Robot_Test");
    mkdirSync(robot, { recursive: true });
    writeFileSync(join(robot, "config.json"), "{}");
    writeFileSync(join(robot, "model_0.glb"), "b");
    writeFileSync(join(robot, "model.glb"), "a");
    const handle = createBridge(bridgeState(dir));
    const [first] = await handle("ascope_assets", { repo: dir });
    expect(first).toMatchObject({ kind: "robot", name: "Robot_Test", dir: robot, team: true, models: ["model.glb", "model_0.glb"] });
    const without = await handle("ascope_assets", { repo: null });
    expect(without.some((a: { team: boolean }) => a.team)).toBe(false);
  });

  it("fakes every native command the app uses", async () => {
    const commands = [...commandsInSource()];
    expect(commands.length).toBeGreaterThan(30);
    const handle = createBridge(bridgeState(repo()));
    const missing: string[] = [];
    for (const cmd of commands) {
      // Plugins: the calls their JS wrappers make.
      const calls = cmd === "plugin:dialog|" ? ["plugin:dialog|open", "plugin:dialog|save", "plugin:dialog|message"] : cmd === "plugin:shell|" ? ["plugin:shell|open"] : cmd === "plugin:updater|" ? ["plugin:updater|check"] : cmd === "plugin:process|" ? ["plugin:process|restart"] : [cmd];
      for (const call of calls)
        try {
          await handle(call, { path: "/nonexistent", paths: [], targets: [], commits: [], directory: "/nonexistent", token: "" });
        } catch (e) {
          if (NO_FAKE.test(String((e as Error).message))) missing.push(call);
        }
    }
    expect(missing).toEqual([]);
    await expect(handle("made_up_command", {})).rejects.toThrow(NO_FAKE);
  });

  it("saves projects like the desktop app: revisions advance by one and a stale save is refused", async () => {
    const dir = repo();
    const handle = createBridge(bridgeState(dir));
    const path = join(dir, "robot.mayhem.json");
    const project = { format: "mayhem-suite", version: 1, revision: 0 };
    await handle("write_suite_project", { path, project, expectedRevision: null });
    await expect(handle("write_suite_project", { path, project: { ...project, revision: 1 }, expectedRevision: null })).rejects.toThrow(/changed on disk/);
    await expect(handle("write_suite_project", { path, project: { ...project, revision: 2 }, expectedRevision: 0 })).rejects.toThrow(/advance by one/);
    await handle("write_suite_project", { path, project: { ...project, revision: 1 }, expectedRevision: 0 });
    expect((await handle("read_suite_project", { path })).revision).toBe(1);
    expect(await handle("read_suite_project", { path: join(dir, "missing.json"), allowMissing: true })).toBeNull();
    expect(await handle("review_git_root", { path })).toBe(execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"]).toString().trim());
  });

  it("moves logs between a fake robot, the library and a fake team site, recording what it opens", async () => {
    const dir = repo();
    const state = bridgeState(dir, join(dir, ".data"));
    const handle = createBridge(state);
    await expect(handle("list_robot_logs", { host: "10.32.56.2", directory: "/home/lvuser/logs" })).rejects.toThrow(/no route to host/);
    state.robot.logs = join(dir, "robot-logs");
    mkdirSync(state.robot.logs);
    writeFileSync(join(state.robot.logs, "match1.wpilog"), "WPILOG bytes");
    const [log] = await handle("list_robot_logs", { host: "10.32.56.2", directory: "/home/lvuser/logs" });
    expect(log).toEqual({ name: "match1.wpilog", path: "/home/lvuser/logs/match1.wpilog", size: 12 });
    const local = await handle("download_robot_log", { host: "10.32.56.2", remote: log.path, expectedSize: 12 });
    const hash = createHash("sha256").update("WPILOG bytes").digest("hex");
    const saved = await handle("archive_log_file", { path: local, expectedHash: hash });
    expect(saved).toBe(join(dir, ".data", "recordings", `${hash}.wpilog`));
    await handle("reveal_log_file", { path: saved });
    expect(state.opened).toEqual([{ kind: "reveal", target: saved }]);
    const site = "https://team.example";
    await expect(handle("list_team_logs", { site })).rejects.toThrow(/Sign in with 3256 Tools/);
    // Sign in with 3256 Tools: the browser page is opened by the app; the fake site approves.
    const { url } = await handle("team_sign_in_start", { site });
    expect(new URL(url).pathname).toBe("/connect/mayhem");
    expect(new URL(url).searchParams.get("code_challenge_method")).toBe("S256");
    const account = await handle("team_sign_in_finish", {});
    expect(account).toMatchObject({ site, team: "3256", method: "sign-in" });
    expect(JSON.stringify(account)).not.toContain("mhm_");
    expect(await handle("team_account", { site })).toEqual(account);
    expect(await handle("team_account", { site: "https://other.example" })).toBeNull();
    const sent = await handle("upload_team_log", { path: saved, site, name: "match1.wpilog", expectedHash: hash, detail: "standard", maxBytes: 50e6 });
    expect(sent).toMatchObject({ sha256: hash, size: 12, alreadyUploaded: false });
    await expect(handle("upload_team_log", { path: saved, site, name: "match1.wpilog", expectedHash: hash, maxBytes: 10 })).rejects.toThrow(/upload limit/);
    const page = await handle("list_team_logs", { site });
    expect(page.logs.map((l: { name: string }) => l.name)).toEqual(["match1.wpilog"]);
    // Folders: an upload can name one, recordings move between them, and a folder renames with its subfolders.
    expect(page.logs[0].folder).toBeNull();
    await handle("move_team_logs", { site, ids: [hash], folder: " Week 2 / Quals " });
    expect(await handle("list_team_logs", { site, folder: "Week 2/Quals" })).toMatchObject({ logs: [{ sha256: hash, folder: "Week 2/Quals" }], folders: [{ name: "Week 2/Quals", count: 1 }] });
    await handle("rename_team_log_folder", { site, from: "Week 2", to: "Champs" });
    expect((await handle("list_team_logs", { site })).logs[0].folder).toBe("Champs/Quals");
    await handle("rename_team_log_folder", { site, from: "Champs", to: null });
    expect((await handle("list_team_logs", { site })).folders).toEqual([]);
    state.teamFolderError = "Database offline";
    await expect(handle("move_team_logs", { site, ids: [hash], folder: "A" })).rejects.toThrow("Database offline");
    state.teamFolderError = undefined;
    await handle("upload_team_log", { path: saved, site, name: "match1.wpilog", expectedHash: hash, folder: "Practice" });
    expect((await handle("list_team_logs", { site })).logs[0].folder).toBe("Practice");
    const back = await handle("download_team_log", { site, sha256: hash, name: "match1.wpilog" });
    expect(readFileSync(back, "utf8")).toBe("WPILOG bytes");
    await expect(handle("delete_library_file", { path: local })).rejects.toThrow(/own library folder/);
    await handle("delete_library_file", { path: saved });
    expect(existsSync(saved)).toBe(false);
    await handle("team_sign_out", {});
    await expect(handle("list_team_logs", { site })).rejects.toThrow(/Sign in/);
    // A sign-in waiting for the browser stops on Cancel; a denied one says so.
    state.teamSignIn = "wait";
    await handle("team_sign_in_start", { site });
    const waiting = handle("team_sign_in_finish", {});
    await handle("team_sign_in_cancel", {});
    await expect(waiting).rejects.toThrow(/cancelled/);
    state.teamSignIn = "deny";
    await handle("team_sign_in_start", { site });
    await expect(handle("team_sign_in_finish", {})).rejects.toThrow(/cancelled on the team website/);
    expect(await handle("team_use_token", { site, token: "mhm_robot" })).toMatchObject({ method: "token" });
  });

  it("records merges and main updates instead of doing them", async () => {
    const state = bridgeState(repo());
    const handle = createBridge(state);
    expect(await handle("review_pr_merge", { repo: state.repo, number: 7, method: "squash", head: "a".repeat(40) })).toMatch(/nothing was merged/);
    expect((await handle("review_update_main", { repo: state.repo, keepEdits: true })).status).toBe("updated");
    expect(state.merges).toEqual([{ number: 7, method: "squash", head: "a".repeat(40) }]);
    expect(state.mainUpdates).toEqual([{ keepEdits: true }]);
  });
});
