import { expect, test } from "@playwright/test";

// Startup loads the shell and the page it opens on; the other pages' code waits until the app is
// idle. A page that was opened stays as it was, paused, while another is shown, so coming back to
// it is instant and keeps what the person picked.
test("opens with only its first page's code, and a page left and come back to keeps its state", async ({ page }) => {
  page.on("pageerror", (error) => { throw error; });
  // In order: each page script asked for, and the moment the first page's code arrived. The others
  // may load once the app is idle, which can come soon after, so the test checks the order, not a moment.
  const events: string[] = [];
  page.on("request", (r) => r.resourceType() === "script" && events.push(`asked ${r.url()}`));
  page.on("requestfinished", (r) => /OverviewPage-/.test(r.url()) && events.push("overview loaded"));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Competition robot", exact: true })).toBeVisible();
  const loaded = events.indexOf("overview loaded");
  expect(loaded).toBeGreaterThan(-1);
  const before = events.slice(0, loaded);
  expect(before.some((e) => /OverviewPage-/.test(e))).toBe(true);
  for (const other of ["AutosPage-", "StatesPage-", "LogsPage-", "ChangesPage-", "RobotPage-", "StudioPage-"]) expect(before.some((e) => e.includes(other)), other).toBe(false);

  // Pick a state on State machines, leave for other pages, come back: still picked.
  await page.getByRole("button", { name: "State machines", exact: true }).click();
  const first = await page.locator(".mx-inspector h2").innerText();
  await page.locator(".mx-state").nth(1).click();
  await expect(page.locator(".mx-inspector h2")).not.toHaveText(first);
  const name = await page.locator(".mx-inspector h2").innerText();
  for (const other of ["Overview", "Logs", "Robot"]) {
    await page.getByRole("button", { name: other, exact: true }).click();
    await expect(page.locator(".mx-inspector")).toBeHidden();
  }
  await page.getByRole("button", { name: "State machines", exact: true }).click();
  await expect(page.locator(".mx-inspector h2")).toHaveText(name);

  // Every page's code arrives once the app is idle, so later first visits don't wait on it.
  await expect.poll(() => events.some((e) => e.startsWith("asked ") && e.includes("ChangesPage-")), { timeout: 10_000 }).toBe(true);
});
