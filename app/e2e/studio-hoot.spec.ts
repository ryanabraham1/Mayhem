import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bridgeState, createBridge, installBridge } from "../../scripts/desktop-bridge.mjs";

/** A Hoot log as the fake owlet reads it: the compliancy byte at offset 70, and the fake's markers after. */
function hoot(name: string, marker = "", compliancy = 19) {
  const buffer = Buffer.alloc(256);
  buffer[70] = compliancy;
  buffer.write(marker, 128);
  return { name, mimeType: "application/octet-stream", buffer };
}

async function desktopStudio(page: Page) {
  const repo = mkdtempSync(join(tmpdir(), "hoot-repo-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  const state = bridgeState(repo, mkdtempSync(join(tmpdir(), "hoot-data-")));
  await installBridge(page, createBridge(state));
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  return state;
}

test("opens a CTRE Hoot log through owlet once CTRE's license is accepted, and says when devices aren't Pro", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const state = await desktopStudio(page);
  const license = page.getByRole("dialog", { name: "CTRE license agreement" });

  // Declining CTRE's license leaves the log closed, says why, and downloads nothing.
  await page.getByLabel("Open log file").setInputFiles(hoot("sim.hoot"));
  await expect(license).toBeVisible();
  await expect(license.getByRole("button", { name: "Continue" })).toBeDisabled();
  await license.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Hoot log files cannot be decoded without agreeing to CTRE's end user license agreement.")).toBeVisible();
  expect(state.hoot.downloads).toEqual([]);
  expect(state.hoot.licenseAccepted).toBe(false);

  // The license links to CTRE's text.
  await page.getByLabel("Open log file").setInputFiles(hoot("sim.hoot"));
  await license.getByRole("button", { name: "View license" }).click();
  await expect.poll(() => state.opened.map((o: { target: string }) => o.target)).toContain("https://raw.githubusercontent.com/CrossTheRoadElec/Phoenix-Releases/refs/heads/master/CTRE_LICENSE.txt");

  // Agreeing downloads the owlet build for the log's version and opens the converted log.
  await license.getByLabel("I agree to CTRE's end user license agreement").check();
  await license.getByRole("button", { name: "Continue" }).click();
  await expect(license).toBeHidden();
  expect(state.hoot.licenseAccepted).toBe(true);
  await expect(page.getByRole("complementary", { name: "Signals" }).getByRole("status").filter({ hasText: "sim.hoot" })).toBeVisible();
  await page.getByLabel("Search signals").fill("Yaw");
  await expect(page.getByRole("treeitem", { name: /Yaw/ })).toBeVisible();
  await page.getByLabel("Search signals").fill("");
  expect(state.hoot.downloads).toEqual(["owlet-26.3.0-C19"]);
  await expect(page.getByRole("status", { name: "Limited signals" })).toBeHidden();

  // A log with non-Pro devices: the license isn't asked again, owlet isn't downloaded again, and a notice says signals are limited.
  await page.getByLabel("Open log file").setInputFiles(hoot("practice.hoot", "NONPRO"));
  const notice = page.getByRole("status", { name: "Limited signals" });
  await expect(notice).toContainText("This Hoot log has non-Pro devices, so some signals are limited");
  await expect(license).toBeHidden();
  expect(state.hoot.downloads).toEqual(["owlet-26.3.0-C19"]);
  await page.screenshot({ path: test.info().outputPath("hoot-non-pro.png") });

  // "Don't show again" is remembered for the next non-Pro log.
  await notice.getByRole("button", { name: "Don't show again" }).click();
  await expect(notice).toBeHidden();
  await page.getByLabel("Open log file").setInputFiles(hoot("qual.hoot", "NONPRO"));
  await expect(page.getByRole("complementary", { name: "Signals" }).getByRole("status").filter({ hasText: "qual.hoot" })).toBeVisible();
  await expect(notice).toBeHidden();

  // If part of owlet's output can't be read, the rest opens and Studio says what's missing.
  await page.getByLabel("Open log file").setInputFiles(hoot("damaged.hoot", "DAMAGED"));
  await expect(page.getByRole("status", { name: "Part of the log unreadable" })).toContainText("193 KB of what CTRE's converter wrote for this Hoot log couldn't be read");

  // A log from before Phoenix 2024 is refused with owlet's reason.
  await page.getByLabel("Open log file").setInputFiles(hoot("old.hoot", "", 5));
  await expect(page.getByText(/too old to be decoded.*Phoenix 2024 or later/)).toBeVisible();
  expect(state.hoot.conversions).toHaveLength(4);
  expect(errors).toEqual([]);
});
