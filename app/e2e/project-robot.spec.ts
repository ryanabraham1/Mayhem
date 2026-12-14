import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { desktop, dialogPicks } from "./reviewBridge";

// Two robots' code, each with its own project file and state machines: a 2026 shooter and a 2025
// arm. Opening one project, then the other, must move Simulation (its states, its running program
// and the 3D robot model's code) to the robot the open project is for, with nothing done by hand.

/** A robot repo with a project file named `name` and one machine `machine` with `states`. */
function robotRepo(name: string, machine: string, states: string[]) {
  const repo = mkdtempSync(join(tmpdir(), `mayhem-${name.toLowerCase()}-`));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  const project = JSON.parse(readFileSync(new URL("../../examples/suite/competition.mayhem.json", import.meta.url), "utf8"));
  write("robot.mayhem.json", JSON.stringify({ ...project, id: `${name.toLowerCase()}-robot`, name }, null, 2));
  write(
    "tools/mayhem/machines.json",
    JSON.stringify({ machines: [{ id: machine, inputs: {}, states: Object.fromEntries(states.map((s) => [s, s[0] + s.slice(1).toLowerCase()])), transitions: [] }] }),
  );
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "Robot code");
  return repo;
}

/** The live sim in the page (the probe's session protocol), recording which robot code it built. */
async function liveSims(page: Page) {
  await page.addInitScript(() => {
    const built: string[] = [];
    const stopped: string[] = [];
    const assetRepos: unknown[] = [];
    Object.assign(window, { __built: built, __stopped: stopped, __assetRepos: assetRepos });
    let sessions = 0;
    const internals = (window as any).__TAURI_INTERNALS__;
    const invoke = internals.invoke;
    internals.invoke = async (cmd: string, args: any) => {
      if (cmd === "review_sim_prepare") {
        built.push(args.repo);
        return { dir: args.repo, cached: true };
      }
      if (cmd === "ascope_assets") assetRepos.push(args.repo);
      if (cmd === "sim_session_start") {
        const id = `session-${++sessions}`;
        const states = /shooter/.test(args.dir) ? { Shooter: "IDLE" } : { Arm: "STOWED" };
        return { id, folder: `/sim/${id}`, state: JSON.stringify({ time: 0, mode: "disabled", states }) };
      }
      if (cmd === "sim_session_send") return JSON.stringify({ time: 0.02, mode: "disabled", states: {} });
      if (cmd === "sim_session_stop") {
        stopped.push(args.id);
        return { log: null };
      }
      return invoke(cmd, args);
    };
  });
}

async function openProject(page: Page, file: string, name: string) {
  dialogPicks.push(file);
  await page.getByRole("button", { name: "Switch project" }).click();
  await page.getByRole("button", { name: "Open project file" }).click();
  await expect(page.getByRole("button", { name: "Switch project" })).toContainText(name);
  await page.keyboard.press("Escape");
}

test("Simulation follows the open project: its states, its robot code and its 3D robot", async ({ page }) => {
  const shooter = robotRepo("Shooter", "Shooter", ["IDLE", "PREREV", "FIRING"]);
  const arm = robotRepo("Arm", "Arm", ["STOWED", "SCORING"]);
  // The app starts on the shooter's code, as if it was the last robot used.
  await desktop(page, shooter);
  await liveSims(page);
  await page.goto("/");
  await openProject(page, join(shooter, "robot.mayhem.json"), "Shooter");
  await page.getByRole("navigation", { name: "Suite tools" }).getByRole("button", { name: "Simulation" }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByRole("button", { name: "Go to Shooter Idle" })).toBeVisible();

  // Opening the arm's project moves everything to the arm: no folder to choose by hand.
  await openProject(page, join(arm, "robot.mayhem.json"), "Arm");
  await expect(page.getByRole("button", { name: "Go to Arm Stowed" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Go to Shooter/ })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Activity" })).toContainText(/Restarted on mayhem-arm-/);
  // The shooter's program ended and the arm's code was built in its place.
  expect(await page.evaluate(() => (window as any).__stopped)).toEqual(["session-1"]);
  expect(await page.evaluate(() => (window as any).__built)).toEqual([shooter, arm]);
  // The 3D view looks for the robot model in the arm's code, not the shooter's.
  await expect.poll(() => page.evaluate(() => (window as any).__assetRepos.at(-1))).toBe(arm);
});
