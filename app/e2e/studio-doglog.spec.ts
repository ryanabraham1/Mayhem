import { expect, test, type Page } from "@playwright/test";
import { doglogLog } from "./studioDoglogLog";

// What Studio shares with DogLog Studio: computed entries (DogLog's logged formulas and the person's own), each
// signal's value at the cursor, undo/redo and reopening dashboards, graphs following the cursor, and alerts
// marked on the timeline.

const pane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const timeline = (page: Page) => page.getByLabel("Timeline", { exact: true });
const cursor = (page: Page) => timeline(page).getByRole("button", { name: /^Time / });
const row = (page: Page, name: string) => page.getByRole("treeitem", { name, exact: true });
const notice = (page: Page) => page.getByRole("status", { name: "Notice" });

async function openStudio(page: Page, errors: string[]) {
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByLabel("Open log file").setInputFiles({ name: "doglog.wpilog", mimeType: "application/octet-stream", buffer: Buffer.from(doglogLog()) });
  await page.getByRole("button", { name: "Build from this log" }).click();
  await expect(pane(page, "Line graph")).toBeVisible();
}

/** Moves the cursor with the keyboard, outside any text field. */
async function keys(page: Page, ...presses: string[]) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (const k of presses) await page.keyboard.press(k);
}

test("computed entries: DogLog's formulas are graphed like logged entries, problems show inline, and new ones are saved with the dashboard", async ({ page }) => {
  const errors: string[] = [];
  await openStudio(page, errors);
  await keys(page, "Home", "Shift+ArrowRight");
  await expect(cursor(page)).toContainText("5.00s");

  // Each row shows its value at the cursor, with its unit; computed entries are marked and calculated.
  await page.getByLabel("Search signals").fill("Robot");
  await expect(row(page, "/Robot/Shooter/Setpoint")).toContainText("3000 rpm");
  await expect(row(page, "/Robot/Shooter/State")).toContainText('"SpinUp"');
  await expect(row(page, "/Robot/Shooter/Error")).toContainText("1875 rpm");
  await expect(row(page, "/Robot/Shooter/Error").getByLabel("Computed entry")).toBeVisible();
  await expect(row(page, "/Robot/Shooter/AtSpeed")).toContainText("false");
  await expect(row(page, "/Robot/Drive/Pose")).toContainText("(3, 4, 0.52)");
  await expect(row(page, "/Robot/Drive/Pose")).toContainText("Pose2d");
  // A formula with a mistake has no values; the problem is on the row and in its details.
  await expect(row(page, "/Robot/Shooter/ErrorPct").getByLabel("Can't be calculated: The formula ends too early.")).toBeVisible();
  await row(page, "/Robot/Shooter/ErrorPct").hover();
  await expect(page.getByRole("tooltip")).toContainText("Shooter.Error / Shooter.Setpoint *");
  await expect(page.getByRole("tooltip")).toContainText("The formula ends too early.");

  // Values follow the cursor (and the pointer over a graph).
  await keys(page, "End");
  await expect(row(page, "/Robot/Shooter/Error")).toContainText("0 rpm");
  await expect(row(page, "/Robot/Shooter/AtSpeed")).toContainText("true");
  await keys(page, "Home", "Shift+ArrowRight");

  // A computed entry graphs like any other.
  await row(page, "/Robot/Shooter/Error").dragTo(pane(page, "Line graph"));
  await expect(pane(page, "Line graph")).toContainText("Shooter/Error");
  await expect(pane(page, "Line graph")).toContainText("rpm");

  // A new one: problems show as you type and block saving; the result previews at the cursor.
  await page.getByRole("button", { name: "New computed entry" }).click();
  const editor = page.getByRole("dialog", { name: "New computed entry" });
  await editor.getByLabel("Computed entry name").fill("/Robot/Shooter/ErrorRps");
  await editor.getByLabel("Computed entry unit").fill("rot/s");
  await editor.getByRole("textbox", { name: "Formula" }).fill("Robot.Shooter.Setpoint - Robot.Shooter.Measured +");
  await expect(editor.getByRole("status", { name: "Formula check" })).toHaveText(/The formula ends too early\./);
  await expect(editor.getByRole("button", { name: "Save" })).toBeDisabled();
  await editor.getByRole("textbox", { name: "Formula" }).fill("Robot.Shooter.Setpoint - Robot.Nope");
  await expect(editor.getByRole("status", { name: "Formula check" })).toContainText("`/Robot/Nope` isn't in this log.");
  await editor.getByRole("textbox", { name: "Formula" }).fill("Robot.Shooter.Setpoint - Robot.Shooter.Measured");
  await expect(editor.getByRole("status", { name: "Formula check" })).toContainText("At the cursor: 31.25 rot/s");
  await editor.getByRole("textbox", { name: "Formula" }).press("Control+Enter");
  await expect(editor).toBeHidden();
  await expect(row(page, "/Robot/Shooter/ErrorRps")).toContainText("31.25 rot/s");
  await expect(row(page, "/Robot/Shooter/ErrorRps").getByLabel("Computed entry defined in this dashboard")).toBeVisible();

  // Saving it is a dashboard edit: Ctrl+Z takes it away, Ctrl+Shift+Z puts it back, and so does the palette.
  await keys(page, "Control+z");
  await expect(row(page, "/Robot/Shooter/ErrorRps")).toHaveCount(0);
  await keys(page, "Control+Shift+z");
  await expect(row(page, "/Robot/Shooter/ErrorRps")).toBeVisible();
  await keys(page, "Control+k");
  await page.getByRole("dialog", { name: "Command palette" }).getByLabel("Command").fill("Undo the last change");
  await page.keyboard.press("Enter");
  await expect(row(page, "/Robot/Shooter/ErrorRps")).toHaveCount(0);
  await keys(page, "Control+y");
  await expect(row(page, "/Robot/Shooter/ErrorRps")).toBeVisible();

  // Its menu edits or deletes it (with Undo); a logged formula can be copied into a new one.
  await row(page, "/Robot/Shooter/ErrorRps").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete computed entry" }).click();
  await expect(row(page, "/Robot/Shooter/ErrorRps")).toHaveCount(0);
  await expect(notice(page)).toContainText("Deleted computed entry /Robot/Shooter/ErrorRps.");
  await notice(page).getByRole("button", { name: "Undo" }).click();
  await expect(row(page, "/Robot/Shooter/ErrorRps")).toContainText("31.25 rot/s");
  await row(page, "/Robot/Shooter/ErrorRps").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Edit computed entry…" }).click();
  const edit = page.getByRole("dialog", { name: "Edit computed entry" });
  await edit.getByLabel("Computed entry unit").fill("rpm");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(row(page, "/Robot/Shooter/ErrorRps")).toContainText("1875 rpm");
  await row(page, "/Robot/Shooter/Error").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy as new computed entry…" }).click();
  await expect(page.getByRole("dialog", { name: "New computed entry" }).getByRole("textbox", { name: "Formula" })).toHaveValue("abs(Shooter.Setpoint - Shooter.Measured)");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "New computed entry" })).toBeHidden();

  // Definitions belong to their dashboard: another dashboard doesn't have them.
  await page.getByRole("button", { name: "New dashboard" }).click();
  await page.getByRole("menuitem", { name: "Empty dashboard" }).click();
  await page.keyboard.press("Enter");
  await expect(row(page, "/Robot/Shooter/ErrorRps")).toHaveCount(0);
  await page.getByRole("tab", { name: /Main/ }).click();
  await expect(row(page, "/Robot/Shooter/ErrorRps")).toBeVisible();
  expect(errors).toEqual([]);
});

test("dashboards: undo and redo per dashboard, deleting says so and can be undone or reopened later, locked ones refuse", async ({ page }) => {
  const errors: string[] = [];
  await openStudio(page, errors);

  // A second dashboard with a table on it.
  await page.getByRole("button", { name: "New dashboard" }).click();
  await page.getByRole("menuitem", { name: "Empty dashboard" }).click();
  await page.getByLabel("Dashboard name").fill("Shooter");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await expect(pane(page, "Table")).toBeVisible();

  // Undo takes the table away; redo brings it back. The other dashboard's history is its own.
  await keys(page, "Control+z");
  await expect(pane(page, "Table")).toHaveCount(0);
  await keys(page, "Control+Shift+z");
  await expect(pane(page, "Table")).toBeVisible();
  await page.getByRole("tab", { name: /Main/ }).click();
  await page.getByRole("button", { name: "Close Line graph" }).click();
  await expect(pane(page, "Line graph")).toHaveCount(0);
  await keys(page, "Control+z");
  await expect(pane(page, "Line graph")).toBeVisible();
  // Building it from the log was an edit too.
  await keys(page, "Control+z");
  await expect(page.getByRole("button", { name: "Build from this log" })).toBeVisible();
  await keys(page, "Control+z");
  await expect(notice(page)).toContainText("Nothing to undo on this dashboard.");
  await keys(page, "Control+Shift+z");
  await expect(pane(page, "Line graph")).toBeVisible();
  await page.getByRole("tab", { name: /Shooter/ }).click();
  await expect(pane(page, "Table")).toBeVisible();

  // Deleting a dashboard says so, with Undo.
  await page.getByRole("button", { name: "Shooter options" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByRole("tab", { name: /Shooter/ })).toHaveCount(0);
  await expect(notice(page)).toContainText("Deleted “Shooter”.");
  await notice(page).getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("tab", { name: /Shooter/ })).toHaveAttribute("aria-selected", "true");
  await expect(pane(page, "Table")).toBeVisible();

  // Ctrl+Z right after deleting reopens it too.
  await page.getByRole("button", { name: "Shooter options" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByRole("tab", { name: /Shooter/ })).toHaveCount(0);
  await keys(page, "Control+z");
  await expect(page.getByRole("tab", { name: /Shooter/ })).toBeVisible();

  // Closed dashboards are kept across restarts: reopen from the + menu (or Ctrl+Alt+T).
  await page.getByRole("button", { name: "Shooter options" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.reload();
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByLabel("Open log file").setInputFiles({ name: "doglog.wpilog", mimeType: "application/octet-stream", buffer: Buffer.from(doglogLog()) });
  await expect(pane(page, "Line graph")).toBeVisible();
  await expect(page.getByRole("tab", { name: /Shooter/ })).toHaveCount(0);
  await page.getByRole("button", { name: "New dashboard" }).click();
  await page.getByRole("menuitem", { name: "Reopen closed dashboard" }).click();
  await expect(page.getByRole("tab", { name: /Shooter/ })).toHaveAttribute("aria-selected", "true");
  await expect(pane(page, "Table")).toBeVisible();
  await page.getByRole("button", { name: "Shooter options" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await keys(page, "Control+Alt+t");
  await expect(page.getByRole("tab", { name: /Shooter/ })).toBeVisible();

  // A locked dashboard doesn't change: undo says so and offers to unlock.
  await page.getByRole("button", { name: "Add view" }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Line graph" }).click();
  await page.getByRole("button", { name: "Shooter options" }).click();
  await page.getByRole("menuitem", { name: "Lock" }).click();
  await keys(page, "Control+z");
  await expect(notice(page)).toContainText("“Shooter” is locked, so it can't change.");
  await expect(pane(page, "Line graph")).toBeVisible();
  await notice(page).getByRole("button", { name: "Unlock" }).click();
  await keys(page, "Control+z");
  await expect(pane(page, "Line graph")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("timeline: graphs follow the cursor out of their range unless locked, and alerts are marked where they start", async ({ page }) => {
  const errors: string[] = [];
  await openStudio(page, errors);
  const strip = page.getByLabel(/^Log timeline/);
  const box = (await strip.boundingBox())!;
  const at = (s: number) => box.x + (s / 30) * box.width;
  const y = box.y + box.height / 2;

  // Zoom to 2–6 s.
  await page.keyboard.down("Shift");
  await page.mouse.move(at(2), y);
  await page.mouse.down();
  await page.mouse.move(at(6), y, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await keys(page, "z");
  await expect(page.getByLabel(/^Log timeline, showing [12]\.\d\ds to [56]\.\d\ds$/)).toBeVisible();
  const zoomed = (await strip.getAttribute("aria-label"))!;

  // Seeking inside the range leaves it; seeking outside pans it to center the cursor, keeping its width.
  await keys(page, "Shift+ArrowRight");
  await expect(cursor(page)).toContainText("5.00s");
  await expect(strip).toHaveAttribute("aria-label", zoomed);
  await keys(page, "Home");
  await expect(strip).not.toHaveAttribute("aria-label", zoomed);
  await expect(page.getByLabel(/^Log timeline, showing -0\.\d\ds to 3\.\d\ds$/)).toBeVisible();
  const atStart = (await strip.getAttribute("aria-label"))!;
  await keys(page, "ArrowRight");
  await expect(cursor(page)).toContainText("0.02s");
  await expect(strip).toHaveAttribute("aria-label", atStart);
  await keys(page, "End");
  await expect(page.getByLabel(/^Log timeline, showing 2[56]\.\d\ds to 30\.\d\ds$/)).toBeVisible();

  // Locked, the range stays put.
  await page.getByRole("button", { name: "Lock the graphs' time range" }).click();
  await expect(page.getByRole("button", { name: "Lock the graphs' time range" })).toHaveAttribute("aria-pressed", "true");
  const locked = (await strip.getAttribute("aria-label"))!;
  await keys(page, "Home");
  await expect(cursor(page)).toContainText("0.00s");
  await expect(strip).toHaveAttribute("aria-label", locked);
  await page.getByRole("button", { name: "Lock the graphs' time range" }).click();

  // DogLog's faults are WPILib alerts: each is marked where it becomes active, colored by level.
  const alerts = timeline(page).getByLabel("Alerts on the timeline");
  const error = alerts.getByRole("button", { name: "Error alert at 5.00s: Shooter motor disconnected" });
  await expect(error).toHaveClass(/is-error/);
  await expect(alerts.getByRole("button", { name: "Warning alert at 20.00s: Battery low" })).toHaveClass(/is-warning/);
  await expect(alerts.getByRole("button", { name: "Info alert at 1.00s: Vision ready" })).toHaveClass(/is-info/);
  // Hover for the text and how long it lasted; click to go there (the graphs follow).
  await error.hover();
  await expect(page.getByRole("tooltip")).toContainText("Shooter motor disconnected");
  await expect(page.getByRole("tooltip")).toContainText("5.00s – 9.00s");
  await alerts.getByRole("button", { name: "Warning alert at 20.00s: Battery low" }).click();
  await expect(cursor(page)).toContainText("20.00s");
  await expect(page.getByLabel(/^Log timeline, showing 1[78]\.\d\ds to 2[12]\.\d\ds$/)).toBeVisible();
  expect(errors).toEqual([]);
});
