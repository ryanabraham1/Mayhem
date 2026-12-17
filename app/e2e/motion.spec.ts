import { expect, test, type Page } from "@playwright/test";

// Every other test runs with reduced motion (playwright.config.ts), so nothing waits on an animation.
// This one turns motion on to check that the app animates, and that both off switches stop all of it.
test.use({ reducedMotion: "no-preference" });

/** How long a button's hover takes, a page's fade-in, and a Studio-style menu's pop-in, as computed. */
const timings = (page: Page) =>
  page.evaluate(() => {
    const button = document.querySelector(".mx-segmented button")!;
    const pageRoot = document.querySelector(".mx-main > .mx-page-scroll")!;
    // A menu that isn't open: put one on the page just to read its computed animation.
    const menu = document.createElement("div");
    menu.className = "st-menu";
    document.body.append(menu);
    const out = {
      hover: getComputedStyle(button).transitionDuration.split(",")[0].trim(),
      page: getComputedStyle(pageRoot).animationDuration,
      menu: getComputedStyle(menu).animationDuration,
      menuAnimation: getComputedStyle(menu).animationName,
    };
    menu.remove();
    return out;
  });

test("animations run, and Reduce motion in Settings or the system setting turns them off", async ({ page }) => {
  page.on("pageerror", (error) => { throw error; });
  await page.goto("/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const reduce = page.getByRole("switch", { name: /Reduce motion/ });
  // The switch's track lies over its input, as for a person: click the setting's label.
  const flip = () => page.locator("label.mx-toggle", { hasText: "Reduce motion" }).click();
  await expect(reduce).not.toBeChecked();

  // Motion on: buttons ease, pages fade in, menus pop in, all within the 120–220 ms tokens.
  await expect.poll(() => timings(page)).toEqual({ hover: "0.12s", page: "0.16s", menu: "0.16s", menuAnimation: "mx-pop-in" });

  // Settings' switch turns every transition and animation off, and is remembered.
  await flip();
  await expect(reduce).toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("data-motion", "reduce");
  await expect.poll(() => timings(page)).toEqual({ hover: "0s", page: "0s", menu: "0s", menuAnimation: "mx-pop-in" });
  await page.reload();
  await expect(reduce).toBeChecked();
  await expect.poll(() => timings(page)).toEqual({ hover: "0s", page: "0s", menu: "0s", menuAnimation: "mx-pop-in" });

  await flip();
  await expect(reduce).not.toBeChecked();
  await expect(page.locator("html")).not.toHaveAttribute("data-motion", "reduce");
  await expect.poll(() => timings(page)).toEqual({ hover: "0.12s", page: "0.16s", menu: "0.16s", menuAnimation: "mx-pop-in" });

  // The system's reduced-motion setting does the same with the switch off.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(() => timings(page)).toEqual({ hover: "0s", page: "0s", menu: "0s", menuAnimation: "mx-pop-in" });
});

test("a dismissed message sinks away, then is gone", async ({ page }) => {
  page.on("pageerror", (error) => { throw error; });
  await page.goto("/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  // Exporting with no snapshot says so in the app's message.
  await page.getByRole("button", { name: "Export recovery snapshot" }).click();
  const toast = page.locator(".mx-toast");
  await expect(toast).toBeVisible();
  await expect.poll(() => toast.evaluate((el) => getComputedStyle(el).animationName)).toBe("mx-rise-in");
  await page.getByRole("button", { name: "Dismiss message" }).click();
  await expect(toast).toHaveAttribute("data-leaving", "true");
  await expect(toast).toHaveCount(0);
});

test("side panels slide the whole way, and the space beside them grows and shrinks with the slide", async ({ page }) => {
  page.on("pageerror", (error) => { throw error; });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  const signals = page.getByRole("complementary", { name: "Signals" });
  await expect(signals).toBeVisible();
  /** Every animation frame for 400 ms: the Signals panel's left edge, the dashboard area's right edge, the panel's opacity. */
  const frames = () =>
    page.evaluate(
      () =>
        new Promise<{ edge: number; main: number; opacity: number }[]>((done) => {
          const out: { edge: number; main: number; opacity: number }[] = [];
          const start = performance.now();
          const tick = () => {
            const panel = document.querySelector<HTMLElement>(".st-entries");
            const main = document.querySelector<HTMLElement>(".st-work > :not(.st-entries):not(.st-library):not(.st-library-scrim)")!;
            out.push({ edge: panel ? panel.getBoundingClientRect().left : -1, main: main.getBoundingClientRect().right, opacity: panel ? Number(getComputedStyle(panel).opacity) : 0 });
            if (performance.now() - start < 400) requestAnimationFrame(tick);
            else done(out);
          };
          requestAnimationFrame(tick);
        }),
    );
  const work = (await page.locator(".st-work").boundingBox())!;
  const right = work.x + work.width;
  const mid = (f: { edge: number }) => f.edge > right - 255 && f.edge < right - 1;
  // Hiding: the panel glides off the right edge at full opacity, and the dashboard widens with it, not after it.
  await page.getByRole("button", { name: "Hide signals" }).click();
  const closing = await frames();
  expect(closing.filter(mid).length, "frames mid-slide").toBeGreaterThan(3);
  for (const f of closing.filter(mid)) {
    expect(f.opacity).toBe(1);
    expect(Math.abs(f.main - f.edge)).toBeLessThan(2);
  }
  await expect(signals).toHaveCount(0);
  // Showing: the same, the other way, ending at its full width.
  await page.getByRole("button", { name: "Show signals" }).click();
  const opening = await frames();
  expect(opening.filter(mid).length).toBeGreaterThan(3);
  for (const f of opening.filter(mid)) expect(Math.abs(f.main - f.edge)).toBeLessThan(2);
  await expect(signals).toBeVisible();
  expect(opening.at(-1)!.edge).toBeCloseTo(right - 256, 0);
});
