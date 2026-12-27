import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { demoLog } from "../../scripts/make-demo-log.mjs";
import { desktop } from "./reviewBridge";

test.use({ storageState: { cookies: [], origins: [] } });

test("pulls a log off the robot into the library, finds its problems, shares it with the team and reveals it", async ({ page }, info) => {
  page.on("pageerror", (error) => { throw error; });
  const repo = mkdtempSync(join(tmpdir(), "mayhem-logs-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  const robotLogs = join(repo, "robot-logs");
  mkdirSync(robotLogs);
  writeFileSync(join(robotLogs, "match_q12.wpilog"), demoLog());
  const bridge = await desktop(page, repo);
  bridge.robot = { ...bridge.robot, logs: robotLogs };
  await page.goto("/");

  // Robot → Log collection: list what's on the robot, pick one, download it.
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  await page.getByRole("button", { name: "Set up robot collection" }).click();
  await page.getByRole("button", { name: "List robot logs" }).click();
  await page.getByRole("checkbox", { name: /match_q12\.wpilog/ }).check();
  await page.getByRole("button", { name: "Download selected (1)" }).click();
  await expect(page.getByRole("status").filter({ hasText: "1 downloaded" })).toBeVisible();

  // It is in the library, analyzed: the demo log's brownout is flagged.
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  const library = page.getByRole("complementary", { name: "Recordings" });
  await expect(library.getByText("match_q12")).toBeVisible();
  await expect(page.getByText("Robot reported a brownout")).toBeVisible();

  // Share with the team: sign in with the team website (faked), then it shows in the team cloud.
  const cloud = page.getByRole("region", { name: "Team cloud" });
  await cloud.getByRole("button", { name: "Sign in with 3256 Tools" }).click();
  await expect(cloud.getByText("Team 3256 · Sam Builder")).toBeVisible();
  await page.getByRole("button", { name: "Upload match_q12.wpilog to team cloud" }).click();
  await expect.poll(() => bridge.team.map((l: { name: string }) => l.name)).toEqual(["match_q12.wpilog"]);
  await expect(page.getByText(/Shared match_q12\.wpilog with the team: .* → .* uploaded\./)).toBeVisible();
  await page.getByRole("button", { name: "Refresh team cloud" }).click();
  await expect(cloud.getByText("Mayhem on this computer")).toBeVisible();

  await expect(page.getByRole("button", { name: "Upload match_q12.wpilog to team cloud" })).toBeDisabled();

  // Show in Finder reveals the library copy (recorded, not opened); there is no outside viewer to launch.
  await page.getByRole("button", { name: /^Show in (Finder|Explorer|folder) \(match_q12\.wpilog\)$/ }).click();
  // The sign-in opened the team website in the browser (recorded first), then the reveal.
  await expect.poll(() => bridge.opened.map((o: { kind: string }) => o.kind)).toEqual(["url", "reveal"]);
  await expect(page.getByRole("button", { name: /AdvantageScope/ })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("library.png") });
});

test("the robot's log list says which logs are matches, selects them all at once and totals their size", async ({ page }, info) => {
  const repo = mkdtempSync(join(tmpdir(), "mayhem-match-logs-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  const robotLogs = join(repo, "robot-logs");
  mkdirSync(robotLogs);
  const names = ["FRC_20260314_152030.wpilog", "FRC_20260314_172030_CASD_Q12.wpilog", "akit_26-03-14_18-05-10_casd_e3.wpilog"];
  names.forEach((name, i) => writeFileSync(join(robotLogs, name), new Uint8Array(1000 * (i + 1))));
  const bridge = await desktop(page, repo);
  bridge.robot = { ...bridge.robot, logs: robotLogs };
  await page.goto("/");
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  await page.getByRole("button", { name: "Set up robot collection" }).click();
  await page.getByRole("button", { name: "List robot logs" }).click();

  const match = page.locator("label", { hasText: names[1] });
  await expect(match).toContainText("Qualification 12");
  await expect(match).toContainText("CASD");
  await expect(page.locator("label", { hasText: names[2] })).toContainText("Playoff 3");
  await expect(page.getByText(/^3 logs, /)).toBeVisible();

  // Every match log at once; the one chosen by hand stays chosen when they are cleared.
  await page.getByRole("checkbox", { name: names[0] }).check();
  await page.getByRole("button", { name: "Select match logs (2)" }).click();
  await expect(page.getByRole("button", { name: "Download selected (3)" })).toBeEnabled();
  await expect(page.getByText(/^3 logs, .* selected of 3 logs/)).toBeVisible();
  await page.screenshot({ path: info.outputPath("match-logs.png") });
  await page.getByRole("button", { name: "Clear match logs" }).click();
  await expect(page.getByText(/^1 log, .* selected of 3 logs/)).toBeVisible();
  await expect(page.getByRole("checkbox", { name: names[0] })).toBeChecked();
});
