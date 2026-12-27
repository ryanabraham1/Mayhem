import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bridgeState, createBridge, installBridge } from "../../scripts/desktop-bridge.mjs";
import { startFakeNT4 } from "../../scripts/fake-nt4.mjs";
import { studioMatchLog } from "./studioMatchLog";

// AdvantageScope's navigation in Studio: the timeline (zoom to enabled, selections, scroll zoom, looping),
// keyboard shortcuts, dashboard tabs, pop-out windows, the video pane, and the swerve, points and metadata views.

const MATCH_VIDEO = join(import.meta.dirname, "../tests/fixtures/match-video.webm");
const pane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const timeline = (page: Page) => page.getByLabel("Timeline", { exact: true });
const cursor = (page: Page) => timeline(page).getByRole("button", { name: /^Time / });
/** The timeline's Zoom menu: Selection, Robot enabled or Whole log. */
async function zoomTo(page: Page, to: "Selection" | "Robot enabled" | "Whole log") {
  await page.getByRole("button", { name: "Zoom", exact: true }).click();
  await page.getByRole("menuitem", { name: to }).click();
}

async function openStudio(page: Page, errors: string[]) {
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByLabel("Open log file").setInputFiles({ name: "q12.wpilog", mimeType: "application/octet-stream", buffer: studioMatchLog() });
  await page.getByRole("button", { name: "Build from this log" }).click();
  await expect(pane(page, "Line graph")).toBeVisible();
}

async function desktopStudio(page: Page, errors: string[]) {
  const repo = mkdtempSync(join(tmpdir(), "nav-repo-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  const state = bridgeState(repo, mkdtempSync(join(tmpdir(), "nav-data-")));
  await installBridge(page, createBridge(state));
  await openStudio(page, errors);
  return state;
}

test("timeline: dragging inside the zoomed range scrubs the cursor, and dragging its edge resizes the range", async ({ page }) => {
  const errors: string[] = [];
  await openStudio(page, errors);
  const strip = page.getByLabel(/^Log timeline/);
  await zoomTo(page, "Robot enabled");
  await expect(page.getByLabel("Log timeline, showing 3.00s to 29.00s")).toBeVisible();
  const box = (await strip.boundingBox())!;
  const at = (s: number) => box.x + (s / 30) * box.width;
  const y = box.y + box.height / 2;
  // Inside the range: the cursor follows the drag, the range stays.
  await page.mouse.move(at(10), y);
  await page.mouse.down();
  await page.mouse.move(at(15), y, { steps: 6 });
  await expect(cursor(page)).toContainText(/1[45]\.\d\ds/);
  await page.mouse.move(at(20), y, { steps: 6 });
  await page.mouse.up();
  await expect(cursor(page)).toContainText(/(19|20)\.\d\ds/);
  await expect(page.getByLabel("Log timeline, showing 3.00s to 29.00s")).toBeVisible();
  // The range's right edge: dragged in, the range narrows.
  await page.mouse.move(at(29), y);
  await page.mouse.down();
  await page.mouse.move(at(24), y, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByLabel(/^Log timeline, showing 3\.00s to 2[34]\.\d\ds$/)).toBeVisible();
  expect(errors).toEqual([]);
});

test("timeline: zoom to enabled, select and zoom, scroll to zoom, loop playback, and the shortcuts help", async ({ page }) => {
  const errors: string[] = [];
  await openStudio(page, errors);
  const strip = page.getByLabel(/^Log timeline/);

  // Zoom to when the robot was enabled (first enable to last disable), from the Zoom menu and by Ctrl+\.
  await zoomTo(page, "Robot enabled");
  await expect(page.getByLabel("Log timeline, showing 3.00s to 29.00s")).toBeVisible();
  await page.keyboard.press("0");
  await expect(page.getByLabel("Log timeline", { exact: true })).toBeVisible();
  await page.keyboard.press("Control+Backslash");
  await expect(page.getByLabel("Log timeline, showing 3.00s to 29.00s")).toBeVisible();
  await page.keyboard.press("0");

  // Shift+drag selects a span; double-clicking it zooms to it.
  const box = (await strip.boundingBox())!;
  const at = (s: number) => box.x + (s / 30) * box.width;
  const y = box.y + box.height / 2;
  await page.getByRole("button", { name: "Zoom", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Selection" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.keyboard.down("Shift");
  await page.mouse.move(at(6), y);
  await page.mouse.down();
  await page.mouse.move(at(9), y, { steps: 5 });
  await page.mouse.move(at(12), y, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await page.getByRole("button", { name: "Zoom", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Selection" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await page.mouse.dblclick(at(9), y);
  await expect(page.getByLabel(/^Log timeline, showing 6\.\d\ds to 1[12]\.\d\ds$/)).toBeVisible();

  // Scrolling over the strip zooms around the pointer; scrolling sideways pans.
  await page.keyboard.press("0");
  await page.mouse.move(at(15), y);
  await page.mouse.wheel(0, -300);
  await expect(page.getByLabel(/^Log timeline, showing /)).toBeVisible();
  const zoomed = (await strip.getAttribute("aria-label"))!;
  await page.mouse.wheel(200, 0);
  await expect(strip).not.toHaveAttribute("aria-label", zoomed);

  // Looping: playback wraps within the selection (R toggles it).
  await page.keyboard.press("Escape");
  await page.keyboard.press("0");
  await page.keyboard.down("Shift");
  await page.mouse.move(at(10), y);
  await page.mouse.down();
  await page.mouse.move(at(12), y, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await page.keyboard.press("r");
  await expect(page.getByRole("button", { name: "Loop playback" })).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("Playback speed").selectOption("8");
  await page.mouse.click(at(10.2), y);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.waitForTimeout(1200);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  const shown = Number((await cursor(page).innerText()).match(/([\d.]+)s/)![1]);
  expect(shown).toBeGreaterThanOrEqual(9.9);
  expect(shown).toBeLessThanOrEqual(12.1);

  // ? lists the shortcuts; the palette shows each one's keys.
  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help).toContainText("Zoom to when the robot was enabled");
  await expect(help).toContainText("Pop the focused pane (or dashboard) out into a window");
  await expect(help).toContainText("Lock / unlock the video to the log");
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog", { name: "Command palette" }).getByLabel("Command").fill("loop playback");
  await expect(page.getByRole("option", { name: /Loop playback/ }).first()).toContainText("R");
  await page.keyboard.press("Escape");
  expect(errors).toEqual([]);
});

test("dashboard tabs: drag to reorder, Ctrl+] / Ctrl+[ move, Ctrl+→ switches", async ({ page }) => {
  const errors: string[] = [];
  await openStudio(page, errors);
  for (const name of ["Shooter", "Vision"]) {
    await page.getByRole("button", { name: "New dashboard" }).click();
    await page.getByRole("menuitem", { name: "Empty dashboard" }).click();
    await page.getByLabel("Dashboard name").fill(name);
    await page.keyboard.press("Enter");
  }
  const tabs = page.getByRole("tablist", { name: "Dashboards" }).getByRole("tab");
  const names = async () => (await tabs.allInnerTexts()).map((t) => t.trim());
  await expect.poll(names).toEqual(["Main", "Shooter", "Vision"]);

  await page.getByRole("tab", { name: /^Vision/ }).dragTo(page.getByRole("tab", { name: /^Main/ }), { targetPosition: { x: 4, y: 10 } });
  await expect.poll(names).toEqual(["Vision", "Main", "Shooter"]);

  await page.getByRole("tab", { name: /^Vision/ }).click();
  await page.keyboard.press("Control+BracketRight");
  await expect.poll(names).toEqual(["Main", "Vision", "Shooter"]);
  await page.keyboard.press("Control+ArrowRight");
  await expect(page.getByRole("tab", { name: /^Shooter/ })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+BracketLeft");
  await expect.poll(names).toEqual(["Main", "Shooter", "Vision"]);
  expect(errors).toEqual([]);
});

test("pop-out: a pane opens in its own window that follows the main window's cursor, and leads it back", async ({ page, context }) => {
  const errors: string[] = [];
  await openStudio(page, errors);
  await pane(page, "Line graph").getByRole("button", { name: "Line graph options" }).click();
  const [popup] = await Promise.all([context.waitForEvent("page"), page.getByRole("menuitem", { name: "Pop out into a window" }).click()]);
  popup.on("pageerror", (e) => errors.push(`popup: ${e.message}`));
  await expect(popup.getByRole("region", { name: "Line graph", exact: true })).toBeVisible();
  await expect(popup.getByText("q12.wpilog")).toBeVisible();
  // Only that pane: the field stays in the main window.
  await expect(popup.getByRole("region", { name: "2D field", exact: true })).toHaveCount(0);

  // The main window's cursor and zoom show in the pop-out…
  await page.keyboard.press("End");
  await expect(popup.getByLabel("Timeline", { exact: true }).getByRole("button", { name: /^Time / })).toContainText("30.00s");
  await zoomTo(page, "Robot enabled");
  await expect(popup.getByLabel("Log timeline, showing 3.00s to 29.00s")).toBeVisible();
  // …and moving the cursor in the pop-out moves the main window's.
  await popup.keyboard.press("Home");
  await expect(cursor(page)).toContainText("0.00s");

  // The toolbar button (Ctrl+Shift+T) pops out the focused pane too.
  const [second] = await Promise.all([context.waitForEvent("page"), page.getByRole("button", { name: "Pop out into a window" }).click()]);
  await expect(second.getByRole("region", { name: "Line graph", exact: true })).toBeVisible();
  await popup.close();
  await second.close();
  expect(errors).toEqual([]);
});

test("pop-out: keeps showing what was recorded after disconnecting from the robot, and when opened after that", async ({ page, context }) => {
  const robot = await startFakeNT4({ port: 0 });
  try {
    await page.goto("/");
    await page.getByRole("button", { name: "Studio", exact: true }).click();
    await page.getByRole("textbox", { name: "Robot address" }).fill(`localhost:${robot.port}`);
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(page.getByText(/^Streaming from 127\.0\.0\.1/)).toBeVisible();
    await page.getByRole("button", { name: "Add view" }).click();
    await page.getByRole("menu").getByRole("menuitem", { name: /^Table/ }).click();
    const popOut = async () => {
      await pane(page, "Table").getByRole("button", { name: "Table options" }).click();
      const [popup] = await Promise.all([context.waitForEvent("page"), page.getByRole("menuitem", { name: "Pop out into a window" }).click()]);
      return popup;
    };
    const popup = await popOut();
    await expect(cursor(popup)).toBeVisible();
    await expect.poll(() => robot.receivers("/AdvantageKit/SystemStats/BatteryVoltage")).toBe(2);
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    // Both windows let go of the robot and show the same recording.
    await expect.poll(() => robot.receivers("/AdvantageKit/SystemStats/BatteryVoltage")).toBe(0);
    await page.keyboard.press("End");
    const end = await cursor(page).textContent();
    await expect(cursor(popup)).toHaveText(end!);
    const later = await popOut();
    await expect(cursor(later)).toHaveText(end!);
  } finally {
    await robot.close();
  }
});

test("video: a match video lines up from its score overlay, moves on its own until locked, and downloads from YouTube and The Blue Alliance", async ({ page }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  const state = await desktopStudio(page, errors);
  await page.keyboard.press("Alt+v");
  const video = pane(page, "Video");
  await expect(video).toContainText("Add a match video");

  // A local file: the timer on the overlay goes 0:04 → 0:03 at 15 s, so auto ends 18 s into the video, as it
  // does 18 s into the log: the video locks with no offset.
  await video.getByLabel("Video file").setInputFiles(MATCH_VIDEO);
  await expect(video.getByRole("status")).toContainText("auto ends at 18.00s in the video", { timeout: 40_000 });
  await expect(video.getByRole("button", { name: "Unlock video from the log" })).toHaveAttribute("aria-pressed", "true");
  await expect(video.getByLabel("Video offset in seconds")).toHaveValue("0");

  // Locked, it follows the log's cursor.
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(video.getByLabel("Video time")).toContainText("10.00s");
  await expect(video.getByRole("button", { name: "Next frame" })).toBeDisabled();

  // Unlocked, it moves on its own: frames, 5 s, the scrubber, and its keys while the pane is focused.
  await video.getByRole("button", { name: "Unlock video from the log" }).click();
  await video.getByRole("button", { name: "Next frame" }).click();
  await video.getByRole("button", { name: "Next frame" }).click();
  await expect(video.getByLabel("Video time")).toContainText("10.08s");
  await video.getByRole("button", { name: "Video forward 5 seconds" }).click();
  await expect(video.getByLabel("Video time")).toContainText("15.08s");
  await page.keyboard.press(",");
  await expect(video.getByLabel("Video time")).toContainText("10.08s");
  await page.keyboard.press("ArrowLeft");
  await expect(video.getByLabel("Video time")).toContainText("10.05s");
  await expect(cursor(page)).toContainText("10.00s"); // the log stayed put
  // ↑ locks: the frame on screen is the cursor's moment.
  await page.keyboard.press("ArrowUp");
  await expect(video.getByRole("button", { name: "Unlock video from the log" })).toBeVisible();
  await expect(video.getByLabel("Video offset in seconds")).toHaveValue("0.05");

  // YouTube, through the desktop app's yt-dlp.
  await video.getByRole("button", { name: "Change video" }).click();
  await page.getByRole("menuitem", { name: "YouTube link…" }).click();
  state.video.titles = { RLInhqDpIXI: "Qualification 12 - 2025 Great Northern" };
  await video.getByLabel("YouTube link").fill("https://www.youtube.com/watch?v=RLInhqDpIXI");
  await video.getByRole("button", { name: "Download" }).click();
  await expect(video.getByText("Qualification 12 - 2025 Great Northern")).toBeVisible();
  await expect(video.getByRole("status")).toContainText("auto ends at 18.00s in the video", { timeout: 40_000 });
  expect(state.video.downloads).toEqual(["https://www.youtube.com/watch?v=RLInhqDpIXI"]);

  // The Blue Alliance: needs a key, finds this log's match (2025 MNDU Q12) and offers its videos.
  state.tba.key = "tba-key-123";
  state.tba.responses = {
    "events/2025": [{ key: "2025mnmi", first_event_code: "MNMI" }, { key: "2025mndu", first_event_code: "MNDU" }],
    "match/2025mndu_qm12": { videos: [{ type: "youtube", key: "hsapO3lE2O8" }, { type: "youtube", key: "pJjdRO_7KsU" }] },
  };
  state.video.titles = { hsapO3lE2O8: "Q12 overhead", pJjdRO_7KsU: "Q12 field cam" };
  await video.getByRole("button", { name: "Change video" }).click();
  await page.getByRole("menuitem", { name: "The Blue Alliance" }).click();
  await expect(video.getByRole("status")).toContainText("Add your TBA API key");
  await video.getByLabel("TBA API key").fill("tba-key-123");
  await video.getByRole("button", { name: "Save key" }).click();
  // The key is a Studio preference (kept with the others), not a key of its own.
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("mayhem.studio.prefs.v1") ?? "{}").tbaKey)).toBe("tba-key-123");
  await video.getByRole("button", { name: "Change video" }).click();
  await page.getByRole("menuitem", { name: "The Blue Alliance" }).click();
  await page.getByRole("menuitem", { name: "Q12 field cam" }).click();
  await expect(video.getByText("Q12 field cam")).toBeVisible();
  await expect(video.getByRole("status")).toContainText("auto ends at 18.00s in the video", { timeout: 40_000 });
  expect(state.tba.requests).toEqual(["events/2025", "match/2025mndu_qm12"]);
  expect(state.video.downloads.at(-1)).toBe("https://www.youtube.com/watch?v=pJjdRO_7KsU");
  expect(errors).toEqual([]);
});

test("video in the web build: local files work, and downloads say they need the desktop app", async ({ page }) => {
  const errors: string[] = [];
  await openStudio(page, errors);
  await page.keyboard.press("Alt+v");
  const video = pane(page, "Video");
  await expect(video).toContainText("YouTube and The Blue Alliance downloads need the Mayhem desktop app.");
  await video.getByRole("button", { name: "YouTube link" }).click();
  await expect(video.getByRole("status")).toContainText("needs the Mayhem desktop app");
  await video.getByLabel("Video file").setInputFiles(MATCH_VIDEO);
  await expect(video.getByRole("status")).toContainText("auto ends at 18.00s in the video", { timeout: 40_000 });
  expect(errors).toEqual([]);
});

test("swerve, points and metadata take AdvantageScope's options", async ({ page }) => {
  const errors: string[] = [];
  await openStudio(page, errors);

  // Swerve: max speed, frame size, rotation, and which module sits at each corner.
  // Max speed and the frame size are set once, behind Setup; rotation stays in the tools row.
  const swerve = pane(page, "Swerve");
  const setup = swerve.getByRole("button", { name: "Setup" });
  await expect(swerve.getByLabel("Max speed")).toHaveCount(0);
  await setup.click();
  await expect(swerve.getByLabel("Max speed")).toHaveValue("4.5");
  await swerve.getByLabel("Max speed").fill("3");
  await swerve.getByLabel("Frame width (side to side)").fill("0.4");
  await swerve.getByLabel("Frame width (side to side)").press("Enter");
  await swerve.getByRole("button", { name: "Rotate view clockwise" }).click();
  await expect(swerve.getByLabel("Front points right")).toBeVisible();
  await expect(swerve.getByLabel("Max speed")).toHaveCount(0);
  await setup.click();
  await expect(swerve.getByLabel("Max speed")).toHaveValue("3");
  await expect(swerve.getByLabel("Frame width (side to side)")).toHaveValue("0.4");
  await page.keyboard.press("Escape");
  await expect(setup).toHaveAttribute("aria-expanded", "false");
  await expect(setup).toHaveAttribute("title", "Setup: 3 m/s · 0.65 × 0.4 m");
  await swerve.getByRole("button", { name: "Hide SwerveStates/Measured" }).click({ button: "right" });
  await page.getByRole("menuitemcheckbox", { name: "Modules FL=1 FR=0 BL=3 BR=2" }).click();
  await swerve.getByRole("button", { name: "Hide SwerveStates/Measured" }).click({ button: "right" });
  await expect(page.getByRole("menuitemcheckbox", { name: "Modules FL=1 FR=0 BL=3 BR=2" })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");

  // Points: a camera's corners on its 960×720 image, markers per signal, orientation and origin.
  await page.keyboard.press("Alt+p");
  const points = pane(page, "Points");
  await page.getByLabel("Search signals").fill("Corners");
  await page.getByRole("treeitem", { name: /Corners/ }).dragTo(points);
  await expect(points.getByRole("button", { name: "Hide Camera0/Corners" })).toBeVisible();
  await points.getByRole("button", { name: "Camera", exact: true }).click();
  await expect(points.getByLabel("Area width")).toHaveValue("960");
  await expect(points.getByLabel("Area height")).toHaveValue("720");
  await expect(points.getByLabel("Axis orientation")).toHaveValue("xr,yd");
  const plot = points.getByLabel("Points", { exact: true });
  const before = await plot.evaluate((c: HTMLCanvasElement) => c.toDataURL());
  await points.getByRole("button", { name: "Hide Camera0/Corners" }).click({ button: "right" });
  await page.getByRole("menuitemcheckbox", { name: "Marker: circle" }).click();
  await expect.poll(() => plot.evaluate((c: HTMLCanvasElement) => c.toDataURL())).not.toBe(before);
  // A small image hides the points off its edge.
  await points.getByLabel("Area width").fill("100");
  await points.getByLabel("Area width").press("Enter");
  await expect(points.getByLabel("Area width")).toHaveValue("100");
  await points.getByLabel("Origin").selectOption("c");
  await points.getByLabel("Axis orientation").selectOption("xr,yu");
  await expect(points.getByLabel("Origin")).toHaveValue("c");

  // Split x and y arrays become points.
  await page.getByLabel("Search signals").fill("Camera0/T");
  await page.getByRole("treeitem", { name: /TX/ }).dragTo(points);
  await page.getByRole("treeitem", { name: /TY/ }).dragTo(points);
  await points.getByRole("button", { name: "Hide Camera0/TX" }).click({ button: "right" });
  await page.getByRole("menuitemcheckbox", { name: /Values: x only/ }).click();
  await points.getByRole("button", { name: "Hide Camera0/TY" }).click({ button: "right" });
  await page.getByRole("menuitemcheckbox", { name: /Values: y only/ }).click();
  await points.getByRole("button", { name: "Hide Camera0/TY" }).click({ button: "right" });
  await expect(page.getByRole("menuitemcheckbox", { name: /Values: y only/ })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");

  // Metadata: real and replay values side by side.
  await page.keyboard.press("Alt+i");
  const table = pane(page, "Metadata").getByRole("table", { name: "Robot metadata" });
  await expect(table.getByRole("columnheader")).toHaveText(["Key", "Real", "Replay"]);
  await expect(table.getByRole("row", { name: /GitBranch/ })).toContainText("main");
  await expect(table.getByRole("row", { name: /GitBranch/ })).toContainText("tuning-fix");
  await expect(table.getByRole("row", { name: /RobotSerial/ })).toContainText("not available");
  expect(errors).toEqual([]);
});
