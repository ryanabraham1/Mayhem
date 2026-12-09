import { expect, test } from "@playwright/test";

test("animates between fixed samples, pauses, scrubs and resumes without jumping", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Autonomous", exact: true }).click();
  await page
    .getByRole("button", { name: "Play simulation", exact: true })
    .click();
  const transforms = await page.evaluate(async () => {
    const svg = document.querySelector(
      '[aria-label="Autonomous field editor"]',
    )!;
    const robot =
      svg.querySelector('g[style*="pointer-events"]:last-of-type') ??
      svg.querySelector(":scope > g:last-of-type");
    if (!robot) throw new Error("Robot display missing");
    const result: string[] = [];
    for (let i = 0; i < 30; i++) {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
      result.push(robot.getAttribute("transform") ?? "");
    }
    return result;
  });
  expect(new Set(transforms).size).toBeGreaterThan(20);
  await page
    .getByRole("button", { name: "Pause simulation", exact: true })
    .click();
  const slider = page.getByRole("slider", { name: "Preview time" });
  const paused = Number(await slider.inputValue());
  await page.waitForTimeout(100);
  expect(Number(await slider.inputValue())).toBe(paused);
  await slider.fill("0");
  expect(Number(await slider.inputValue())).toBe(0);
  await page
    .getByRole("button", { name: "Play simulation", exact: true })
    .click();
  await expect
    .poll(async () => Number(await slider.inputValue()))
    .toBeGreaterThan(0.05);
  expect(Number(await slider.inputValue())).toBeLessThan(paused);
  await page
    .getByRole("button", { name: "Pause simulation", exact: true })
    .click();
  await page.screenshot({ path: info.outputPath("path-playback.png") });
  expect(errors).toEqual([]);
});

test("follows playback in the clock, the step list and the events", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Autonomous", exact: true }).click();
  await page.getByRole("button", { name: "Inputs & events" }).click();
  const preview = page.getByRole("region", { name: "Preview", exact: true });
  const steps = page.locator(".mx-step.is-running");
  await expect(steps).toHaveCount(0);
  await expect(preview.locator(".mx-dock-body .mx-dock-status")).toContainText("Ready");
  await page.getByRole("button", { name: "Play simulation", exact: true }).click();
  await expect(preview.locator(".mx-dock-body .mx-dock-status")).toContainText("Running");
  // The highlighted step moves on from the first one, and each step reached is listed.
  await expect(steps).toHaveCount(1);
  const first = await steps.getAttribute("aria-label");
  await expect(steps).not.toHaveAttribute("aria-label", first!, { timeout: 15_000 });
  expect(await preview.locator(".mx-events button").count()).toBeGreaterThan(1);
  const clock = Number((await preview.locator(".mx-clock").innerText()).split("/")[0]);
  expect(clock).toBeGreaterThan(0.1);
  // Clicking an event goes back to when it happened.
  await preview.locator(".mx-events button").nth(1).click();
  await expect(page.getByRole("button", { name: "Play simulation", exact: true })).toBeVisible();
  const slider = page.getByRole("slider", { name: "Preview time" });
  const at = Number(await slider.inputValue());
  expect(at).toBeGreaterThan(0);
  expect(at).toBeLessThanOrEqual(clock + 0.5);
});
