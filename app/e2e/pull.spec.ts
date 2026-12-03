import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bridgeState, createBridge, installBridge } from "../../scripts/desktop-bridge.mjs";

const shots = process.env.MAYHEM_SHOTS;
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
};

/** A remote (a bare repo on disk), this computer's clone of it and a teammate's clone. */
function repos() {
  const base = mkdtempSync(join(tmpdir(), "mayhem-pull-"));
  const git = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { stdio: "pipe" }).toString().trim();
  git(base, "init", "-q", "--bare", "-b", "main", "origin.git");
  const me = join(base, "me");
  const them = join(base, "them");
  git(base, "clone", "-q", "origin.git", "me");
  git(me, "checkout", "-q", "-b", "main");
  copyFileSync(new URL("../../examples/suite/competition.mayhem.json", import.meta.url), join(me, "robot.mayhem.json"));
  writeFileSync(join(me, "Constants.h"), "// constants\n");
  git(me, "add", ".");
  git(me, "commit", "-qm", "Robot project");
  git(me, "push", "-q", "-u", "origin", "main");
  git(base, "clone", "-q", "origin.git", "them");
  const push = (message: string, file: string, change: (text: string) => string) => {
    writeFileSync(join(them, file), change(readFileSync(join(them, file), "utf8")));
    git(them, "commit", "-qam", message);
    git(them, "push", "-q", "origin", "main");
  };
  return { base, me, git, push };
}

test("pulls the robot repo's branch from its remote, fast-forward only, and says what to do when it can't", async ({ page }) => {
  const { base, me, git, push } = repos();
  const state = bridgeState(me);
  const handle = createBridge(state);
  // Hold each pull until the test lets it go, to see it running.
  let release = () => {};
  let gate: Promise<void> | undefined;
  await installBridge(page, async (cmd: string, args: Record<string, unknown>) => {
    if (cmd === "review_pull" && gate) await gate;
    return handle(cmd, args);
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Changes", exact: true }).click();
  await page.getByRole("button", { name: "Choose robot code folder" }).first().click();
  // The repo's own project opens with it.
  await expect(page.getByRole("button", { name: "Switch project" })).toContainText("Competition robot");
  const pullButton = page.getByRole("button", { name: "Pull main" });
  const result = page.getByLabel("Pull result", { exact: true });

  await pullButton.click();
  await expect(result).toContainText("Already up to date with origin/main.");

  // A teammate pushes two commits, one renaming the robot in its project file.
  push("Rename the robot", "robot.mayhem.json", (t) => t.replace('"name": "Competition robot"', '"name": "Teammate robot"'));
  push("Tune the shooter", "Constants.h", (t) => `${t}// shooter 4200 rpm\n`);
  gate = new Promise((r) => (release = r));
  await pullButton.click();
  const running = page.getByRole("button", { name: "Pulling…" });
  await expect(running).toBeDisabled();
  await expect(result).toBeHidden();
  await shot(page, "pull-running");
  release();
  gate = undefined;
  await expect(result).toContainText("Pulled 2 commits from origin/main.");
  // Fast-forwarded to exactly the teammate's commit, and everything that reads the repo shows it.
  expect(git(me, "rev-parse", "HEAD")).toBe(git(join(base, "them"), "rev-parse", "HEAD"));
  await expect(page.getByRole("button", { name: "Switch project" })).toContainText("Teammate robot");
  await expect(page.getByRole("button", { name: "Before version" })).toContainText("Tune the shooter");
  await shot(page, "pull-done");
  await page.getByRole("button", { name: "Dismiss pull result" }).click();
  await expect(result).toBeHidden();

  // An uncommitted edit to a file the next commit changes is never overwritten.
  push("Lower the intake current", "Constants.h", (t) => `${t}// intake 30 A\n`);
  writeFileSync(join(me, "Constants.h"), "// my edit\n");
  await pullButton.click();
  await expect(result).toContainText("Nothing was pulled: 1 commit on origin/main changes Constants.h, which has uncommitted changes here.");
  await expect(result).toContainText("Commit or stash those changes, then pull again.");
  expect(readFileSync(join(me, "Constants.h"), "utf8")).toBe("// my edit\n");

  // Committed here too: the branches have diverged, and Mayhem never makes a merge commit.
  git(me, "commit", "-qam", "My constants");
  const mine = git(me, "rev-parse", "HEAD");
  await pullButton.click();
  await expect(result).toContainText("Nothing was pulled: main and origin/main have diverged (1 commit here, 1 commit there).");
  await expect(result).toContainText("git pull --rebase");
  expect(git(me, "rev-parse", "HEAD")).toBe(mine);

  // A remote that can't be reached.
  const gone = join(base, "gone");
  mkdirSync(gone);
  git(me, "remote", "set-url", "origin", gone);
  await pullButton.click();
  await expect(page.getByRole("alert").filter({ hasText: "Couldn't reach the remote for origin/main" })).toBeVisible();
  await expect(result).toContainText("gh auth login");

  // A branch that was never pushed has nothing to pull from.
  git(me, "switch", "-q", "-c", "agent/try");
  await page.getByRole("button", { name: "Reload" }).click();
  await page.getByRole("button", { name: "Pull agent/try" }).click();
  await expect(result).toContainText("Nothing was pulled: agent/try isn't linked to a branch on the remote.");
  await expect(result).toContainText("git push -u origin agent/try");
  expect(state.pulls).toHaveLength(6);
});
