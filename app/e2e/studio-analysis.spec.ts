import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { analysisLog } from "./studioAnalysisLog.ts";

// The line graph's axes, units, derivatives and line styles; statistics; the table; the console. A 20 s log with
// units from metadata, struct types and name suffixes, a shooter setpoint and measurement, WPILib alerts, ANSI
// console text and the driver station's enabled/autonomous flags.

const pane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
/** Screenshots go next to the test output, or to STUDIO_SHOTS when set (for a person to look at). */
const shotPath = (name: string) => (process.env.STUDIO_SHOTS ? join(process.env.STUDIO_SHOTS, name) : test.info().outputPath(name));

async function openLog(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByLabel("Open log file").setInputFiles({ name: "analysis.wpilog", mimeType: "application/octet-stream", buffer: Buffer.from(analysisLog()) });
  await expect(page.getByRole("complementary", { name: "Signals" }).getByRole("status").filter({ hasText: "analysis.wpilog" })).toBeVisible();
  await page.getByRole("button", { name: "Build from this log" }).click();
  await expect(pane(page, "Line graph")).toBeVisible();
  return errors;
}

/** Drags a signal from the signal list onto a pane. */
async function addSignal(page: Page, target: Locator, search: string, name: string) {
  await page.getByLabel("Search signals").fill(search);
  // Search results are listed by their full name.
  await page.getByRole("treeitem", { name: new RegExp(`/${name}$`) }).first().dragTo(target);
  await page.getByLabel("Search signals").fill("");
}

const chipNames = (graph: Locator) => graph.getByRole("listitem").evaluateAll((els) => els.map((e) => e.querySelector("button")?.getAttribute("aria-label") ?? ""));

async function chipMenu(page: Page, chip: Locator, item: string) {
  await chip.click({ button: "right" });
  await page.getByRole("menu").getByText(item, { exact: true }).click();
}

/** Presses a playback key with nothing focused (keys typed into a field don't move the cursor). */
async function seek(page: Page, key: "Home" | "End") {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press(key);
}

test("line graph: units on chips and axes, unit switching, conversions, axis lock and range, derivatives, styles, alerts, chip order", async ({ page }) => {
  const errors = await openLog(page);
  const graph = pane(page, "Line graph");
  await addSignal(page, graph, "Battery", "Battery");
  await addSignal(page, graph, "PositionDegrees", "PositionDegrees");
  await addSignal(page, graph, "VelocityRadPerSec", "VelocityRadPerSec");
  await addSignal(page, graph, "State", "State");
  await addSignal(page, graph, "errors", "errors");

  // Units come from metadata ("volts"), the name suffix (Degrees, RadPerSec), and show on each chip.
  const arm = graph.getByRole("button", { name: "Hide Arm/PositionDegrees" });
  await seek(page, "Home");
  await expect(graph.getByRole("button", { name: "Hide Battery" })).toContainText("12.5 V");
  await expect(graph.getByRole("button", { name: "Hide Drive/VelocityRadPerSec" })).toContainText("2 rad/s");
  // Fields with different units on one axis: the axis lists them instead of converting.
  const axis = graph.getByRole("button", { name: "Left axis options" });
  await expect(axis).toContainText("V");
  await expect(axis).toContainText("rad/s");

  // Chips reorder by dragging: the arm (added last) goes in front of Battery.
  const armFirst = async () => (await chipNames(graph)).indexOf("Hide Arm/PositionDegrees") < (await chipNames(graph)).indexOf("Hide Battery");
  expect(await armFirst()).toBe(false);
  await graph.getByRole("listitem").filter({ hasText: "Arm/PositionDegrees" }).dragTo(graph.getByRole("listitem").filter({ hasText: "Battery" }), { targetPosition: { x: 4, y: 8 } });
  await expect.poll(armFirst).toBe(true);
  // … and back with the menu.
  await chipMenu(page, graph.getByRole("listitem").filter({ hasText: "Arm/PositionDegrees" }), "Move right");
  await expect.poll(armFirst).toBe(false);

  // With only the arm on the left axis, the axis takes its unit, and switching to rotations converts it.
  await chipMenu(page, graph.getByRole("listitem").filter({ hasText: "Battery" }), "Remove");
  await chipMenu(page, graph.getByRole("listitem").filter({ hasText: "VelocityRadPerSec" }), "Remove");
  await expect(axis).toHaveText(/°/);
  await seek(page, "End");
  await expect(arm).toContainText("180 °");
  await axis.click();
  await expect(page.getByRole("menu").getByText("Angle units")).toBeVisible();
  await page.getByRole("menu").getByText("Rotations (rot)").click();
  await expect(axis).toHaveText(/rot/);
  await expect(arm).toContainText("0.5 rot");

  // Edit range locks the axis; Enter applies.
  await axis.click();
  await page.getByRole("menu").getByText("Edit range…").click();
  const range = page.getByRole("dialog", { name: "Left axis range" });
  await range.getByLabel("Minimum").fill("0");
  await range.getByLabel("Maximum").fill("0.4");
  await range.getByLabel("Maximum").press("Enter");
  await expect(range).toBeHidden();
  await expect(axis).toHaveAttribute("title", /locked/);
  await axis.click();
  await page.getByRole("menu").getByText("Unlock axis (fit to data)").click();
  await expect(axis).not.toHaveAttribute("title", /locked/);

  // Scrolling over the axis zooms (and locks) it; double-clicking the axis fits it again.
  const plot = graph.getByLabel("Line graph plot");
  const box = (await plot.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.wheel(0, -200);
  await expect(axis).toHaveAttribute("title", /locked/);
  await page.mouse.dblclick(box.x + 20, box.y + box.height / 2);
  await expect(axis).not.toHaveAttribute("title", /locked/);

  // A manual conversion: degrees to radians with a 2:1 gear ratio.
  await axis.click();
  await page.getByRole("menu").getByText("Edit conversion…").click();
  const conv = page.getByRole("dialog", { name: "Left axis unit conversion" });
  await conv.getByLabel("Unit type").selectOption("angle");
  await conv.getByLabel("From unit").selectOption("degrees");
  await conv.getByLabel("To unit").selectOption("radians");
  await conv.getByLabel("Extra factor").fill("2");
  await conv.getByRole("button", { name: "Apply" }).click();
  await expect(arm).toContainText(/6\.28\d* rad/);
  // It's remembered as a recent conversion; Reset goes back to the automatic unit.
  await axis.click();
  await expect(page.getByRole("menu").getByText(/^Recent: /)).toBeVisible();
  await page.getByRole("menu").getByText("Reset units").click();
  await expect(arm).toContainText("180 °");

  // Derivative from the chip menu: the name says d/dt and the unit is per second.
  await chipMenu(page, arm, "Derivative (d/dt)");
  const rate = graph.getByRole("button", { name: "Hide d/dt Arm/PositionDegrees" });
  await expect(rate).toContainText(/9(\.0+)? °\/s/);
  await expect(axis).toHaveText(/°\/s/);
  // The axis menu switches every field on the axis: integral, then plain values.
  await axis.click();
  await page.getByRole("menu").getByText("Integrate (∫ dt)").click();
  await expect(graph.getByRole("button", { name: "Hide ∫ Arm/PositionDegrees" })).toContainText("°·s");
  await axis.click();
  await page.getByRole("menu").getByText("Values").click();
  await expect(arm).toBeVisible();

  // Line styles and widths.
  await chipMenu(page, arm, "Points");
  await arm.click({ button: "right" });
  await expect(page.getByRole("menuitemcheckbox", { name: "Points" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemcheckbox", { name: "Very bold line" }).click();
  await arm.click({ button: "right" });
  await expect(page.getByRole("menuitemcheckbox", { name: "Very bold line" })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");

  // A string as a square-wave graph instead of stripes.
  const state = graph.getByRole("listitem").filter({ hasText: "Shooter/State" });
  await chipMenu(page, state, "Graph");
  await state.click({ button: "right" });
  await expect(page.getByRole("menuitemcheckbox", { name: "Graph" })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");

  // WPILib alerts draw as rows; the chip counts the active ones at the cursor (an error 4–12 s, a warning from 6 s).
  const alerts = graph.getByRole("button", { name: "Hide Alerts/errors" });
  await expect(alerts).toContainText("1 active");
  await page.getByRole("region", { name: "Console" }).getByLabel("Jump to time").fill("7");
  await page.getByRole("region", { name: "Console" }).getByLabel("Jump to time").press("Enter");
  await expect(alerts).toContainText("2 active");

  // Screenshots: derivative on the graph, the axis menu open, light then dark.
  await chipMenu(page, arm, "Derivative (d/dt)");
  await chipMenu(page, rate, "Normal line");
  await axis.click();
  await page.screenshot({ path: shotPath("analysis-graph-light.png") });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await axis.click();
  await page.screenshot({ path: shotPath("analysis-graph-dark.png") });
  await page.keyboard.press("Escape");

  // Clear all empties the graph.
  await chipMenu(page, rate, "Clear all");
  await expect(graph.getByRole("listitem")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("statistics: time ranges, measures, reference and error, histogram range and step", async ({ page }) => {
  const errors = await openLog(page);
  await page.getByRole("button", { name: "Add view" }).click();
  await page.getByRole("menuitem", { name: "Statistics" }).click();
  const stats = pane(page, "Statistics");
  await addSignal(page, stats, "Setpoint", "Setpoint");
  await addSignal(page, stats, "Measured", "Measured");

  await stats.getByLabel("Time range").selectOption("full");
  const table = stats.getByRole("table", { name: "Statistics" });
  await expect(table.getByRole("columnheader").first()).toHaveText("Full log");
  for (const measure of ["Median", "Mode", "Geometric mean", "Harmonic mean", "Quadratic mean", "Median abs. deviation", "Interquartile range", "Skewness"])
    await expect(table.getByRole("cell", { name: measure, exact: true })).toBeVisible();
  const mean = table.getByRole("row").filter({ has: page.getByRole("cell", { name: "Mean", exact: true }) });
  await expect(mean.getByRole("cell").nth(1)).toHaveText(/^(44\.9|45)/);

  // The setpoint becomes the reference; the measurement is measured against it.
  await chipMenu(page, stats.getByRole("listitem").filter({ hasText: "Setpoint" }), "Reference (setpoint)");
  await chipMenu(page, stats.getByRole("listitem").filter({ hasText: "Measured" }), "Error vs Shooter/Setpoint");
  await expect(table.getByRole("columnheader", { name: "Shooter/Measured − Shooter/Setpoint" })).toBeVisible();
  // The reference itself is not a column (as in AdvantageScope): only its error.
  await expect(mean.getByRole("cell").nth(1)).toHaveText(/^[-−]2$/);
  await chipMenu(page, stats.getByRole("listitem").filter({ hasText: "Measured" }), "Absolute error vs Shooter/Setpoint");
  await expect(mean.getByRole("cell").nth(1)).toHaveText("2");

  // Autonomous only: the flags are logged every 2 s, so auto runs 2–6 s, 201 samples at 50 Hz.
  await stats.getByLabel("Time range").selectOption("auto");
  await expect(stats).toContainText("201 samples");
  await expect(table.getByRole("columnheader").first()).toHaveText("Autonomous");

  // Histogram range and step, and back to automatic.
  await stats.getByLabel("Histogram min").fill("20");
  await stats.getByLabel("Histogram max").fill("70");
  await stats.getByLabel("Histogram step").fill("5");
  await stats.getByLabel("Histogram step").press("Enter");
  await expect(stats.getByLabel("Histogram step")).toHaveValue("5");
  await stats.getByLabel("Time range").selectOption("full");
  await chipMenu(page, stats.getByRole("listitem").filter({ hasText: "Measured" }), "Independent");
  await page.screenshot({ path: shotPath("analysis-stats-light.png") });
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await page.screenshot({ path: shotPath("analysis-stats-dark.png") });
  await stats.getByRole("button", { name: "Auto" }).click();
  await expect(stats.getByLabel("Histogram step")).toHaveValue("");
  expect(errors).toEqual([]);
});

test("table: only changes, jump to a time and to the cursor, columns reorder by dragging", async ({ page }) => {
  const errors = await openLog(page);
  await page.getByRole("button", { name: "Add view" }).click();
  await page.getByRole("menuitem", { name: "Table" }).click();
  const table = pane(page, "Table");
  await addSignal(page, table, "Setpoint", "Setpoint");
  await addSignal(page, table, "State", "State");

  // Only changes (the default): a row only where a value changes.
  await expect(table.getByText(/^\d{1,2} rows$/)).toBeVisible();
  await table.getByLabel("Only changes").uncheck();
  await expect(table).toContainText("1,001 rows");
  await table.getByLabel("Only changes").check();

  // Jump to a time moves the cursor there.
  await table.getByLabel("Jump to time").fill("10");
  await table.getByLabel("Jump to time").press("Enter");
  await expect(page.getByLabel("Timeline", { exact: true })).toContainText("10.00s");
  await expect(table.locator(".st-table-row.is-cursor")).toContainText("60");
  await table.getByLabel("Jump to time").fill("");
  await expect(table.getByRole("button", { name: "Jump to cursor" })).toBeVisible();

  // Drag the State column in front of Setpoint; the menu moves it back.
  const headers = () => table.getByRole("columnheader").allInnerTexts();
  await expect.poll(headers).toEqual(["Time", "Shooter/Setpoint", "Shooter/State"]);
  await table.getByRole("columnheader", { name: "Shooter/State" }).dragTo(table.getByRole("columnheader", { name: "Shooter/Setpoint" }), { targetPosition: { x: 4, y: 8 } });
  await expect.poll(headers).toEqual(["Time", "Shooter/State", "Shooter/Setpoint"]);
  await table.getByRole("columnheader", { name: "Shooter/State" }).click({ button: "right" });
  await page.getByRole("menu").getByText("Move right").click();
  await expect.poll(headers).toEqual(["Time", "Shooter/Setpoint", "Shooter/State"]);

  await table.getByLabel("Jump to time").fill("5");
  await table.getByLabel("Jump to time").press("Enter");
  await page.screenshot({ path: shotPath("analysis-table-light.png") });
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await page.screenshot({ path: shotPath("analysis-table-dark.png") });
  expect(errors).toEqual([]);
});

test("console: ANSI colors, alerts, ! filter, Ctrl+F, save as a text file", async ({ page }) => {
  const errors = await openLog(page);
  const console = pane(page, "Console");
  // ANSI escapes render as colors, not as raw codes.
  await expect(console).toContainText("ERROR Shooter stalled");
  await expect(console).not.toContainText("[31m");
  await expect(console.locator("[class*='st-ansi-f']").first()).toBeVisible();
  // WPILib alerts appear as they are raised and cleared.
  await expect(console).toContainText("Shooter motor disconnected");

  // ! hides matching lines.
  const filter = console.getByLabel("Filter messages");
  await filter.fill("!OK");
  await expect(console).not.toContainText("OK cycle");
  await expect(console).toContainText("ERROR Shooter stalled");
  await console.getByRole("button", { name: "Clear filter" }).click();
  await expect(console).toContainText("OK cycle");

  // Ctrl+F focuses the filter.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+f");
  await expect(filter).toBeFocused();
  await filter.fill("cycle");

  // Save writes the shown lines, without escape codes.
  const download = page.waitForEvent("download");
  await console.getByRole("button", { name: "Save console as text file" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("analysis-console.txt");
  const text = readFileSync((await file.path())!, "utf8");
  expect(text).toContain("OK cycle 0");
  expect(text).not.toContain("Shooter stalled");
  expect(text).not.toContain("\u001b[");
  expect(errors).toEqual([]);
});
