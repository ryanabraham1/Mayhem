import { expect, test, type Page } from "@playwright/test";
import { studioMatchLog } from "./studioMatchLog";

// Studio's layout: the toolbar's Add view menu, empty views that offer their signals, the Signals list's
// reveal and keyboard Add, the library's current-log-first order, and laptop-sized sidebars.

const pane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

async function openStudio(page: Page, errors: string[]) {
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByLabel("Open log file").setInputFiles({ name: "q12.wpilog", mimeType: "application/octet-stream", buffer: studioMatchLog() });
  await page.getByRole("button", { name: "Build from this log" }).click();
  await expect(pane(page, "Line graph")).toBeVisible();
}

/** A new empty dashboard, so the views a test adds are the only ones. */
async function emptyDashboard(page: Page) {
  await page.getByRole("button", { name: "New dashboard" }).click();
  await page.getByRole("menuitem", { name: "Empty dashboard" }).click();
  await page.keyboard.press("Enter");
}

/** Adds a view from the Add view menu; the 2D and 3D field are its one Field view, switched in the pane's header. */
async function addView(page: Page, name: string) {
  const field = name === "2D field" || name === "3D field";
  await page.getByRole("button", { name: "Add view" }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: field ? "Field" : name }).click();
  if (name === "3D field") await page.locator(".st-pane.is-focused").getByRole("group", { name: "Field view" }).getByRole("button", { name: "3D" }).click();
}

test("the toolbar's Add view menu lists every view with its shortcut, and a locked dashboard can't take one", async ({ page }) => {
  const errors: string[] = [];
  await openStudio(page, errors);
  await emptyDashboard(page);
  await page.getByRole("button", { name: "Add view" }).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText([/Line graph/, /^Field/, /Table/, /Console/, /Statistics/, /Swerve/, /Mechanism/, /Joysticks/, /Metadata/, /Video/, /Cameras/, /Points/]);
  await expect(menu.getByRole("menuitem", { name: "Statistics" })).toContainText("Alt+S");
  // Keyboard: the menu opens focused on its first view; arrows move, Enter adds.
  await expect(menu.getByRole("menuitem", { name: "Line graph" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(pane(page, "2D field")).toBeVisible();
  // Ctrl+T opens the same menu.
  await page.keyboard.press("Control+t");
  await expect(page.getByRole("menu").getByRole("menuitem", { name: "Table" })).toBeVisible();
  await page.keyboard.press("Escape");

  // The tab's + makes a dashboard, not a view; a locked dashboard takes no new views.
  await expect(page.getByRole("button", { name: "New dashboard" })).toHaveAttribute("title", "New dashboard");
  await page.getByRole("tab", { selected: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Lock" }).click();
  await expect(page.getByRole("button", { name: "Add view" })).toBeDisabled();
  // Search is "Commands" now, still Ctrl+K.
  await page.getByRole("button", { name: "Commands" }).click();
  await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("empty views offer the signals they can show: pick one by click or by keyboard, and the offer goes away", async ({ page }) => {
  const errors: string[] = [];
  await openStudio(page, errors);
  await emptyDashboard(page);

  // Swerve: module states first, then a rotation or chassis speeds as optional inputs.
  await addView(page, "Swerve");
  const swerve = pane(page, "Swerve");
  const offer = swerve.getByRole("button", { name: "Drop module states or choose signals" });
  await expect(offer).toBeVisible();
  // It sits under the drawing, not over it.
  const plot = (await swerve.getByLabel("Swerve module states").boundingBox())!;
  expect((await offer.boundingBox())!.y).toBeGreaterThanOrEqual(plot.y + plot.height - 1);
  await offer.click();
  const picker = page.getByRole("menu");
  await expect(picker.getByRole("group", { name: "Module states" }).getByRole("menuitem")).toHaveText(["/RealOutputs/SwerveStates/Measured"]);
  await expect(picker.getByRole("group", { name: "Optional: rotation or chassis speeds" }).getByRole("menuitem")).toContainText(["/RealOutputs/Odometry/Robot", "/RealOutputs/SwerveChassisSpeeds/Measured"]);
  await picker.getByRole("menuitem", { name: "/RealOutputs/SwerveStates/Measured" }).click();
  await expect(swerve.getByRole("button", { name: "Hide SwerveStates/Measured" })).toBeVisible();
  await expect(offer).toHaveCount(0);

  // 2D field, by keyboard: Tab to the offer, Enter opens the poses, Enter picks the first.
  await addView(page, "2D field");
  const field = pane(page, "2D field");
  const fieldOffer = field.getByRole("button", { name: "Drop a pose here or choose a signal" });
  await fieldOffer.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu").getByRole("group", { name: "Poses" }).getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(field.getByRole("listitem", { name: "Odometry/Robot, Robot" })).toBeVisible();
  await expect(fieldOffer).toHaveCount(0);

  // A narrow pane says just "Choose signals".
  await addView(page, "3D field");
  const three = pane(page, "3D field");
  await expect(three.getByRole("button", { name: "Drop a pose here or choose a signal" })).toBeVisible();
  await page.setViewportSize({ width: 640, height: 800 });
  expect((await three.boundingBox())!.width).toBeLessThan(320);
  await expect(three.getByRole("button", { name: "Choose signals", exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("the Signals list: a count and a hint, Reveal in Signals from a chip keeps open branches, and focus offers Add", async ({ page }) => {
  const errors: string[] = [];
  await openStudio(page, errors);
  const signals = page.getByRole("complementary", { name: "Signals" });
  await expect(signals.getByRole("heading", { name: "Signals" })).toBeVisible();
  await expect(signals).toContainText("Drag a signal to a view. Double-click to add it.");
  const tree = page.getByRole("tree", { name: "Signal list" });

  // A folder opened by hand stays open through a reveal and through hiding the list.
  await tree.getByRole("treeitem", { name: "DriverStation", exact: true }).click();
  await expect(tree.getByRole("treeitem", { name: "DriverStation", exact: true })).toHaveAttribute("aria-expanded", "true");
  await pane(page, "Line graph").getByRole("button", { name: "Hide SystemStats/BatteryVoltage" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Reveal in Signals" }).click();
  const battery = tree.getByRole("treeitem", { name: "BatteryVoltage", exact: true });
  await expect(battery).toBeFocused();
  await expect(battery).toHaveAttribute("aria-selected", "true");
  await expect(tree.getByRole("treeitem", { name: "SystemStats", exact: true })).toHaveAttribute("aria-expanded", "true");
  await expect(tree.getByRole("treeitem", { name: "DriverStation", exact: true })).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("button", { name: "Hide signals" }).click();
  await page.getByRole("button", { name: "Show signals" }).click();
  await expect(tree.getByRole("treeitem", { name: "SystemStats", exact: true })).toHaveAttribute("aria-expanded", "true");

  // Focusing a signal shows Add, which asks where to.
  await tree.getByRole("treeitem", { name: "BatteryVoltage", exact: true }).focus();
  await page.getByRole("button", { name: "Add BatteryVoltage to a view" }).click();
  await page.getByRole("menuitem", { name: "New statistics" }).click();
  await expect(pane(page, "Statistics")).toContainText("BatteryVoltage");
  expect(errors).toEqual([]);
});

test("the library shows the open log; Live robot folds away above the signals while reviewing a file, and names options that changed", async ({ page }) => {
  const errors: string[] = [];
  await openStudio(page, errors);
  // An empty library starts closed; the open log's name is above the signals.
  await expect(page.getByRole("complementary", { name: "Signals" }).getByRole("status").filter({ hasText: "q12.wpilog" })).toBeVisible();
  await page.getByRole("button", { name: "Show library" }).click();
  const library = page.getByRole("complementary", { name: "Library" });
  const current = library.getByRole("region", { name: "Current log" });
  await expect(current).toContainText("q12.wpilog");
  await expect(current).toContainText(/\d+(\.\d)?s · \d+ signals · [\d.]+ MB/);
  await expect(current).not.toContainText("Opened in");
  await expect(current.getByRole("button", { name: "Open file…" })).toBeVisible();
  await expect(current.getByRole("button", { name: "Add log…" })).toBeVisible();
  // Close log lives in the section's menu.
  await current.getByRole("button", { name: "Current log options" }).click();
  await expect(page.getByRole("menuitem", { name: "Close log" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Live robot (above the signals): one row while a file is open, opening to the address, Connect and its settings.
  const live = page.getByRole("complementary", { name: "Signals" }).getByRole("region", { name: "Live robot" });
  const toggle = live.getByRole("button", { name: "Live robot" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(live.getByLabel("Robot address")).toHaveCount(0);
  await toggle.click();
  await expect(live.getByLabel("Robot address")).toBeVisible();
  const settings = live.getByRole("button", { name: "Live data settings" });
  await settings.click();
  await live.getByLabel("Live source").selectOption({ label: "Phoenix 6 devices" });
  await settings.click();
  // Closed, the settings that aren't the default are named.
  await expect(live).toContainText("Settings: Phoenix");
  expect(errors).toEqual([]);
});

test("on a laptop a side-by-side replay starts with the library closed and a narrower signal list, and keeps the person's choice", async ({ page }) => {
  const errors: string[] = [];
  await page.setViewportSize({ width: 1280, height: 760 });
  await openStudio(page, errors);
  await addView(page, "Swerve");
  const library = page.getByRole("complementary", { name: "Library" });
  const signals = page.getByRole("complementary", { name: "Signals" });
  await expect(library).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Show library" })).toBeVisible();
  await expect.poll(async () => Math.round((await signals.boundingBox())!.width)).toBe(232);
  // The open log stays named in the status line (beside "Watching file" when a project file is open).
  await expect(page.getByRole("status").filter({ hasText: "q12.wpilog" })).toBeVisible();

  // Reopened here, the library lies over the views (they keep their width); a click outside closes it.
  const swerve = page.getByRole("region", { name: "Swerve", exact: true }).first();
  const before = (await swerve.boundingBox())!.width;
  await page.getByRole("button", { name: "Show library" }).click();
  await expect(library).toBeVisible();
  expect((await swerve.boundingBox())!.width).toBe(before);
  await page.mouse.click(700, 400);
  await expect(library).toHaveCount(0);

  // Closing it was a choice: a wider window keeps it closed (no toggling on resize), with wider sidebars.
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(async () => Math.round((await signals.boundingBox())!.width)).toBe(256);
  await expect(library).toHaveCount(0);
  await page.getByRole("button", { name: "Show library" }).click();
  await expect.poll(async () => Math.round((await library.boundingBox())!.width)).toBe(224);
  expect(errors).toEqual([]);
});
