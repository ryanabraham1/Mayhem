import { expect, test } from "@playwright/test";

test("shows where the pointer is, and keeps the field under the route while panning and zooming", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Autonomous", exact: true }).click();
  const editor = page.getByLabel("Autonomous field editor");
  // The field sits on the theme's stage color (each theme picks its own).
  const stage = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--mx-stage)";
    document.body.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });
  expect(stage).toMatch(/^rgb\(/);
  await expect(page.locator(".mx-field-wrap").first()).toHaveCSS("background-color", stage);
  const field = page.locator(".mx-field-backdrop");
  const readout = page.locator(".mx-field-readout");
  const box = (await editor.boundingBox())!;
  const at = (x: number, y: number) => page.mouse.move(box.x + box.width * x, box.y + box.height * y);

  await expect(readout).toHaveCount(0);
  await at(0.5, 0.5);
  await expect(readout).toHaveText(/^\d+\.\d\d, \d+\.\d\d m$/);
  const middle = await readout.textContent();
  await at(0.6, 0.5);
  await expect(readout).not.toHaveText(middle!);

  // A placement tool shows a faint goal under the pointer; putting it away hides it.
  const ghost = editor.locator(':scope > g[opacity=".4"]');
  await expect(ghost).toHaveCount(0);
  await page.keyboard.press("w");
  await expect(ghost).toHaveCount(1);
  const before = await ghost.getAttribute("transform");
  await at(0.55, 0.55);
  await expect(ghost).not.toHaveAttribute("transform", before!);
  await page.keyboard.press("Escape");
  await expect(ghost).toHaveCount(0);

  // The field drawing is its own layer: it has to move with the route on top of it.
  const aligned = async () => {
    const [a, b] = await Promise.all([editor, field].map((l) => l.evaluate((e) => [e.getAttribute("viewBox"), JSON.stringify(e.getBoundingClientRect())].join())));
    expect(a).toBe(b);
    return a;
  };
  const fitted = await aligned();
  await at(0.5, 0.05);
  await page.mouse.down();
  await at(0.6, 0.15);
  await page.mouse.up();
  const panned = await aligned();
  expect(panned).not.toBe(fitted);
  await page.getByRole("button", { name: "Zoom in" }).click();
  expect(await aligned()).not.toBe(panned);
  await page.getByRole("button", { name: "Fit field" }).click();
  expect(await aligned()).toBe(fitted);

  // Hundreds of game pieces are one shape, so redrawing the field stays cheap.
  expect(await field.locator("*").count()).toBeLessThan(120);

  await page.mouse.move(2, 2);
  await expect(readout).toHaveCount(0);
});
