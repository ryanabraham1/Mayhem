import { expect, test, type Page } from "@playwright/test";
import { studioMatchLog } from "./studioMatchLog";

// Studio's panes as DogLog's widgets: a header with settings, split right/down, maximize and close; one Field
// view switched between 2D and 3D in its header; sources that hide for more room; the signal list's checkboxes
// that put signals on the selected pane (greyed out where it can't show them); open and connect on the right.

const pane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

async function openLog(page: Page, errors: string[]) {
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByLabel("Open log file").setInputFiles({ name: "q12.wpilog", mimeType: "application/octet-stream", buffer: studioMatchLog() });
  await page.getByRole("button", { name: "New dashboard" }).click();
  await page.getByRole("menuitem", { name: "Empty dashboard" }).click();
  await page.keyboard.press("Enter");
}

async function addView(page: Page, name: string) {
  await page.getByRole("button", { name: "Add view" }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: new RegExp(`^${name}`) }).click();
}

test("before a log is open the right panel opens a file or connects to a robot, and the empty library stays closed", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  const right = page.getByRole("complementary", { name: "Signals" });
  await expect(right.getByRole("button", { name: "Open log…" })).toBeVisible();
  await expect(right.getByRole("textbox", { name: "Robot address" })).toBeVisible();
  await expect(right.getByRole("button", { name: "Connect" })).toBeVisible();
  // Studio's search-style fields draw one box: the app's base input border mustn't outrank them.
  expect(await right.getByRole("textbox", { name: "Robot address" }).evaluate((e) => getComputedStyle(e).borderTopWidth)).toBe("0px");
  await expect(page.getByRole("complementary", { name: "Library" })).toHaveCount(0);
  // The library is still a click away, without a second connect form.
  await page.getByRole("button", { name: "Show library" }).click();
  await expect(page.getByRole("complementary", { name: "Library" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Robot address" })).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("one Field view switches between 2D and 3D in its header", async ({ page }) => {
  const errors: string[] = [];
  await openLog(page, errors);
  await page.getByRole("button", { name: "Add view" }).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: /^Field/ })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /3D field/ })).toHaveCount(0);
  await menu.getByRole("menuitem", { name: /^Field/ }).click();
  const field = pane(page, "2D field");
  await expect(field.getByRole("heading", { name: "Field" })).toBeVisible();
  const toggle = field.getByRole("group", { name: "Field view" });
  await expect(toggle.getByRole("button", { name: "2D" })).toHaveAttribute("aria-pressed", "true");
  await toggle.getByRole("button", { name: "3D" }).click();
  const three = pane(page, "3D field");
  await expect(three).toBeVisible();
  await expect(three.getByRole("group", { name: "Field view" }).getByRole("button", { name: "3D" })).toHaveAttribute("aria-pressed", "true");
  await three.getByRole("group", { name: "Field view" }).getByRole("button", { name: "2D" }).click();
  await expect(pane(page, "2D field")).toBeVisible();
  expect(errors).toEqual([]);
});

test("a pane's header splits it right or down, opens its settings, maximizes, hides its sources and closes it", async ({ page }) => {
  const errors: string[] = [];
  await openLog(page, errors);
  await addView(page, "Line graph");
  const graph = pane(page, "Line graph");
  // Split right: a view picked from the menu goes beside it.
  await graph.getByRole("button", { name: "Split Line graph left and right" }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Table", exact: true }).click();
  const table = pane(page, "Table");
  const g = (await graph.boundingBox())!;
  const t = (await table.boundingBox())!;
  expect(t.x).toBeGreaterThan(g.x + g.width - 10);
  expect(Math.abs(t.y - g.y)).toBeLessThan(2);
  // Split down: below it.
  await graph.getByRole("button", { name: "Split Line graph top and bottom" }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Console", exact: true }).click();
  const console = pane(page, "Console");
  const c = (await console.boundingBox())!;
  const g2 = (await graph.boundingBox())!;
  expect(c.y).toBeGreaterThan(g2.y + g2.height - 10);
  expect(Math.abs(c.x - g2.x)).toBeLessThan(2);

  // Settings: the pane's options (rename, pop out, show as…).
  await graph.getByRole("button", { name: "Line graph options" }).click();
  await expect(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Sources: hidden for more room, shown again.
  await page.getByRole("complementary", { name: "Signals" }).getByRole("treeitem", { name: "SystemStats" }).click();
  await page.getByRole("checkbox", { name: "Show BatteryVoltage in Line graph" }).check();
  await expect(graph.getByRole("list", { name: "Signals in this pane" })).toBeVisible();
  const plot = graph.getByLabel("Line graph plot");
  const before = (await plot.boundingBox())!.height;
  await graph.getByRole("button", { name: "Hide Line graph sources" }).click();
  await expect(graph.getByRole("list", { name: "Signals in this pane" })).toBeHidden();
  await expect.poll(async () => (await plot.boundingBox())!.height).toBeGreaterThan(before + 20);
  await graph.getByRole("button", { name: "Show Line graph sources" }).click();
  await expect(graph.getByRole("list", { name: "Signals in this pane" })).toBeVisible();

  // Maximize, then back to where it was.
  await graph.getByRole("button", { name: "Maximize pane" }).click();
  await expect(table).toHaveCount(0);
  await graph.getByRole("button", { name: "Restore pane" }).click();
  await expect(table).toBeVisible();
  await expect.poll(async () => (await graph.boundingBox())!.width).toBeCloseTo(g2.width, -1);

  await table.getByRole("button", { name: "Close Table" }).click();
  await expect(table).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("the signal list's checkboxes put signals on the selected pane, greyed out where it can't show them", async ({ page }) => {
  const errors: string[] = [];
  await openLog(page, errors);
  await addView(page, "Line graph");
  await addView(page, "Field");
  const signals = page.getByRole("complementary", { name: "Signals" });
  await pane(page, "Line graph").getByRole("heading").click();
  await expect(signals.getByRole("status").filter({ hasText: "Checked signals show in" })).toContainText("Line graph");
  await signals.getByRole("textbox", { name: "Search signals" }).fill("Odometry/Robot");
  const robot = signals.getByRole("checkbox", { name: "Show /RealOutputs/Odometry/Robot in Line graph" });
  // A pose can't be graphed: its box is off limits, and says why.
  await expect(robot).toBeDisabled();
  await expect(robot).toHaveAttribute("title", "Line graph can't show Pose2d");
  await signals.getByRole("textbox", { name: "Search signals" }).fill("BatteryVoltage");
  const volts = signals.getByRole("checkbox", { name: "Show /SystemStats/BatteryVoltage in Line graph" });
  await volts.check();
  await expect(pane(page, "Line graph").getByRole("listitem").filter({ hasText: "BatteryVoltage" })).toBeVisible();
  await volts.uncheck();
  await expect(pane(page, "Line graph").getByRole("listitem")).toHaveCount(0);

  // Selecting the field: the pose goes there, a lone number doesn't (it would be a heading with no robot).
  await pane(page, "2D field").getByRole("heading").click();
  await expect(signals.getByRole("status").filter({ hasText: "Checked signals show in" })).toContainText("Field");
  await expect(signals.getByRole("checkbox", { name: "Show /SystemStats/BatteryVoltage in Field" })).toBeDisabled();
  await signals.getByRole("textbox", { name: "Search signals" }).fill("Odometry/Robot");
  await signals.getByRole("checkbox", { name: "Show /RealOutputs/Odometry/Robot in Field" }).check();
  await expect(pane(page, "2D field").getByText("Odometry/Robot")).toBeVisible();
  expect(errors).toEqual([]);
});

test("a dashboard with views shows its layout before a log is open", async ({ page }) => {
  const errors: string[] = [];
  await openLog(page, errors);
  await addView(page, "Line graph");
  await addView(page, "Field");
  // The app opens again with no log: the layout is on screen, empty, instead of the welcome card.
  await page.reload();
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await expect(pane(page, "Line graph")).toBeVisible();
  await expect(pane(page, "2D field")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Open a robot log" })).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "Signals" }).getByRole("button", { name: "Open log…" })).toBeVisible();
  expect(errors).toEqual([]);
});
