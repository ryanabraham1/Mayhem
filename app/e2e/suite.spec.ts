import { expect, test } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
// Exercise the real worker/parser with a deterministic WPILOG, never mocked worker results.
// @ts-expect-error JavaScript fixture generator has no declaration file.
import { demoLog } from "../../scripts/make-demo-log.mjs";
import { matchLog } from "../tests/matchLog.ts";

test.beforeEach(async ({ page }) => {
  page.on("pageerror", error => { throw error; });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Competition robot", exact: true })).toBeVisible();
});

test("loads tools on demand and leaves the log reader asleep on Overview", async ({ page }) => {
  await page.waitForLoadState("networkidle");
  expect(page.workers()).toHaveLength(0);
  const scripts = () => page.evaluate(() => performance.getEntriesByType("resource").map((r) => new URL(r.name).pathname));
  expect((await scripts()).filter((p) => /\/(StudioPage|RobotSim|SettingsPage|AutosPage)-.*\.js$/.test(p))).toEqual([]);
  await page.getByRole("button", { name: "Autonomous", exact: true }).focus();
  await expect.poll(scripts).toContainEqual(expect.stringMatching(/\/AutosPage-.*\.js$/));
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Autonomous field editor")).toBeVisible();
});

test("authors an auto, previews it, exports it and reopens it in a new browser", async ({ page, browser }, info) => {
  await page.getByRole("button", { name: "Switch project" }).click();
  await page.getByLabel("New project name").fill("Practice robot");
  await page.getByRole("button", { name: "Create project", exact: true }).click();
  await page.getByRole("button", { name: "Autonomous", exact: true }).click();
  await page.getByRole("button", { name: "Create routine", exact: true }).click();
  const field = page.getByLabel("Autonomous field editor");
  await field.click({ position: { x: 220, y: 220 } });
  await expect(page.getByRole("button", { name: "1 Pose 1", exact: true })).toBeVisible();
  await page.getByLabel("State name").fill("Drive to pickup");
  await page.getByLabel("State name").press("Tab");
  await expect(page.getByRole("button", { name: "1 Drive to pickup", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Play simulation", exact: true }).click();
  await expect(page.getByText("Preview completed", { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Switch project" }).click();
  const downloadEvent = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export project", exact: true }).click();
  const download = await downloadEvent;
  const path = info.outputPath("authored.mayhem.json");
  await download.saveAs(path);
  const exported = JSON.parse(await readFile(path, "utf8"));
  expect(exported.name).toBe("Practice robot");
  expect(exported.routines.some((r: { nodes: { name: string }[] }) => r.nodes.some(n => n.name === "Drive to pickup"))).toBe(true);
  const routine = exported.routines.find((r: { nodes: { name: string }[] }) => r.nodes.some(n => n.name === "Drive to pickup"));
  await page.reload();
  await page.getByRole("button", { name: routine.name, exact: true }).click();
  await expect(page.getByRole("button", { name: "1 Drive to pickup", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Switch project" }).click();
  await page.getByRole("button", { name: /Competition robot.*1 routines/ }).click();
  await expect(page.getByRole("button", { name: "Collect & score", exact: true })).toBeVisible();
  const fresh = await browser.newContext();
  try {
    const reopened = await fresh.newPage();
    await reopened.goto("/");
    await reopened.getByLabel("Import project file").setInputFiles(path);
    await expect(reopened.getByRole("button", { name: "Switch project" })).toContainText("Practice robot");
    await reopened.getByRole("button", { name: "Autonomous", exact: true }).click();
    // Imported projects select the first routine; choose the newly authored one.
    await reopened.getByRole("button", { name: routine.name, exact: true }).click();
    await expect(reopened.getByRole("button", { name: "1 Drive to pickup", exact: true })).toBeVisible();
  } finally { await fresh.close(); }
});

test("imports WPILOG through its worker, persists it, and leaves signals and the field to Studio", async ({ page }) => {
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Bring in your first log" })).toBeVisible();
  await page.getByLabel("Import recording").first().setInputFiles({ name: "practice.wpilog", mimeType: "application/octet-stream", buffer: demoLog() });
  await expect(page.getByText(/Min battery/)).toContainText("V");
  // The report is the health check and the power analysis; graphs of any signal and the field replay are Studio's.
  await expect(page.getByRole("button", { name: "Health", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Power", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Signals", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Field", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /play/i })).toHaveCount(0);
  await page.getByRole("button", { name: "Signals and field in Studio" }).click();
  await expect(page.getByRole("region", { name: "Current log" })).toContainText("practice.wpilog");
  await page.reload();
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  const saved = page.getByRole("complementary", { name: "Recordings" }).getByRole("button", { name: /^practice / });
  await expect(saved).toBeVisible();
  await saved.click();
  await expect(page.getByText(/Min battery/)).toContainText("V");
});

test("analyzes a full match log far over the 2 million sample budget, thinned, with its sag and spike", async ({ page }) => {
  // 152 s, 481 signals at 50 Hz: about 4M samples, the size of a real match (the team site used to refuse it).
  test.setTimeout(120_000);
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  // Playwright passes files over 50 MB only by path.
  const file = test.info().outputPath("match.wpilog");
  await writeFile(file, new Uint8Array(matchLog(152, 481).buffer));
  await page.getByLabel("Import recording").first().setInputFiles(file);
  await expect(page.getByText("Min battery 6.80 V · peak draw 180 A")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/^152\.0 s · \d+ signals/)).toBeVisible();
  await expect(page.getByText(/sample limit|No partial analysis/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^100\.0–100\.0 s Lowest 6\.80 V at 180 A/ })).toBeVisible();
  await expect(page.getByText(/^Large recording: repeated values were collapsed and \d+ high-rate signals were thinned/)).toBeVisible();
  await page.getByRole("button", { name: "Power", exact: true }).click();
  await expect(page.getByText("Biggest current draws")).toBeVisible();
});

test("scrubbing a recording moves the clock and the battery graph's readout together", async ({ page }) => {
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  await page.getByLabel("Import recording").first().setInputFiles({ name: "practice.wpilog", mimeType: "application/octet-stream", buffer: demoLog() });
  const time = page.getByRole("slider", { name: "Recording time" });
  const clock = page.getByLabel("Time in the recording");
  await expect(clock).toHaveText("0.0s");
  // The graph's cursor and readout are at the same time, and follow a seek. The log is 12 s long.
  await page.getByRole("button", { name: "Power", exact: true }).click();
  const readout = page.locator(".mx-chart-readout");
  await expect(readout).toContainText("at 0.00 s");
  await time.focus();
  for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowRight");
  await expect(readout).toContainText("at 12.00 s");
  await page.keyboard.press("ArrowLeft");
  await expect(clock).toHaveText("11.0s");
  // The time strip scrubs while dragged, not only where it's pressed.
  const box = (await time.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.1, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, y, { steps: 5 });
  await expect.poll(async () => Number(await time.getAttribute("aria-valuenow"))).toBeCloseTo(6, 0);
  await page.mouse.move(box.x + box.width * 0.75, y, { steps: 5 });
  await expect.poll(async () => Number(await time.getAttribute("aria-valuenow"))).toBeCloseTo(9, 0);
  await page.mouse.up();
  await expect(clock).toHaveText(/^(8\.[5-9]|9\.[0-4])s$/);
  await expect(readout).toContainText(/at (8\.[5-9]|9\.[0-4])\d s/);
});

test("replays a log on a state machine, following the state it recorded", async ({ page }) => {
  await page.getByRole("button", { name: "State machines", exact: true }).click();
  await page.getByRole("button", { name: /Intake state machine/ }).click();
  const file = page.locator("label", { hasText: "Replay a log" }).locator("input");
  // A file that isn't a log says why, and the reader still works after it.
  await file.setInputFiles({ name: "broken.wpilog", mimeType: "application/octet-stream", buffer: Buffer.from("not a log") });
  await expect(page.getByText("This file is not a WPILOG recording.")).toBeVisible();
  await file.setInputFiles({ name: "practice.wpilog", mimeType: "application/octet-stream", buffer: demoLog() });
  const status = page.locator(".mx-dock-bar.is-standalone .mx-dock-status");
  const time = page.getByLabel("State recording time");
  for (const [at, state] of [["1", "Idle"], ["5", "Acquiring"], ["9", "Holding"]]) {
    await time.fill(at);
    await expect(status).toHaveText(`State: ${state}`);
    await expect(page.locator(".mx-state.is-active")).toContainText(state);
  }
});

test("simulates state inputs and keeps offline setup across all pages and themes", async ({ page }) => {
  await page.getByRole("button", { name: "State machines", exact: true }).click();
  await page.getByRole("button", { name: /Intake state machine/ }).click();
  await expect(page.locator(".mx-state.is-active")).toContainText("Idle");
  await page.getByRole("switch", { name: "Intake requested" }).click();
  await expect(page.locator(".mx-state.is-active")).toContainText("Acquiring");
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(page.locator(".mx-state.is-active")).toContainText("Idle");
  await page.getByRole("button", { name: "Robot", exact: true }).click();
  await page.getByRole("button", { name: "Connection", exact: true }).click();
  await page.getByLabel("Team number").fill("254");
  await expect(page.getByText(/roborio-254-frc.local/).first()).toBeVisible();
  for (const theme of ["dark", "light"] as const) {
    await page.getByRole("button", { name: `Switch to ${theme} mode` }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    for (const name of ["Overview", "Autonomous", "State machines", "Logs", "Robot", "Changes", "Settings"]) {
      await page.getByRole("button", { name, exact: true }).click();
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    }
  }
  await page.reload();
  await page.getByRole("button", { name: "Robot", exact: true }).click();
  await expect(page.getByLabel("Team number")).toHaveValue("254");
});

test("opens a preview from Overview and keeps navigation accessible in compact mode", async ({ page }) => {
  const toggle = page.getByRole("button", { name: "Toggle navigation" });
  const go = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await go("Studio");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.click();
  await go("Overview");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Preview Collect & score", exact: true }).click();
  await expect(page.getByRole("button", { name: "Pause simulation" })).toBeVisible();
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  await page.getByRole("button", { name: "Hide library" }).click();
  const library = page.getByRole("complementary", { name: "Recordings" });
  await expect(library).toBeHidden();
  await page.getByRole("button", { name: "Show library" }).click();
  await expect(library).toBeVisible();
});

test("keeps editor controls clear of the inspector on a small laptop", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.getByRole("button", { name: "Autonomous", exact: true }).click();
  const inspector = await page.getByRole("complementary", { name: "Inspector", exact: true }).boundingBox();
  const field = await page.getByLabel("Autonomous field editor").boundingBox();
  expect(field!.x + field!.width).toBeLessThanOrEqual(inspector!.x);
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  await expect(page.getByText("Drag along the route")).toBeVisible();
});

test("theme picker: preview cards, preset and custom colors tint the app and persist", async ({ page }) => {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const colors = page.getByRole("group", { name: "Theme color" });
  const modes = page.getByRole("group", { name: "Theme", exact: true });
  const css = (name: string) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
  const color = () => page.locator(".mx-brand-mark").evaluate((el) => getComputedStyle(el).backgroundColor);
  await expect(colors.getByRole("button", { name: "Purple" })).toHaveAttribute("aria-pressed", "true");
  await expect(modes.getByRole("button")).toHaveText(["Light", "Dark", "System"]);
  await expect(colors.getByRole("button")).toHaveText(["Purple", "Blue", "Teal", "Rose", "Neutral", "Custom"]);
  const initial = await color();
  expect(initial).toBe("rgb(106, 61, 240)");
  for (const name of ["Blue", "Rose", "Teal", "Neutral"]) {
    await colors.getByRole("button", { name }).click();
    await expect.poll(color).not.toBe(initial);
  }
  // Neutral leaves the surfaces gray; a preset tints them toward its color. Canvases and three.js read these, so they are plain hex.
  await expect.poll(() => css("--mx-surface-2")).toBe("#f7f7f9");
  await colors.getByRole("button", { name: "Rose" }).click();
  await expect.poll(() => css("--mx-surface-2")).toMatch(/^#[0-9a-f]{6}$/);
  await expect.poll(() => css("--mx-surface-2")).not.toBe("#f7f7f9");

  // Custom is a background and an accent for each mode, like T3 Code's theme editor; the rest is derived.
  await expect(page.getByLabel("Background", { exact: true })).toHaveCount(0);
  await colors.getByRole("button", { name: "Custom" }).click();
  await page.getByLabel("Background", { exact: true }).fill("#fbf7f4");
  await page.getByLabel("Accent", { exact: true }).fill("#22aa44");
  await expect.poll(color).toBe("rgb(34, 170, 68)");
  await expect.poll(() => css("--mx-surface")).toBe("#fbf7f4");
  await expect.poll(() => css("--mx-ink")).toMatch(/^#[0-9a-f]{6}$/);
  // A light accent gets dark text on it instead of white.
  await page.getByLabel("Accent hex").fill("#ffee88");
  await expect.poll(() => css("--mx-on-accent")).not.toBe("#ffffff");
  await page.getByLabel("Accent hex").fill("#22aa44");
  await page.getByRole("button", { name: "Dark colors" }).click();
  await page.getByLabel("Background", { exact: true }).fill("#101820");
  await page.getByLabel("Accent", { exact: true }).fill("#ff8844");
  await modes.getByRole("button", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect.poll(() => css("--mx-surface")).toMatch(/^#[0-9a-f]{6}$/);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(colors.getByRole("button", { name: "Custom" })).toHaveAttribute("aria-pressed", "true");
  await expect(modes.getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => css("--mx-color")).toBe("#ff8844");
  await expect.poll(() => css("--mx-surface")).toBe("#101820");
  await expect(page.getByLabel("Accent", { exact: true })).toHaveValue("#ff8844");
  await colors.getByRole("button", { name: "Purple" }).click();
  await modes.getByRole("button", { name: "Light" }).click();
  await expect.poll(color).toBe(initial);
  // Leaving Custom drops its derived text colors, so the preset's own ones show again.
  await expect.poll(() => css("--mx-ink")).toBe("#191d26");
});

test("types a negative decimal into a branch's condition, key by key", async ({ page }) => {
  await page.getByRole("button", { name: "Robot", exact: true }).click();
  await page.getByRole("button", { name: "Specs & limits", exact: true }).click();
  await page.getByLabel("New signal key").fill("arm.angle");
  await page.getByLabel("New signal type").selectOption("number");
  await page.getByRole("button", { name: "Add input", exact: true }).click();
  await page.getByRole("button", { name: "Autonomous", exact: true }).click();
  await page.getByRole("button", { name: "2 Confirm possession", exact: true }).click();
  await page.getByLabel("Inspector", { exact: true }).getByText("pieceDetected").click();
  await page.getByLabel("Condition signal").selectOption("arm.angle");
  const value = page.getByLabel("Comparison value");
  await value.click();
  await value.press("ControlOrMeta+a");
  await value.pressSequentially("-2.5");
  await expect(value).toHaveValue("-2.5");
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("mayhem.suite.project.v1")!).routines[0].transitions[1].condition.value);
  expect(await saved()).toBe(-2.5);
  // An emptied box keeps the last number, and shows it again when left.
  await value.fill("");
  await value.blur();
  await expect(value).toHaveValue("-2.5");
  expect(await saved()).toBe(-2.5);
});
