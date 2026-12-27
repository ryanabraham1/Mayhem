// AdvantageScope 2027's features in Studio: the 2027 log formats, the FIRST Driver Station's logs and live data,
// related signals, the graph's robot-mode bar and samples, statistics per logged value, and pinch zoom.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { startFakeNT4 } from "../../scripts/fake-nt4.mjs";
import { WPILogWriter } from "../src/studio/core/logwriter.ts";
import { driverStation2027Log, wpilib2027Log } from "../tests/logs2027.ts";

const pane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

async function openStudio(page: Page) {
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
}
async function openLog(page: Page, name: string, log: ArrayBuffer) {
  await openStudio(page);
  await page.getByLabel("Open log file").setInputFiles({ name, mimeType: "application/octet-stream", buffer: Buffer.from(log) });
}
const find = (page: Page, signal: string) => page.getByLabel("Search signals").fill(signal);
const signal = (page: Page, name: string) => page.getByRole("treeitem", { name, exact: true }).first();

/** 10 s: a measured and a replayed speed, a shot speed logged three times, and the robot in auto (1-4 s) then teleop (5-9 s). */
function replayLog(): ArrayBuffer {
  const w = new WPILogWriter("replay", 1 << 16);
  const us = (s: number) => Math.round(s * 1e6);
  const real = w.entry("/RealOutputs/Drive/Speed", "double");
  const replay = w.entry("/ReplayOutputs/Drive/Speed", "double");
  for (let i = 0; i <= 200; i++) {
    w.double(real, us(i / 20), Math.sin(i / 20));
    w.double(replay, us(i / 20), Math.sin(i / 20) + 0.1);
  }
  const enabled = w.entry("DS:enabled", "boolean");
  const auto = w.entry("DS:autonomous", "boolean");
  const bool = (e: number, t: number, v: boolean) => w.bytes(e, us(t), new Uint8Array([v ? 1 : 0]), false);
  for (const [t, on] of [[0, false], [1, true], [4, false], [5, true], [9, false]] as const) bool(enabled, t, on);
  bool(auto, 0, true);
  bool(auto, 4, false);
  const shots = w.entry("/RealOutputs/Shooter/ShotSpeed", "double");
  // 10 m/s stands for most of the log; one value each says the shots averaged 20.
  for (const [t, v] of [[1, 10], [8, 20], [8.5, 30]] as const) w.double(shots, us(t), v);
  const state = w.entry("/RealOutputs/Superstructure/State", "string");
  for (const [t, v] of [[0, "Idle"], [2, "Aim"], [2.5, "Aim"], [3, "Shoot"], [6, "Idle"]] as const) w.bytes(state, us(t), new TextEncoder().encode(v), false);
  return w.finish();
}

const colors = (canvas: Locator, y0: number, y1: number) =>
  canvas.evaluate(
    (c: HTMLCanvasElement, [y0, y1]) => {
      const scale = c.width / c.getBoundingClientRect().width;
      const d = c.getContext("2d")!.getImageData(0, Math.round(y0 * scale), c.width, Math.max(1, Math.round((y1 - y0) * scale))).data;
      let blue = 0,
        green = 0;
      for (let i = 0; i < d.length; i += 4) {
        const [r, g, b] = [d[i], d[i + 1], d[i + 2]];
        if (b > r + 40 && b > g + 20) blue++;
        if (g > r + 40 && g > b + 20) green++;
      }
      return { blue, green };
    },
    [y0, y1] as const,
  );

test("WPILib 2027 logs: a Mechanism2d and a gamepad in the 2027 formats", async ({ page }) => {
  await openLog(page, "robot2027.wpilog", wpilib2027Log());
  await page.getByRole("button", { name: "Add view" }).click();
  await page.getByRole("menuitem", { name: "Joysticks" }).click();
  const joys = pane(page, "Joysticks");
  await signal(page, "Telemetry").click();
  await signal(page, "Arm").click({ button: "right" });
  await page.getByRole("menuitem", { name: "New mechanism" }).click();
  await expect(joys.getByRole("region", { name: "Joystick 0" })).toBeVisible();
  const slider = page.getByLabel(/^Log timeline/);
  const box = (await slider.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height / 2);
  await expect(page.getByText("not in this log")).toHaveCount(0);
  await page.waitForTimeout(400);
  await page.screenshot({ path: test.info().outputPath("gamepad-2027.png") });
});

test("opens a FIRST Driver Station log on a dashboard made for it: power, connection, alerts and console", async ({ page }) => {
  await openLog(page, "FIRST_DS_20270314_172030.wpilog", driverStation2027Log());
  await page.getByRole("button", { name: "Build from this log" }).click();
  await expect(page.getByText("Loop overrun")).toBeVisible();
  await expect(page.getByText("Robot program starting")).toBeVisible();
  await page.getByLabel(/^Log timeline/).click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: test.info().outputPath("driver-station.png") });
});

test("related signals: jump between a real and a replayed output, and swap one for the other in a graph", async ({ page }) => {
  await openLog(page, "replay.wpilog", replayLog());
  await find(page, "RealOutputs/Drive/Speed");
  await signal(page, "/RealOutputs/Drive/Speed").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Go to /ReplayOutputs/Drive/Speed" })).toBeVisible();
  await page.getByRole("menuitem", { name: "New line graph" }).click();
  await find(page, "");
  const graph = pane(page, "Line graph");
  await graph.getByRole("button", { name: /Drive\/Speed/ }).first().click({ button: "right" });
  await page.screenshot({ path: test.info().outputPath("related-menu.png") });
  await page.getByRole("menuitem", { name: "Replace with /ReplayOutputs/Drive/Speed" }).click();
  await graph.getByRole("button", { name: /Drive\/Speed/ }).first().click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Replace with /RealOutputs/Drive/Speed" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Add /RealOutputs/Drive/Speed" }).click();
  await expect(graph.getByRole("button", { name: /^Remove .*Drive\/Speed/ })).toHaveCount(2);
});

test("a graph shows the robot's mode along its top and a tick per logged value, and two fingers zoom it", async ({ page, context }) => {
  await openLog(page, "replay.wpilog", replayLog());
  await find(page, "RealOutputs/Drive/Speed");
  await signal(page, "/RealOutputs/Drive/Speed").click({ button: "right" });
  await page.getByRole("menuitem", { name: "New line graph" }).click();
  await find(page, "/RealOutputs/Superstructure/State");
  const graph = pane(page, "Line graph");
  const plot = graph.getByLabel(/ plot$/);
  await signal(page, "/RealOutputs/Superstructure/State").dragTo(plot);
  await find(page, "");
  await expect.poll(async () => (await colors(plot, 0, 60)).green).toBeGreaterThan(50);
  await graph.getByRole("button", { name: /Superstructure\/State/ }).first().click({ button: "right" });
  await page.getByText("Samples (a tick per logged value)", { exact: true }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: test.info().outputPath("mode-bar-and-samples.png") });

  const timeline = page.getByLabel(/^Log timeline/);
  await expect(timeline).toHaveAccessibleName("Log timeline");
  const box = (await plot.boundingBox())!;
  const cdp = await context.newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", xs: number[]) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: xs.map((f, id) => ({ x: box.x + box.width * f, y: box.y + box.height * 0.5, id })) });
  await touch("touchStart", [0.45, 0.55]);
  for (const d of [0.1, 0.15, 0.2, 0.25]) await touch("touchMove", [0.5 - d, 0.5 + d]);
  await touch("touchEnd", []);
  await expect(timeline).toHaveAccessibleName(/^Log timeline, showing /);
});

test("statistics count each logged value once when asked, for event data", async ({ page }) => {
  await openLog(page, "replay.wpilog", replayLog());
  await page.getByRole("button", { name: "Add view" }).click();
  await page.getByRole("menuitem", { name: "Statistics" }).click();
  const stats = pane(page, "Statistics");
  await find(page, "/RealOutputs/Shooter/ShotSpeed");
  await signal(page, "/RealOutputs/Shooter/ShotSpeed").dragTo(stats);
  await find(page, "");
  await stats.getByRole("button", { name: /ShotSpeed/ }).first().click({ button: "right" });
  await page.getByText("Once per logged value", { exact: true }).click();
  await expect(stats.getByRole("row", { name: /^Mean 20/ })).toBeVisible();
  await expect(stats).toContainText("Each logged value counted once");
  await page.screenshot({ path: test.info().outputPath("per-value.png") });
});

test("live: SystemCore's diagnostics, and the FIRST Driver Station on this computer under DS:", async ({ page }) => {
  test.setTimeout(60_000);
  // The Driver Station serves its data on this port of the computer it runs on.
  const [core, ds] = [await startFakeNT4({ port: 0 }), await startFakeNT4({ port: 6767 })];
  try {
    await openStudio(page);
    const section = page.getByLabel("Live robot");
    await section.getByRole("button", { name: "Live data settings" }).click();
    await section.getByLabel("Live source").selectOption({ label: "SystemCore diagnostics" });
    await page.getByLabel("Robot address").fill(`localhost:${core.port}`);
    await section.getByRole("button", { name: "Connect" }).click();
    await expect(section).toContainText("Streaming from 127.0.0.1");
    await find(page, "BatteryVoltage");
    await expect(page.getByRole("treeitem", { name: "/AdvantageKit/SystemStats/BatteryVoltage", exact: true })).toBeVisible();
    await section.getByRole("button", { name: "Disconnect" }).click();

    // No address to type: it is this computer.
    await section.getByLabel("Live source").selectOption({ label: "Driver Station on this computer" });
    await expect(page.getByLabel("Robot address")).toHaveCount(0);
    await section.getByRole("button", { name: "Connect" }).click();
    await expect(section).toContainText("Streaming from 127.0.0.1");
    await find(page, "BatteryVoltage");
    await expect(page.getByRole("treeitem", { name: "DS:/AdvantageKit/SystemStats/BatteryVoltage", exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("driver-station-live.png") });
  } finally {
    await core.close();
    await ds.close();
  }
});
