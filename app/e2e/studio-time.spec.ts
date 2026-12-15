import { expect, test, type Page } from "@playwright/test";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";
import { startFakeNT4 } from "../../scripts/fake-nt4.mjs";
import { studioMatchLog } from "./studioMatchLog";

// AdvantageScope's time cursor in Studio: hovering previews a time in every view (and the signal list's values),
// right-click deselects, ←/→ step by AdvantageKit cycle, the line graph's Δ readout and drag modes, the timeline's
// hover marker and match-period snapping, and the line graph re-following live data at its right edge.

const pane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const readout = (page: Page) => page.getByLabel("Timeline", { exact: true }).getByRole("button", { name: /^Time / });
const graphTimes = (page: Page) => page.getByLabel("Graph times").first();
const us = (s: number) => Math.round(s * 1e6);

/** An AdvantageKit log whose robot cycles are uneven (1.00, 1.13, 1.50, 1.71, 2.40 s), with an arm angle that
 * changes each cycle, a boolean, and console messages. */
function cycleLog(): Buffer {
  const log = new LiveLog("cycles.wpilog");
  const ts = log.entry("/Timestamp", "int64");
  const angle = log.entry("/RealOutputs/Arm/Angle", "double");
  const atGoal = log.entry("/RealOutputs/Arm/AtGoal", "boolean");
  const consoleOut = log.entry("/RealOutputs/Console", "string");
  log.append(angle, 0, encodeValue("double", 0)!);
  [1.0, 1.13, 1.5, 1.71, 2.4].forEach((s, i) => {
    log.append(ts, us(s), encodeValue("int64", us(s))!);
    log.append(angle, us(s), encodeValue("double", (i + 1) * 10)!);
    log.append(atGoal, us(s), encodeValue("boolean", s >= 1.5)!);
  });
  log.append(consoleOut, us(1.0), encodeValue("string", "Arm homing")!);
  log.append(consoleOut, us(1.5), encodeValue("string", "Arm at goal")!);
  log.append(consoleOut, us(2.4), encodeValue("string", "Arm stowed")!);
  return Buffer.from(log.bytes());
}

async function openStudio(page: Page, errors: string[], name: string, buffer: Buffer) {
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByLabel("Open log file").setInputFiles({ name, mimeType: "application/octet-stream", buffer });
  await expect(page.getByRole("tree", { name: "Signal list" })).toBeVisible();
  await page.getByRole("button", { name: "Build from this log" }).click();
}

/** The signal list's row for a signal (searched by name). */
async function listRow(page: Page, name: string) {
  await page.getByLabel("Search signals").fill(name);
  return page.getByRole("treeitem", { name: new RegExp(`${name}$`) }).first();
}

/** The number shown beside a signal in the list. */
const shownValue = async (row: ReturnType<Page["getByRole"]>) => parseFloat(await row.locator("[data-value]").innerText());
/** studioMatchLog's battery voltage at a time: 12.4 − (t mod 10)·0.08 V, logged every 20 ms. */
const voltsAt = (t: number) => 12.4 - ((Math.floor(t * 50 + 1e-6) / 50) % 10) * 0.08;
/** The hovered or selected time the graph reports. */
const reported = async (page: Page, which: "hovered" | "Selected") => Number((await graphTimes(page).innerText()).match(new RegExp(`${which} ([\\d.]+)s`))![1]);

test("hovering previews a time everywhere, right-click deselects, and the graph shows Δ to the hovered time", async ({ page }) => {
  const errors: string[] = [];
  await openStudio(page, errors, "q12.wpilog", studioMatchLog());
  const graph = pane(page, "Line graph");
  const plot = graph.getByLabel("Line graph plot");
  const box = (await plot.boundingBox())!;
  const y = box.y + box.height / 2;
  // Where a time is on the plot: hover two points and read the hovered times back.
  const hovered = async (x: number) => {
    await page.mouse.move(x, y);
    await expect(graphTimes(page)).toHaveText(/hovered/);
    return Number((await graphTimes(page).innerText()).match(/hovered ([\d.]+)s/)![1]);
  };
  const [xa, xb] = [box.x + box.width * 0.3, box.x + box.width * 0.7];
  const [ta, tb] = [await hovered(xa), await hovered(xb)];
  const xAt = async (s: number) => xa + ((s - ta) / (tb - ta)) * (xb - xa);

  // The signal list shows each signal's value at the cursor: voltage is 12.4 − (t mod 10)·0.08 V.
  const volts = await listRow(page, "BatteryVoltage");
  await page.mouse.click(await xAt(5), y);
  await expect(readout(page)).toHaveAccessibleName(/^Time 5\.0\ds/);
  const selected = await reported(page, "Selected");
  await expect.poll(() => shownValue(volts)).toBeCloseTo(voltsAt(selected), 2);

  // Hovering the graph previews that time in the list and on the graph's chips, and shows Δ from the cursor.
  const field = pane(page, "2D field").locator("canvas").first();
  const still = await field.evaluate((c: HTMLCanvasElement) => c.toDataURL());
  await page.mouse.move(await xAt(7.5), y);
  await expect(graphTimes(page)).toHaveText(/^Selected 5\.0\d+s, hovered 7\.5\d+s, Δ \+2\.\d+s$/);
  await expect.poll(async () => shownValue(volts)).toBeCloseTo(voltsAt(await reported(page, "hovered")), 2);
  // The 2D field draws the robot at the hovered time, and goes back when the pointer leaves.
  await expect.poll(() => field.evaluate((c: HTMLCanvasElement) => c.toDataURL())).not.toBe(still);
  await page.mouse.move(box.x + box.width / 2, box.y - 60);
  await expect.poll(() => shownValue(volts)).toBeCloseTo(voltsAt(selected), 2);
  await expect.poll(() => field.evaluate((c: HTMLCanvasElement) => c.toDataURL())).toBe(still);

  // Booleans are a dot: the robot is enabled from 3 s.
  const enabled = await listRow(page, "Enabled");
  await expect(enabled.getByRole("img", { name: "true" })).toBeVisible();
  await page.mouse.move(await xAt(1), y);
  await expect(enabled.getByRole("img", { name: "false" })).toBeVisible();

  // Right-click deselects: no cursor, and the views follow the pointer.
  await page.mouse.click(await xAt(1), y, { button: "right" });
  await expect(graphTimes(page)).toHaveText(/^No time selected, hovered 1\.\d+s$/);
  await listRow(page, "BatteryVoltage");
  await page.mouse.move(await xAt(7.5), y);
  await expect.poll(async () => shownValue(volts)).toBeCloseTo(voltsAt(await reported(page, "hovered")), 2);
  // Clicking selects a time again.
  await page.mouse.click(await xAt(5), y);
  await expect(graphTimes(page)).toHaveText(/^Selected 5\.0\d+s/);

  // The timeline marks the hovered time too, and previews it.
  const strip = page.getByLabel(/^Log timeline/);
  const sb = (await strip.boundingBox())!;
  const atStrip = (s: number) => sb.x + (s / 30) * sb.width;
  await page.mouse.move(atStrip(7.5), sb.y + sb.height / 2);
  await expect(graphTimes(page)).toHaveText(/hovered 7\.\d+s/);
  await expect.poll(async () => shownValue(volts)).toBeCloseTo(voltsAt(await reported(page, "hovered")), 2);
  // Right-click on the timeline deselects too.
  await page.mouse.click(atStrip(7.5), sb.y + sb.height / 2, { button: "right" });
  await expect(graphTimes(page)).toHaveText(/^No time selected/);

  // Near the end of auto (18 s) the timeline snaps there, for lining a match video up by hand.
  await page.mouse.click(atStrip(18.08), sb.y + sb.height / 2);
  await expect(readout(page)).toHaveAccessibleName(/^Time 18\.00s/);
  await page.mouse.click(atStrip(12.1), sb.y + sb.height / 2);
  await expect(readout(page)).toHaveAccessibleName(/^Time 12\.1\ds/);

  // A table's rows preview their time when hovered; right-click on a row deselects.
  await page.getByLabel("Search signals").fill("BatteryVoltage");
  await page.getByRole("treeitem", { name: /BatteryVoltage$/ }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "New table" }).click();
  const table = page.getByRole("table", { name: "Table" });
  await page.mouse.move(box.x + box.width / 2, box.y - 60);
  const anyRow = table.getByRole("row").nth(3);
  const rowTime = (await anyRow.getByRole("cell").first().innerText()).trim();
  await anyRow.hover();
  await expect(graphTimes(page)).toHaveText(new RegExp(`hovered ${rowTime.replace(/[.+]/g, "\\$&")}`));
  await anyRow.click({ button: "right" });
  await expect(graphTimes(page)).toHaveText(/^No time selected/);
  expect(errors).toEqual([]);
});

test("←/→ step by AdvantageKit cycle, else 20 ms; the console previews and deselects; 1.5× playback", async ({ page }) => {
  const errors: string[] = [];
  await openStudio(page, errors, "cycles.wpilog", cycleLog());
  await expect(readout(page)).toHaveAccessibleName(/^Time 0\.00s/);
  for (const t of ["1.00", "1.13", "1.50", "1.71"]) {
    await page.keyboard.press("ArrowRight");
    await expect(readout(page)).toHaveAccessibleName(new RegExp(`^Time ${t.replace(".", "\\.")}s`));
  }
  await page.keyboard.press("ArrowLeft");
  await expect(readout(page)).toHaveAccessibleName(/^Time 1\.50s/);
  const angle = await listRow(page, "Arm/Angle");
  await expect(angle.locator("[data-value]")).toHaveText(/^30\b/);

  // The console (on the dashboard built for this log): hovering a line previews its time (the arm's angle
  // then); right-click deselects.
  const line = page.getByRole("log", { name: "Console messages" }).getByRole("button", { name: /Arm homing/ });
  await page.getByLabel("Search signals").fill("Arm/Angle");
  await line.hover();
  await expect(angle.locator("[data-value]")).toHaveText(/^10\b/);
  await line.click({ button: "right" });
  await expect(page.getByRole("log", { name: "Console messages" }).locator(".is-cursor")).toHaveCount(0);

  // 1.5× is a playback speed.
  await page.getByLabel("Playback speed").selectOption("1.5");
  await expect(page.getByLabel("Playback speed")).toHaveValue("1.5");
  expect(errors).toEqual([]);
});

test("a log without AdvantageKit cycles steps 20 ms; the line graph pans on drag and selects on Shift-drag", async ({ page }) => {
  const errors: string[] = [];
  await openStudio(page, errors, "q12.wpilog", studioMatchLog());
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(readout(page)).toHaveAccessibleName(/^Time 0\.04s/);

  const plot = pane(page, "Line graph").getByLabel("Line graph plot");
  const box = (await plot.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.keyboard.press("Control+Backslash");
  const strip = page.getByLabel(/^Log timeline/);
  await expect(strip).toHaveAttribute("aria-label", "Log timeline, showing 3.00s to 29.00s");
  // Dragging pans (no selection), as in AdvantageScope.
  await page.mouse.move(box.x + box.width * 0.6, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.4, y, { steps: 8 });
  await page.mouse.up();
  await expect(strip).not.toHaveAttribute("aria-label", "Log timeline, showing 3.00s to 29.00s");
  await expect(page.getByRole("status", { name: "Selection" })).toBeHidden();
  // Shift-drag selects a span and shows its stats.
  await page.keyboard.down("Shift");
  await page.mouse.move(box.x + box.width * 0.3, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, y, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(page.getByRole("status", { name: "Selection" })).toContainText("Δt");
  expect(errors).toEqual([]);
});

test("live: scrolling the line graph back to the newest data follows it again", async ({ page }) => {
  const robot = await startFakeNT4({ port: 0 });
  try {
    await page.goto("/");
    await page.getByRole("button", { name: "Studio", exact: true }).click();
    await page.getByLabel("Robot address").fill(`localhost:${robot.port}`);
    await page.getByLabel("Live robot").getByRole("button", { name: "Connect" }).click();
    await expect(page.getByLabel("Live robot")).toContainText("Streaming from 127.0.0.1");
    await page.getByRole("button", { name: "Line graph", exact: true }).click();
    const graph = pane(page, "Line graph");
    await expect(graph).toBeVisible();
    const back = page.getByRole("button", { name: "Back to live" });
    // "Streaming" shows once connected, before the first values arrive; until then there's no log to seek in
    // and Shift+← does nothing. The seek buttons turn on with the first data.
    await expect(page.getByRole("button", { name: "Back 5 seconds" })).toBeEnabled();
    await page.keyboard.press("Shift+ArrowLeft");
    await expect(back).toBeVisible();
    const box = (await graph.getByLabel("Line graph plot").boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(2000, 0);
    await expect(back).toBeHidden();
  } finally {
    await robot.close();
  }
});

/** A log with `n` signals (numbers, booleans and text, 600 records each). */
function wideLog(n: number): Buffer {
  const log = new LiveLog("wide.wpilog");
  const ids = Array.from({ length: n }, (_, i) => {
    const type = i % 3 === 0 ? "boolean" : i % 3 === 1 ? "double" : "string";
    return { id: log.entry(`/RealOutputs/Group${Math.floor(i / 50)}/Signal${i}`, type), type };
  });
  for (let k = 0; k < 600; k++) {
    const t = us(k / 20);
    for (const [i, { id, type }] of ids.entries()) log.append(id, t, encodeValue(type, type === "boolean" ? (k + i) % 7 < 3 : type === "double" ? Math.sin(k / 10 + i) * 100 : `state ${(k + i) % 5}`)!);
  }
  return Buffer.from(log.bytes());
}

test("the signal list's values stay fast on a 3,000-signal log", async ({ page }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  await openStudio(page, errors, "wide.wpilog", wideLog(3000));
  // Every signal matches the search: the list is as long as it gets, with values on every row on screen.
  await page.getByLabel("Search signals").fill("Signal");
  await expect(page.getByRole("treeitem").first()).toBeVisible();
  const list = page.getByRole("tree", { name: "Signal list" });
  // What keeps a hover cheap, whatever the computer's speed: only the rows on screen exist (each reads its own
  // value at the hovered time), never one per signal. Counted, not timed: a busy CI runner can't make it fail.
  const onScreen = await list.evaluate((el) => Math.ceil(el.clientHeight / 29));
  const rows = () => page.getByRole("treeitem").count();
  expect(await rows(), "rows on screen, not 3,000").toBeLessThanOrEqual(onScreen + 24);
  // Sweep the pointer across the graph's plot: the rows on screen show the value at each hovered time, and the
  // list never grows past a screenful while it does.
  const plot = pane(page, "Line graph").getByLabel("Line graph plot");
  await expect(plot).toBeVisible();
  const values = () => list.evaluate((el) => el.textContent ?? "");
  const box = (await plot.boundingBox())!;
  const seen = new Set<string>();
  let most = 0;
  for (let i = 0; i < 6; i++) {
    await page.mouse.move(box.x + 60 + ((box.width - 120) * i) / 5, box.y + box.height / 2);
    await expect.poll(async () => (seen.has(await values()) ? "same" : "new"), { message: `values at hover ${i}` }).toBe("new");
    seen.add(await values());
    most = Math.max(most, await rows());
  }
  expect(most, "still only the rows on screen while hovering").toBeLessThanOrEqual(onScreen + 24);
  expect(errors).toEqual([]);
});
