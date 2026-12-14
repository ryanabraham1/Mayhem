import { expect, test, type Page } from "@playwright/test";
import { studioMatchLog } from "./studioMatchLog";

// Dashboard tabs: locking (what a lock refuses, and what it doesn't), duplicating, and panes that crash.

const pane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const tab = (page: Page, name: RegExp) => page.getByRole("tablist", { name: "Dashboards" }).getByRole("tab", { name });

async function openStudio(page: Page, errors: string[]) {
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByLabel("Open log file").setInputFiles({ name: "q12.wpilog", mimeType: "application/octet-stream", buffer: studioMatchLog() });
  await page.getByRole("button", { name: "Build from this log" }).click();
  await expect(pane(page, "Line graph")).toBeVisible();
}

async function tabMenu(page: Page, item: string, role: "menuitem" | "menuitemradio" = "menuitem") {
  await page.getByRole("button", { name: "Main options" }).click();
  await page.getByRole(role, { name: item, exact: true }).click();
}

/** Adds a view from the toolbar's Add view menu. */
/** Adds a view from the Add view menu; the 2D and 3D field are its one Field view, switched in the pane's header. */
async function addView(page: Page, name: string) {
  const field = name === "2D field" || name === "3D field";
  await page.getByRole("button", { name: "Add view" }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: field ? "Field" : name }).click();
  if (name === "3D field") await page.locator(".st-pane.is-focused").getByRole("group", { name: "Field view" }).getByRole("button", { name: "3D" }).click();
}

test("a locked dashboard unlocks, recolors and moves to a folder, refuses pane edits with a notice, and still takes view changes", async ({ page }) => {
  const errors: string[] = [];
  await openStudio(page, errors);
  await tabMenu(page, "Lock");
  await expect(tab(page, /Main Locked/)).toBeVisible();

  // Pane edits are refused, and the page says why.
  await page.getByRole("button", { name: "Line graph options" }).click();
  await page.getByRole("menuitem", { name: "Show as table" }).click();
  await expect(page.getByRole("status", { name: "Notice" })).toHaveText(/This dashboard is locked/);
  await expect(pane(page, "Line graph")).toBeVisible();
  await expect(pane(page, "Table")).toHaveCount(0);

  // Looking at it differently is not an edit: hiding a signal works without a notice.
  await expect(page.getByRole("status", { name: "Notice" })).toHaveCount(0, { timeout: 6000 });
  await pane(page, "Line graph").getByRole("button", { name: /^Hide .*BatteryVoltage/ }).click();
  await expect(pane(page, "Line graph").getByRole("button", { name: /^Show .*BatteryVoltage/ })).toBeVisible();
  await expect(page.getByRole("status", { name: "Notice" })).toHaveCount(0);

  // The tab itself: color and folder change while locked.
  await tabMenu(page, "Color #e5534b", "menuitemradio");
  await page.getByRole("button", { name: "Main options" }).click();
  await expect(page.getByRole("menuitemradio", { name: "Color #e5534b" })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await tabMenu(page, "Move to new folder");
  await expect(page.getByRole("tablist", { name: "Dashboards" }).getByText("Folder", { exact: true })).toBeVisible();
  await expect(tab(page, /Main Locked/)).toBeVisible();

  // Unlock, and the same edit goes through.
  await tabMenu(page, "Unlock");
  await expect(tab(page, /^Main Main options$/)).toBeVisible();
  await page.getByRole("button", { name: "Line graph options" }).click();
  await page.getByRole("menuitem", { name: "Show as table" }).click();
  await expect(pane(page, "Table")).toBeVisible();
  expect(errors).toEqual([]);
});

test("a duplicated dashboard has its own panes, so popping one out shows the copy's pane", async ({ page }) => {
  const errors: string[] = [];
  await openStudio(page, errors);
  await tabMenu(page, "Duplicate");
  await tab(page, /^Main copy/).click();
  await page.getByRole("button", { name: "Line graph options" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByLabel("Pane name").fill("Copy graph");
  await page.keyboard.press("Enter");
  await expect(pane(page, "Copy graph")).toBeVisible();

  const opened = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Copy graph options" }).click();
  await page.getByRole("menuitem", { name: /^Pop out into a window/ }).click();
  const popup = await opened;
  await expect(pane(popup, "Copy graph")).toBeVisible();
  await popup.close();

  // The original keeps its own pane.
  await tab(page, /^Main Main options$/).click();
  await expect(pane(page, "Line graph")).toBeVisible();
  expect(errors).toEqual([]);
});

test("a pane whose view crashes shows the error in that pane with Retry, and the rest of Studio keeps working", async ({ page }) => {
  const errors: string[] = [];
  // The 3D field's code can't load (offline after an update, say), so its view throws as it renders.
  await page.route(/Field3D[^/]*\.(js|tsx)(\?|$)/, (route) => route.abort());
  await openStudio(page, errors);
  await addView(page, "3D field");
  const broken = pane(page, "3D field");
  await expect(broken.getByRole("alert")).toContainText("This view stopped working");
  await expect(broken.getByRole("button", { name: "Retry" })).toBeVisible();
  // The other panes and the toolbar still work.
  await expect(pane(page, "Line graph")).toBeVisible();
  await expect(pane(page, "2D field")).toBeVisible();
  await broken.getByRole("button", { name: "Retry" }).click();
  await expect(broken.getByRole("alert")).toBeVisible();
  await addView(page, "Console");
  await expect(pane(page, "Console")).toBeVisible();
  expect(errors).toEqual([]);
});
