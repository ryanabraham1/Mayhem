import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desktop } from "./reviewBridge";

test.use({ storageState: { cookies: [], origins: [] } });

test("signs in with 3256 Tools through the browser, shows who is signed in, and signs out", async ({ page }, info) => {
  page.on("pageerror", (error) => { throw error; });
  const repo = mkdtempSync(join(tmpdir(), "mayhem-sign-in-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  const bridge = await desktop(page, repo);
  await page.goto("/");
  await page.getByRole("button", { name: "Logs", exact: true }).click();

  // Not signed in: the team cloud offers the team website's sign-in, not a token to paste.
  const cloud = page.getByRole("region", { name: "Team cloud" });
  await expect(cloud.getByText("Sign in with your team account to see and share team recordings.")).toBeVisible();
  await expect(page.getByText(/device token/i)).toHaveCount(0);

  // A sign-in waits for the browser until it is cancelled.
  bridge.teamSignIn = "wait";
  await cloud.getByRole("button", { name: "Sign in with 3256 Tools" }).click();
  await expect(cloud.getByRole("status")).toHaveText(/Finish signing in in your browser/);
  await expect.poll(() => bridge.opened.length).toBe(1);
  const opened = new URL(bridge.opened[0].target);
  expect(opened.pathname).toBe("/connect/mayhem");
  expect(opened.searchParams.get("code_challenge_method")).toBe("S256");
  expect(opened.searchParams.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  await cloud.getByRole("button", { name: "Cancel" }).click();
  await expect(cloud.getByRole("button", { name: "Sign in with 3256 Tools" })).toBeVisible();
  expect(bridge.teamAccount).toBeNull();

  // Approved on the website: Mayhem is signed in, without ever seeing the token.
  bridge.teamSignIn = "approve";
  await cloud.getByRole("button", { name: "Sign in with 3256 Tools" }).click();
  await expect(cloud.getByText("Team 3256 · Sam Builder")).toBeVisible();
  await expect(page.getByText("Signed in to team 3256 as Sam Builder.")).toBeVisible();
  expect(bridge.teamAccount.token).toBe("mhm_fake_sign_in");
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("mhm_");
  await expect(cloud.getByText("No recordings in the team cloud yet.")).toBeVisible();
  await page.screenshot({ path: info.outputPath("team-cloud-signed-in.png") });

  // Robot › Team upload: who this computer is, how much detail uploads keep, and the size limit.
  await page.getByRole("button", { name: "Robot", exact: true }).click();
  await page.getByRole("button", { name: "Log collection" }).click();
  await expect(page.getByText("Signed in to team 3256 as Sam Builder", { exact: true })).toBeVisible();
  await expect(page.getByText(/listed as “Mayhem on this computer” in the team site/)).toBeVisible();
  const detail = page.getByRole("group", { name: "Upload detail" });
  await expect(detail.getByRole("button", { name: "Standard" })).toHaveAttribute("aria-pressed", "true");
  await detail.getByRole("button", { name: "Light" }).click();
  await expect(page.getByText(/big arrays \(game pieces, vision\) to 10 Hz/)).toBeVisible();
  await expect(page.getByLabel("Largest upload")).toHaveValue("50");
  await page.screenshot({ path: info.outputPath("team-upload-signed-in.png") });
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in with 3256 Tools" })).toBeVisible();
  expect(bridge.teamAccount).toBeNull();

  // Robots and CI can still use a device token, from the advanced option.
  await page.getByText("Use a device token instead (robots, CI)").click();
  await page.getByLabel("Device token").fill("mhm_robot_token");
  await page.getByRole("button", { name: "Use token" }).click();
  await expect(page.getByText("Signed in to team 3256 with a device token")).toBeVisible();
  expect(bridge.teamAccount).toMatchObject({ method: "token", token: "mhm_robot_token" });
});
