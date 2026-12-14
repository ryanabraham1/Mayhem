import { expect, test } from "@playwright/test";

// Load tools on navigation intent. Keep visited pages paused so returning preserves state.
test("opens with only its first page's code, and a page left and come back to keeps its state", async ({ page }) => {
  page.on("pageerror", (error) => { throw error; });
  // Observe script requests from the beginning, including speculative imports.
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

  // The untouched Changes tool stays unloaded through idle, then warms up on hover.
  await page.waitForLoadState("networkidle");
  const requestedChanges = () => events.some((e) => e.includes("ChangesPage-"));
  expect(requestedChanges()).toBe(false);
  await page.getByRole("navigation", { name: "Suite tools" }).getByRole("button", { name: "Changes" }).hover();
  await expect.poll(requestedChanges).toBe(true);
  await expect(page.locator(".mx-inspector h2")).toHaveText(name);
});
