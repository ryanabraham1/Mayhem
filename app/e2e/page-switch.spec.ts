import { expect, test } from "@playwright/test";

// Startup loads the shell and the page it opens on; the other pages' code waits until the app is
// idle. A page that was opened stays as it was, paused, while another is shown, so coming back to
// it is instant and keeps what the person picked.
test("opens with only its first page's code, and a page left and come back to keeps its state", async ({ page }) => {
  page.on("pageerror", (error) => { throw error; });
  const scripts: string[] = [];
  page.on("request", (r) => r.resourceType() === "script" && scripts.push(r.url()));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Competition robot", exact: true })).toBeVisible();
  const atStartup = [...scripts];
  expect(atStartup.some((u) => /OverviewPage-/.test(u))).toBe(true);
  for (const other of ["AutosPage-", "StatesPage-", "LogsPage-", "ChangesPage-", "RobotPage-"]) expect(atStartup.some((u) => u.includes(other)), other).toBe(false);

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
  await expect.poll(() => scripts.some((u) => u.includes("ChangesPage-")), { timeout: 10_000 }).toBe(true);
});
