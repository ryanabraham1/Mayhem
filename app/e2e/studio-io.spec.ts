import { expect, test, type Page } from "@playwright/test";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";
import { startFakeNT4 } from "../../scripts/fake-nt4.mjs";
import { startFakePhoenix } from "../../scripts/fake-phoenix.mjs";

const us = (s: number) => Math.round(s * 1e6);

/** A 60 s log whose clock starts at `clock` seconds, enabled from `enableAt` s in for 35 s. */
function matchLog(clock: number, enableAt: number, name: string) {
  const log = new LiveLog(name);
  const enabled = log.entry("DS:enabled", "boolean");
  const auto = log.entry("DS:autonomous", "boolean");
  const speed = log.entry("/Drive/Speed", "double", JSON.stringify({ units: "m/s", description: "Chassis speed" }));
  const volt = log.entry("/SystemStats/BatteryVoltage", "double");
  const mode = log.entry("/Drive/Mode", "string");
  for (let i = 0; i <= 3000; i++) {
    const s = i * 0.02;
    const t = us(clock + s);
    const on = s >= enableAt && s < enableAt + 35;
    if (i % 25 === 0) {
      log.append(enabled, t, encodeValue("boolean", on)!);
      log.append(auto, t, encodeValue("boolean", s >= enableAt && s < enableAt + 15)!);
      log.append(mode, t, encodeValue("string", on ? "Driving" : "Idle")!);
    }
    log.append(speed, t, encodeValue("double", on ? Math.sin((s - enableAt) / 2) * 3 : 0)!);
    log.append(volt, t, encodeValue("double", 12.6 - (on ? 0.8 : 0))!);
  }
  return Buffer.from(log.bytes());
}

async function openStudio(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Open a robot log" })).toBeVisible();
}

const pane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const wpilog = (name: string, buffer: Buffer) => ({ name, mimeType: "application/octet-stream", buffer });

test("adds a second log lined up by enabled time, and exports the merged data", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await openStudio(page);
  await page.getByLabel("Open log file").setInputFiles(wpilog("robot.wpilog", matchLog(100, 12, "robot")));
  await expect(page.getByRole("complementary", { name: "Signals" }).getByRole("status").filter({ hasText: "robot.wpilog" })).toBeVisible();

  // Add log: the DS log's enable (7.5 s into its clock) lines up with the robot's (112 s).
  await page.getByLabel("Add log file").setInputFiles(wpilog("ds.wpilog", matchLog(0, 7.5, "ds")));
  // The merged logs list is in the library.
  await page.getByRole("button", { name: "Show library" }).click();
  const merged = page.getByLabel("Merged logs");
  await expect(merged).toContainText("Log1");
  await expect(merged).toContainText("ds.wpilog");
  await expect(merged).toContainText("+104.50 s");
  await page.getByLabel("Search signals").fill("Log1 speed");
  await expect(page.getByRole("treeitem", { name: "/Log1/Drive/Speed" })).toBeVisible();

  // Export: CSV (list) of just the added log's speed, downloaded in the browser build.
  await page.getByRole("button", { name: "Export log…" }).click();
  const dialog = page.getByRole("dialog", { name: "Export data" });
  await dialog.getByRole("radio", { name: "CSV (list)" }).check();
  await dialog.getByLabel("Prefixes").fill("Log1/Drive/Speed");
  await expect(dialog.getByLabel("Export summary")).toContainText("1 field");
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/_list\.csv$/);
  const text = (await (await file.createReadStream()).toArray()).join("");
  const lines = text.trim().split("\n");
  expect(lines[0]).toBe("Timestamp,Key,Value");
  expect(lines.length).toBeGreaterThan(3000);
  expect(lines.every((l, i) => i === 0 || l.includes(",/Log1/Drive/Speed,"))).toBe(true);
  // Shifted onto the robot's clock: the first value is at 104.5 s.
  expect(Number(lines[1].split(",")[0])).toBeCloseTo(104.5, 3);
  await expect(dialog).toBeHidden();
  expect(errors).toEqual([]);
});

test("switches times between zero and the log's own clock", async ({ page }) => {
  await openStudio(page);
  await page.getByLabel("Open log file").setInputFiles(wpilog("robot.wpilog", matchLog(100, 12, "robot")));
  const readout = page.getByRole("button", { name: /^Time / });
  await page.keyboard.press("Home");
  await expect(readout).toContainText("0.00s");
  await readout.click();
  await expect(readout).toContainText("100.00s");
  await expect(readout).toContainText("orig");
  // Kept: reloading shows the log's own clock still.
  await page.reload();
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByLabel("Open log file").setInputFiles(wpilog("robot.wpilog", matchLog(100, 12, "robot")));
  await expect(page.getByRole("button", { name: /^Time / })).toContainText("orig");
  await page.getByRole("button", { name: /^Time / }).press("Enter");
  await expect(page.getByRole("button", { name: /^Time / })).not.toContainText("orig");
});

test("picks several signals, drags them together, shows their details, and resizes the list", async ({ page }) => {
  await openStudio(page);
  await page.getByLabel("Open log file").setInputFiles(wpilog("robot.wpilog", matchLog(100, 12, "robot")));
  await page.getByLabel("Search signals").fill("Drive");
  const speed = page.getByRole("treeitem", { name: "/Drive/Speed" });
  const mode = page.getByRole("treeitem", { name: "/Drive/Mode" });

  // Hovering a signal shows its type, record count and metadata.
  await speed.hover();
  const tip = page.getByRole("tooltip");
  await expect(tip).toContainText("/Drive/Speed");
  await expect(tip).toContainText("m/s");
  await expect(tip).toContainText("Chassis speed");
  await expect(tip).toContainText("3,001");

  // Ctrl-click picks both; dragging one drags both onto a new table.
  await speed.click();
  await mode.click({ modifiers: ["ControlOrMeta"] });
  await expect(speed).toHaveAttribute("aria-selected", "true");
  await expect(mode).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Add view" }).click();
  await page.getByRole("menuitem", { name: "Table" }).click();
  const table = pane(page, "Table");
  await expect(table).toBeVisible();
  await speed.dragTo(table);
  await expect(table).toContainText("Drive/Speed");
  await expect(table).toContainText("Drive/Mode");

  // The list is wider after dragging its edge, and stays so.
  const list = page.getByRole("complementary", { name: "Signals" });
  const before = (await list.boundingBox())!.width;
  const handle = page.getByRole("separator", { name: "Resize signal list" });
  const h = (await handle.boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + 200);
  await page.mouse.down();
  await page.mouse.move(h.x - 100, h.y + 200, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await list.boundingBox())!.width).toBeGreaterThan(before + 80);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("mayhem.studio.prefs.v1") ?? "{}").sidebarWidth)).toBeGreaterThan(before + 80);
});

test("live: low bandwidth receives only fields in use, and tuning sends values to the robot", async ({ page }) => {
  test.setTimeout(60_000);
  const robot = await startFakeNT4({ port: 0, tunables: true });
  try {
    await openStudio(page);
    const section = page.getByLabel("Live robot");
    const settings = section.getByRole("button", { name: "Live data settings" });
    await expect(section.getByLabel("Keep live data")).toHaveCount(0);
    await settings.click();
    await section.getByRole("radio", { name: "Fields in use" }).check();
    await section.getByLabel("Keep live data").selectOption({ label: "Last 5 min" });
    await page.getByLabel("Robot address").fill(`localhost:${robot.port}`);
    await section.getByRole("button", { name: "Connect" }).click();
    await expect(section).toContainText("Streaming from 127.0.0.1");
    await settings.click();
    await expect(section.getByLabel("Keep live data")).toHaveCount(0);
    // Closed, the section names the settings that aren't the default.
    await expect(section).toContainText("Settings: Fields in use · Keep 5 min");
    await settings.click();
    await expect(section.getByLabel("Keep live data")).toHaveValue("5");

    // The dashboard's graph shows battery voltage: that is received. The shot counter is in no view: it isn't,
    // though it is listed.
    await page.getByRole("button", { name: "Build from this log" }).click();
    await expect(pane(page, "Line graph")).toContainText("BatteryVoltage");
    await expect.poll(() => robot.receivers("/AdvantageKit/SystemStats/BatteryVoltage")).toBe(1);
    expect(robot.receivers("/AdvantageKit/Shooter/ShotCount")).toBe(0);
    await page.getByLabel("Search signals").fill("ShotCount");
    await expect(page.getByRole("treeitem", { name: /ShotCount/ })).toBeVisible();
    // Adding it to a view subscribes to it.
    await page.getByRole("treeitem", { name: /ShotCount/ }).dblclick();
    await expect.poll(() => robot.receivers("/AdvantageKit/Shooter/ShotCount")).toBe(1);

    // Tuning mode: a warning, then inputs that set values on the robot.
    await page.getByLabel("Search signals").fill("Tuning");
    await page.getByRole("button", { name: "Tuning mode" }).click();
    await expect(page.getByRole("note")).toContainText("values you set are sent to the robot");
    // AdvantageKit's own outputs can't be tuned.
    await page.getByLabel("Search signals").fill("Flywheel");
    await expect(page.getByRole("treeitem", { name: /Flywheel\/Velocity/ })).toBeVisible();
    await expect(page.getByLabel("Set /AdvantageKit/Flywheel/Velocity")).toHaveCount(0);

    await page.getByLabel("Search signals").fill("/Tuning/");
    const kp = page.getByLabel("Set /Tuning/Kp");
    await expect(kp).toHaveValue("0.5");
    await kp.fill("0.9");
    await kp.press("Enter");
    await expect.poll(() => robot.value("/Tuning/Kp")).toBe(0.9);
    await expect(kp).toHaveClass(/is-set/);
    await page.getByRole("switch", { name: "Set /Tuning/Enabled" }).click();
    await expect.poll(() => robot.value("/Tuning/Enabled")).toBe(false);
    const modeInput = page.getByLabel("Set /Tuning/Mode");
    await modeInput.fill("Manual");
    await modeInput.press("Enter");
    await expect.poll(() => robot.value("/Tuning/Mode")).toBe("Manual");
    await expect(page.getByRole("note")).toContainText("3 set");

    // "Copy tuned values" (the palette, as agents' studio.tuned_values) puts them on the clipboard for robot code.
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+k");
    await page.getByRole("dialog", { name: "Command palette" }).getByLabel("Command").fill("Copy tuned values");
    await page.keyboard.press("Enter");
    // The Windows clipboard hands text back with CRLF line endings.
    await expect.poll(() => page.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, "\n"))).toBe('/Tuning/Kp = 0.9\n/Tuning/Enabled = false\n/Tuning/Mode = "Manual"');

    // Clearing a field stops sending it.
    await kp.fill("");
    await kp.press("Enter");
    await expect(page.getByRole("note")).toContainText("2 set");
  } finally {
    await robot.close();
  }
});

test("live: reads a robot's Phoenix Diagnostics server", async ({ page }) => {
  const server = await startFakePhoenix({ port: 0 });
  try {
    await openStudio(page);
    const section = page.getByLabel("Live robot");
    const settings = section.getByRole("button", { name: "Live data settings" });
    await expect(section.getByLabel("Keep live data")).toHaveCount(0);
    await settings.click();
    await section.getByLabel("Live source").selectOption({ label: "Phoenix 6 devices" });
    await section.getByRole("radio", { name: "Everything" }).check();
    await page.getByLabel("Robot address").fill(`localhost:${server.port}`);
    await section.getByRole("button", { name: "Connect" }).click();
    await expect(section).toContainText("Streaming from");
    await page.getByLabel("Search signals").fill("TalonFX-3 Velocity");
    const velocity = page.getByRole("treeitem", { name: "Phoenix6/TalonFX-3/Velocity" });
    await expect(velocity).toBeVisible();
    await velocity.hover();
    await expect(page.getByRole("tooltip")).toContainText("rotations per second");
    await velocity.dblclick();
    await expect(pane(page, "Line graph").or(page.getByRole("region", { name: /graph/i })).first()).toContainText("TalonFX-3/Velocity");
    expect(server.requests.plotpro).toBeGreaterThan(0);
    // The Phoenix 5 device is skipped, and tuning isn't offered (Phoenix Diagnostics is read here, not written).
    await page.getByLabel("Search signals").fill("SRX");
    await expect(page.getByRole("treeitem")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Tuning mode" })).toHaveCount(0);
  } finally {
    await server.close();
  }
});
