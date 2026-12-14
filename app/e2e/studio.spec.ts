import { expect, test, type Page } from "@playwright/test";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";
import { startFakeNT4 } from "../../scripts/fake-nt4.mjs";

/** A 20 s match log: a robot driving an arc (struct:Pose2d), a flywheel, battery voltage, enabled, messages. */
function matchLog() {
  const log = new LiveLog("match.wpilog");
  const pose = log.entry("/RealOutputs/Odometry/Robot", "struct:Pose2d");
  const velocity = log.entry("/Flywheel/Velocity", "double");
  const voltage = log.entry("/SystemStats/BatteryVoltage", "double");
  const enabled = log.entry("DS:enabled", "boolean");
  const messages = log.entry("messages", "string");
  for (let i = 0; i <= 1000; i++) {
    const t = i * 20_000;
    const s = t / 1e6;
    log.append(pose, t, encodeValue("double[]", [2 + s * 0.5, 4 + Math.sin(s / 3), s * 0.1])!);
    log.append(velocity, t, encodeValue("double", s < 10 ? 30 : 60)!);
    log.append(voltage, t, encodeValue("double", 12.5 - s * 0.02)!);
    if (i % 50 === 0) log.append(enabled, t, encodeValue("boolean", s >= 1 && s < 19)!);
    if (i % 250 === 0) log.append(messages, t, encodeValue("string", i === 500 ? "Warning: brownout risk" : `Shot ${i / 250}`)!);
  }
  return Buffer.from(log.bytes());
}

async function openStudio(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Open a robot log" })).toBeVisible();
}

const pane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

test("opens a log, builds a dashboard from it, and is driven by mouse and keyboard", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await openStudio(page);
  await page.getByLabel("Open log file").setInputFiles({ name: "match.wpilog", mimeType: "application/octet-stream", buffer: matchLog() });

  // Explicitly build the dashboard: the pose on a field, voltage with enabled on a graph, the console.
  await expect(page.getByRole("complementary", { name: "Signals" }).getByRole("status").filter({ hasText: "match.wpilog" })).toBeVisible();
  await page.getByRole("button", { name: "Build from this log" }).click();
  await expect(pane(page, "2D field")).toBeVisible();
  await expect(pane(page, "Line graph")).toContainText("SystemStats/BatteryVoltage");
  await expect(pane(page, "Line graph")).toContainText("DS:enabled");
  await expect(pane(page, "Console")).toContainText("Warning: brownout risk");

  // A fixed section of the field must stay pixel-identical as the robot moves.
  const field = pane(page, "2D field").getByLabel("2D field view");
  const background = () => field.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d")!;
    return Array.from(ctx.getImageData(Math.floor(c.width / 2) - 8, Math.floor(c.height / 2) - 8, 16, 16).data);
  });
  await expect.poll(async () => (await background()).some((x) => x !== 0)).toBe(true);
  const before = await background();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect.poll(() => pane(page, "Line graph").getByRole("button", { name: "Hide SystemStats/BatteryVoltage" }).textContent()).not.toContain("12.5");
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  expect(await background()).toEqual(before);

  // Seeking moves every view's values: the chip shows the value at the cursor.
  const chip = pane(page, "Line graph").getByRole("button", { name: "Hide SystemStats/BatteryVoltage" });
  await page.keyboard.press("End");
  await expect(chip).toContainText("12.1");
  await page.keyboard.press("Home");
  await expect(chip).toContainText("12.5");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(page.getByLabel("Timeline", { exact: true })).toContainText("5.00s");
  await expect(chip).toContainText("12.4");

  // Drag a signal from the signal list onto the graph.
  await page.getByRole("searchbox", { name: "Search signals" }).or(page.getByLabel("Search signals")).fill("velocity");
  await page.getByRole("treeitem", { name: /Velocity/ }).dragTo(pane(page, "Line graph"));
  await expect(pane(page, "Line graph")).toContainText("Flywheel/Velocity");

  // A new view goes next to the largest pane, and the palette adds a signal to it.
  await page.getByRole("button", { name: "Add view" }).click();
  await page.getByRole("menuitem", { name: "Table" }).click();
  await expect(pane(page, "Table")).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog", { name: "Command palette" }).getByLabel("Command").fill("Flywheel");
  await page.keyboard.press("Enter");
  await expect(pane(page, "Table")).toContainText("Flywheel/Velocity");

  // Dashboards are tabs: make one, rename it inline, switch back.
  await page.getByRole("button", { name: "New dashboard" }).click();
  await page.getByRole("menuitem", { name: "Empty dashboard" }).click();
  await page.getByLabel("Dashboard name").fill("Shooter");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name: /Shooter/ })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: /Main/ }).click();
  await expect(pane(page, "Table")).toBeVisible();

  // Play runs the cursor forward; Space pauses.
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.waitForTimeout(400);
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("streams a robot's NetworkTables live, follows it, looks back, and saves the session", async ({ page }) => {
  const robot = await startFakeNT4({ port: 0 });
  try {
    await openStudio(page);
    await page.getByLabel("Robot address").fill(`localhost:${robot.port}`);
    await page.getByLabel("Live robot").getByRole("button", { name: "Connect" }).click();
    await expect(page.getByLabel("Live robot")).toContainText("Streaming from 127.0.0.1");

    // Build a dashboard from what the robot publishes, and values keep changing.
    await page.getByRole("button", { name: "Build from this log" }).click();
    await expect(pane(page, "2D field")).toBeVisible();
    const clock = page.getByLabel("Timeline", { exact: true }).locator(".st-time strong");
    const first = await clock.textContent();
    await expect(clock).not.toHaveText(first ?? "");

    // Looking back stops following (the cursor holds still); "Back to live" jumps back to now.
    const back = page.getByRole("button", { name: "Back to live" });
    await expect(back).toBeHidden();
    await page.keyboard.press("Shift+ArrowLeft");
    await expect(back).toBeVisible();
    const held = await clock.textContent();
    await page.waitForTimeout(400);
    await expect(clock).toHaveText(held ?? "");
    await back.click();
    await expect(back).toBeHidden();
    await expect(clock).not.toHaveText(held ?? "");

    // The session saves as a .wpilog that opens again.
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Save log" }).click();
    const file = await (await download).path();
    await page.getByLabel("Live robot").getByRole("button", { name: "Disconnect" }).click();
    await expect(page.getByLabel("Live robot").getByRole("button", { name: "Connect" })).toBeVisible();
    await page.getByLabel("Open log file").setInputFiles(file);
    await expect(page.getByRole("tree", { name: "Signal list" })).toContainText("AdvantageKit");
  } finally {
    await robot.close();
  }
});

test("connects the Robot page to a simulator on this computer, and Studio watches the same robot", async ({ page }) => {
  const robot = await startFakeNT4({ port: 0 });
  try {
    // A dashboard built for a log from another robot comes first.
    await openStudio(page);
    await page.getByLabel("Open log file").setInputFiles({ name: "match.wpilog", mimeType: "application/octet-stream", buffer: matchLog() });
    await page.getByRole("button", { name: "Build from this log" }).click();
    await expect(pane(page, "2D field").getByRole("listitem")).toContainText("Odometry/Robot");

    // Robot → Connection: the simulator's address (it isn't on NetworkTables' usual port).
    await page.getByRole("button", { name: "Robot", exact: true }).click();
    await page.getByRole("group", { name: "Robot section" }).getByRole("button", { name: "Connection" }).click();
    await expect(page.getByRole("button", { name: /AdvantageScope/ })).toHaveCount(0);
    await expect(page.getByLabel("AdvantageScope path")).toHaveCount(0);
    await page.getByRole("combobox", { name: "Robot address" }).fill(`localhost:${robot.port}`);
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(page.getByText("Connected", { exact: true })).toBeVisible();
    await expect(page.getByText(/\d+ live values/)).toBeVisible();

    // Studio offers the same robot and connects in one click; the Robot page stays connected.
    await page.getByRole("button", { name: "Studio", exact: true }).click();
    const live = page.getByLabel("Live robot");
    // With a log open the Live robot section is one row; it opens to the address.
    await live.getByRole("button", { name: "Live robot" }).click();
    await expect(live.getByLabel("Robot address")).toHaveValue(`localhost:${robot.port}`);
    await live.getByRole("button", { name: "Connect" }).click();
    await expect(live).toContainText(`Streaming from 127.0.0.1:${robot.port}`);

    // The dashboard built from the robot's log works live: AdvantageKit's /AdvantageKit/RealOutputs/… topics are
    // the log's /RealOutputs/… signals, so the same pane shows the live pose (no new dashboard needed).
    await expect(page.getByRole("tab", { name: /^Main/, selected: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: /^Live/ })).toHaveCount(0);
    await expect(pane(page, "2D field").getByRole("listitem")).toContainText("Odometry/Robot");
    await expect(pane(page, "2D field").getByRole("listitem")).not.toContainText("not published yet");

    await page.getByRole("button", { name: "Robot", exact: true }).click();
    await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  } finally {
    await robot.close();
  }
});

test("keeps a live session when the app closes, to open, save or delete later", async ({ page }) => {
  const robot = await startFakeNT4({ port: 0 });
  try {
    await openStudio(page);
    const live = page.getByLabel("Live robot");
    await live.getByLabel("Robot address").fill(`localhost:${robot.port}`);
    await live.getByRole("button", { name: "Connect" }).click();
    await expect(live).toContainText("Streaming from");
    // Recording is written to storage every 2 s.
    await page.waitForTimeout(3000);

    // The app closes mid-session (a reload stands in for a crash or quitting).
    await page.reload();
    await page.getByRole("button", { name: "Studio", exact: true }).click();
    const recent = page.getByRole("region", { name: "Recent live sessions" });
    await expect(recent.getByRole("listitem")).toHaveCount(1);
    await recent.getByRole("button", { name: /^Open live session/ }).click();
    await expect(page.getByRole("tree", { name: "Signal list" })).toContainText("AdvantageKit");
    await page.getByRole("button", { name: "Build from this log" }).click();
    await expect(pane(page, "2D field")).toBeVisible();

    // With a log open, recent sessions are in the library.
    await page.getByRole("button", { name: "Show library" }).click();
    const download = page.waitForEvent("download");
    await recent.getByRole("button", { name: /^Download live session/ }).click();
    expect((await download).suggestedFilename()).toMatch(/\.wpilog$/);

    await recent.getByRole("button", { name: /^Delete live session/ }).click();
    await expect(recent).toHaveCount(0);
  } finally {
    await robot.close();
  }
});
