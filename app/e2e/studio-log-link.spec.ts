import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { demoLog } from "../../scripts/make-demo-log.mjs";
import { desktop } from "./reviewBridge";

test.use({ storageState: { cookies: [], origins: [] } });

test("Copy link to this view asks to upload a library log first, uploads it, and copies its team-site link", async ({ page, context }) => {
  page.on("pageerror", (error) => {
    throw error;
  });
  const repo = mkdtempSync(join(tmpdir(), "mayhem-log-link-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  const robotLogs = join(repo, "robot-logs");
  mkdirSync(robotLogs);
  const bytes = demoLog();
  writeFileSync(join(robotLogs, "match_q12.wpilog"), bytes);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const bridge = await desktop(page, repo);
  bridge.robot = { ...bridge.robot, logs: robotLogs };
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");

  // Pull the log off the robot into the library.
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  await page.getByRole("button", { name: "Set up robot collection" }).click();
  await page.getByRole("button", { name: "List robot logs" }).click();
  await page.getByRole("checkbox", { name: /match_q12\.wpilog/ }).check();
  await page.getByRole("button", { name: "Download selected (1)" }).click();
  await expect(page.getByRole("status").filter({ hasText: "1 downloaded" })).toBeVisible();

  // Signed out: Studio says to sign in, since uploading needs it.
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  await page.getByRole("button", { name: "Open match_q12.wpilog in Studio" }).click();
  const current = page.getByRole("region", { name: "Current log" });
  await expect(current).toContainText("match_q12.wpilog");
  await current.getByRole("button", { name: "Copy link to this view" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Sign in with 3256 Tools on the Logs page" })).toBeVisible();

  // Signed in, only on this computer: Studio asks to upload it (and share the dashboard), then copies the link.
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  const cloud = page.getByRole("region", { name: "Team cloud" });
  await cloud.getByRole("button", { name: "Sign in with 3256 Tools" }).click();
  await expect(cloud.getByText("Team 3256 · Sam Builder")).toBeVisible();
  await page.getByRole("button", { name: "Open match_q12.wpilog in Studio" }).click();
  const asked: string[] = [];
  page.once("dialog", (d) => (asked.push(d.message()), d.accept()));
  await current.getByRole("button", { name: "Current log options" }).click();
  await page.getByRole("menuitem", { name: "Copy link to this view" }).click();
  await expect.poll(() => asked).toEqual([expect.stringMatching(/upload match_q12\.wpilog to the team\n• sync the dashboard “.+” to the cloud and share it with the team/)]);
  await expect.poll(() => bridge.team.map((l: { name: string }) => l.name)).toEqual(["match_q12.wpilog"]);
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(new RegExp(`^https://3256-apps\\.vercel\\.app/logs/studio\\?log=${sha}&dashboard=1$`));
  await expect.poll(() => bridge.dashboards?.map((d: { shared: boolean }) => d.shared)).toEqual([true]);
  await expect(page.getByRole("status").filter({ hasText: "Link copied" })).toBeVisible();
});
