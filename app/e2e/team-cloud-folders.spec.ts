import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { demoLog } from "../../scripts/make-demo-log.mjs";
import { desktop } from "./reviewBridge";

test.use({ storageState: { cookies: [], origins: [] } });

const SITE = "https://3256-apps.vercel.app";
const hash = (c: string) => c.repeat(64);
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
type TeamRow = { name: string; sha256: string; folder: string | null };

/** Signed in to the (fake) team website, whose library already has recordings in folders. */
async function signedIn(page: Page) {
  const repo = mkdtempSync(join(tmpdir(), "mayhem-folders-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  const bridge = await desktop(page, repo);
  bridge.teamAccount = { site: SITE, device: "Mayhem on this computer", name: "Sam Builder", email: "sam@example.com", team: "3256", method: "sign-in", token: "mhm_fake_sign_in" };
  const row = (c: string, name: string, folder: string | null, age: number) => ({ name, sha256: hash(c), size: 2048, uploaded: minutesAgo(age), device: "Pit laptop", folder, path: "" });
  bridge.team = [row("a", "Q1.wpilog", "Week 2/Quals", 1), row("b", "Q2.wpilog", null, 2), row("c", "P1.wpilog", null, 3), row("d", "Old.wpilog", "Week 10", 4)];
  return { repo, bridge };
}
const folderOf = (bridge: { team: TeamRow[] }, name: string) => bridge.team.find((l) => l.name === name)?.folder ?? null;

test("organizes the team cloud into folders: move, drag, rename, delete, and a refused change is undone", async ({ page }, info) => {
  page.on("pageerror", (error) => { throw error; });
  const { bridge } = await signedIn(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  const cloud = page.getByRole("region", { name: "Team cloud" });
  const header = (path: string) => cloud.getByRole("button", { name: new RegExp(`^${path}, \\d+ recordings?$`) });

  // Folders in name order (Week 2 before Week 10), a nested folder under its parent, unfiled last.
  await expect(header("Unfiled")).toBeVisible();
  const order = await cloud.locator(".mx-cloud-folder-toggle").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
  expect(order).toEqual(["Week 2, 1 recording", "Week 2/Quals, 1 recording", "Week 10, 1 recording", "Unfiled, 2 recordings"]);
  await page.screenshot({ path: info.outputPath("team-cloud-folders.png") });

  // Move to folder…: type a new one.
  await cloud.getByRole("button", { name: "Move P1.wpilog to a folder" }).click();
  const move = page.getByRole("dialog", { name: "Move P1.wpilog to a folder" });
  await move.getByRole("combobox", { name: "Folder name" }).fill(" Practice  day ");
  await page.screenshot({ path: info.outputPath("move-dialog.png") });
  await move.getByRole("button", { name: "Move", exact: true }).click();
  await expect(header("Practice day")).toBeVisible();
  await expect(page.getByText("Moved P1.wpilog to Practice day.")).toBeVisible();
  expect(folderOf(bridge, "P1.wpilog")).toBe("Practice day");

  // Drag a recording onto a folder.
  await cloud.locator(".mx-cloud-log", { hasText: "Q2" }).dragTo(header("Practice day"));
  await expect(cloud.getByRole("button", { name: "Practice day, 2 recordings" })).toBeVisible();
  await expect.poll(() => folderOf(bridge, "Q2.wpilog")).toBe("Practice day");
  await expect(header("Unfiled")).toHaveCount(0);

  // Right-click: remove from its folder.
  await cloud.locator(".mx-cloud-log", { hasText: "Q2" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Remove from folder" }).click();
  await expect(header("Unfiled")).toBeVisible();
  await expect.poll(() => folderOf(bridge, "Q2.wpilog")).toBeNull();

  // Close a folder: its recordings and the folders inside it hide; it stays closed after a reload.
  await header("Week 2").click();
  await expect(header("Week 2")).toHaveAttribute("aria-expanded", "false");
  await expect(header("Week 2/Quals")).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  await expect(header("Week 2")).toHaveAttribute("aria-expanded", "false");
  await header("Week 2").click();

  // Rename a folder: the folder inside it moves along.
  await cloud.getByRole("button", { name: "Folder actions for Week 2", exact: true }).click();
  await page.getByRole("menuitem", { name: "Rename folder…" }).click();
  const rename = page.getByRole("dialog", { name: "Rename Week 2" });
  await rename.getByRole("combobox", { name: "New folder name" }).fill("Champs");
  await rename.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(header("Champs/Quals")).toBeVisible();
  await expect.poll(() => folderOf(bridge, "Q1.wpilog")).toBe("Champs/Quals");

  // The website refuses: the move is undone, with its reason.
  bridge.teamFolderError = "Database offline";
  await cloud.locator(".mx-cloud-log", { hasText: "Old" }).dragTo(header("Practice day"));
  await expect(page.getByText("Couldn't move Old.wpilog: Database offline")).toBeVisible();
  await expect(header("Week 10")).toBeVisible();
  await expect(cloud.getByRole("button", { name: "Practice day, 1 recording" })).toBeVisible();
  expect(folderOf(bridge, "Old.wpilog")).toBe("Week 10");
  bridge.teamFolderError = undefined;

  // Delete a folder: its recordings become unfiled and stay in the cloud.
  await header("Practice day").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete folder…" }).click();
  await page.getByRole("dialog", { name: "Delete the folder Practice day?" }).getByRole("button", { name: "Delete folder" }).click();
  await expect(header("Practice day")).toHaveCount(0);
  await expect.poll(() => folderOf(bridge, "P1.wpilog")).toBeNull();
  expect(bridge.team).toHaveLength(4);
  await page.screenshot({ path: info.outputPath("team-cloud-after.png") });
});

test("uploads into the chosen team folder, and Studio's library groups by it", async ({ page }, info) => {
  page.on("pageerror", (error) => { throw error; });
  const { repo, bridge } = await signedIn(page);
  const robotLogs = join(repo, "robot-logs");
  mkdirSync(robotLogs);
  writeFileSync(join(robotLogs, "match_q12.wpilog"), demoLog());
  bridge.robot = { ...bridge.robot, logs: robotLogs };
  await page.goto("/");

  // Robot › Log collection › Team upload: the upload folder, tidied, with the team's folders offered.
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  await expect(page.getByRole("region", { name: "Team cloud" }).getByRole("button", { name: /^Week 10, / })).toBeVisible();
  await page.getByRole("button", { name: "Robot", exact: true }).click();
  await page.getByRole("button", { name: "Log collection" }).click();
  const folder = page.getByRole("combobox", { name: "Upload folder" });
  await folder.fill("x".repeat(81));
  await folder.press("Enter");
  await expect(page.getByText("Folder names can be at most 80 characters.")).toBeVisible();
  await folder.fill(" Week 3 / Practice ");
  await folder.press("Enter");
  await expect(folder).toHaveValue("Week 3/Practice");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("mayhem.log-transfer.v1") ?? "{}").uploadFolder)).toBe("Week 3/Practice");
  await page.screenshot({ path: info.outputPath("upload-folder.png") });

  // Collect a log and share it: it lands in that folder.
  await page.getByRole("button", { name: "List robot logs" }).click();
  await page.getByRole("checkbox", { name: /match_q12\.wpilog/ }).check();
  await page.getByRole("button", { name: "Download selected (1)" }).click();
  await expect(page.getByRole("status").filter({ hasText: "1 downloaded" })).toBeVisible();
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  await page.getByRole("button", { name: "Upload match_q12.wpilog to team cloud" }).click();
  await expect.poll(() => folderOf(bridge, "match_q12.wpilog")).toBe("Week 3/Practice");
  await page.getByRole("button", { name: "Refresh team cloud" }).click();
  await expect(page.getByRole("region", { name: "Team cloud" }).getByRole("button", { name: "Week 3/Practice, 1 recording" })).toBeVisible();

  // Studio's library groups the local copy under its team folder.
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  const library = page.getByRole("complementary", { name: "Library" });
  await expect(library.getByRole("button", { name: "Week 3/Practice, 1 log" })).toBeVisible();
  await expect(library.getByRole("button", { name: /^match_q12/ })).toBeVisible();
  await library.getByRole("button", { name: "Week 3/Practice, 1 log" }).click();
  await expect(library.getByRole("button", { name: /^match_q12/ })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("studio-library-folders.png") });
});
