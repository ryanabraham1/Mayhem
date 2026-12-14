import { expect, test, type Locator, type Page } from "@playwright/test";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";

/**
 * An 8 s log on the red alliance: a robot parked at (2, 2) facing +x, an Xbox controller (6 axes,
 * 10 buttons, a POV) and a three-axis joystick. From 4.5 s the driver holds A, pushes the left stick,
 * squeezes the right trigger and presses the D-pad right; the joystick holds its button 2.
 */
function controllerLog() {
  const log = new LiveLog("controllers.wpilog");
  const pose = log.entry("/RealOutputs/Odometry/Robot", "struct:Pose2d");
  const red = log.entry("NT:/FMSInfo/IsRedAlliance", "boolean");
  const enabled = log.entry("DS:enabled", "boolean");
  const xbox = { axes: log.entry("DS:joystick0/axes", "float[]"), buttons: log.entry("DS:joystick0/buttons", "boolean[]"), povs: log.entry("DS:joystick0/povs", "int64[]") };
  const stick = { axes: log.entry("DS:joystick1/axes", "float[]"), buttons: log.entry("DS:joystick1/buttons", "boolean[]"), povs: log.entry("DS:joystick1/povs", "int64[]") };
  for (let i = 0; i <= 80; i++) {
    const t = i * 100_000;
    const on = t >= 4_500_000;
    log.append(pose, t, encodeValue("double[]", [2, 2, 0])!);
    if (i === 0) log.append(red, t, encodeValue("boolean", true)!);
    if (i === 0) log.append(enabled, t, encodeValue("boolean", true)!);
    log.append(xbox.axes, t, encodeValue("float[]", on ? [0.8, -0.6, 0, 0.9, 0, 0] : [0, 0, 0, 0, 0, 0])!);
    log.append(
      xbox.buttons,
      t,
      encodeValue(
        "boolean[]",
        Array.from({ length: 10 }, (_, b) => on && b === 0),
      )!,
    );
    log.append(xbox.povs, t, encodeValue("int64[]", [on ? 90 : -1])!);
    log.append(stick.axes, t, encodeValue("float[]", [on ? 0.5 : 0, 0, 0])!);
    log.append(stick.buttons, t, encodeValue("boolean[]", [false, on, false, false])!);
    log.append(stick.povs, t, encodeValue("int64[]", [])!);
  }
  return Buffer.from(log.bytes());
}

const pane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

/** Where pixels near `hex` sit on a canvas: how many, and their center as a fraction of its width and height. */
const pixels = (canvas: Locator, hex: string, tolerance = 40) =>
  canvas.evaluate(
    (c: HTMLCanvasElement, [hex, tolerance]) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(String(hex).slice(i, i + 2), 16));
      const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      let n = 0,
        sx = 0,
        sy = 0;
      for (let i = 0; i < d.length; i += 4)
        if (d[i + 3] > 200 && Math.abs(d[i] - r) < Number(tolerance) && Math.abs(d[i + 1] - g) < Number(tolerance) && Math.abs(d[i + 2] - b) < Number(tolerance)) {
          n++;
          sx += (i / 4) % c.width;
          sy += Math.floor(i / 4 / c.width);
        }
      return { n, x: n ? sx / n / c.width : 0, y: n ? sy / n / c.height : 0 };
    },
    [hex, tolerance] as const,
  );

/** How many canvas pixels are heatmap-warm: red through yellow, not grey or blue. */
const warm = (canvas: Locator) =>
  canvas.evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 170 && d[i] - d[i + 2] > 90) n++;
    return n;
  });

test("draws the robot on AdvantageScope's field image, turned and re-origined from the pane menu, and shows each joystick on its controller", async ({ page }) => {
  page.on("pageerror", (error) => {
    throw error;
  });
  const images: string[] = [];
  page.on("request", (r) => {
    if (/\.webp(\?|$)/.test(r.url())) images.push(r.url());
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Open a robot log" })).toBeVisible();
  expect(images).toEqual([]);
  await page.getByLabel("Open log file").setInputFiles({ name: "controllers.wpilog", mimeType: "application/octet-stream", buffer: controllerLog() });

  // The pose lands on the 2026 field image (loaded now, not before), blue alliance wall on the left: the robot
  // at (2, 2) is drawn in the lower left, in its signal's color.
  await page.getByRole("button", { name: "Build from this log" }).click();
  const field = pane(page, "2D field");
  await expect(field).toBeVisible();
  await expect(field.getByLabel("Field image")).toHaveValue("2026");
  await expect.poll(() => images.some((u) => u.includes("field-2026"))).toBe(true);
  expect(images.some((u) => u.includes("joystick-"))).toBe(false);
  const canvas = field.getByLabel("2D field view");
  const robot = () => pixels(canvas, "#6b3fe6");
  await expect.poll(async () => (await robot()).n).toBeGreaterThan(20);
  let at = await robot();
  expect(at.x).toBeLessThan(0.4);
  expect(at.y).toBeGreaterThan(0.5);

  // The coordinate system on the robot's alliance wall (2022's): this log is red, so (2, 2) is measured from the red corner (top right).
  await field.getByRole("button", { name: "2D field options" }).click();
  await page.getByRole("menuitem", { name: /^Coordinate system: Automatic/ }).click();
  await page.getByRole("menuitemcheckbox", { name: "Robot's alliance wall (FRC 2022)" }).click();
  await expect.poll(async () => (await robot()).x).toBeGreaterThan(0.6);
  at = await robot();
  expect(at.y).toBeLessThan(0.5);

  // Rotating a quarter turn clockwise puts the red wall at the bottom, and the menu says so.
  await field.getByRole("button", { name: "Rotate field" }).click();
  await expect.poll(async () => (await robot()).y).toBeGreaterThan(0.5);
  await field.getByRole("button", { name: "2D field options" }).click();
  await expect(page.getByRole("menuitem", { name: /^Rotation: Red alliance at the bottom/ })).toBeVisible();
  await page.getByRole("menuitem", { name: /^Field: 2026 REBUILT/ }).click();
  await page.getByRole("menuitemcheckbox", { name: "2024 Crescendo" }).click();
  await expect(field.getByLabel("Field image")).toHaveValue("2024");
  await expect.poll(() => images.some((u) => u.includes("field-2024"))).toBe(true);
  // Hovering the robot names it and gives its pose in the log's frame.
  at = await robot();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + at.x * box.width, box.y + at.y * box.height);
  await page.screenshot({ path: test.info().outputPath("field.png") });

  // As a heatmap the robot becomes a warm patch where it spent the log.
  const hot = () => warm(canvas);
  const coldBefore = await hot();
  await field.getByRole("button", { name: "Odometry/Robot options", exact: true }).click();
  await page.getByRole("menu").getByRole("group", { name: "Show as" }).getByRole("menuitemradio", { name: "Heatmap" }).click();
  await expect.poll(hot).toBeGreaterThan(coldBefore + 50);
  expect((await robot()).n).toBeLessThan(20);
  await page.screenshot({ path: test.info().outputPath("heatmap.png") });

  // Joysticks: each controller with data gets a card; six axes and ten buttons read as an Xbox controller.
  await page.getByRole("button", { name: "Add view" }).click();
  await page.getByRole("menuitem", { name: "Joysticks" }).click();
  const joys = pane(page, "Joysticks");
  await expect(joys.getByRole("region", { name: "Joystick 0" })).toBeVisible();
  await expect(joys.getByRole("region", { name: "Joystick 1" })).toBeVisible();
  await expect(joys.getByLabel("Joystick 0 layout")).toHaveValue("xbox");
  await expect(joys.getByLabel("Joystick 1 layout")).toHaveValue("generic");
  await expect.poll(() => images.some((u) => u.includes("joystick-xbox-blue"))).toBe(true);

  // At 5 s the pressed A button, the trigger and the D-pad light up; the joystick's button 2 fills in.
  const xbox = joys.getByLabel("Joystick 0 inputs");
  const generic = joys.getByLabel("Joystick 1 inputs");
  const lit = async () => (await pixels(xbox, "#ffd60a", 60)).n;
  await expect.poll(lit).toBeGreaterThan(0);
  const before = await lit();
  const accentBefore = (await pixels(generic, "#6a3df0", 50)).n;
  await page.getByRole("button", { name: "Forward 5 seconds" }).click();
  await expect.poll(lit).toBeGreaterThan(before * 1.5);
  await expect.poll(async () => (await pixels(generic, "#6a3df0", 50)).n).toBeGreaterThan(accentBefore);

  // Pick another controller picture for joystick 0, then show only joystick 1.
  await joys.getByLabel("Joystick 0 layout").selectOption("ps");
  await expect.poll(() => images.some((u) => u.includes("joystick-ps4"))).toBe(true);
  await page.screenshot({ path: test.info().outputPath("joysticks.png") });
  await joys.getByRole("button", { name: "Maximize pane" }).click();
  await joys.getByLabel("Joystick 0 layout").selectOption("xbox");
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  const xboxBox = (await xbox.boundingBox())!;
  await page.mouse.move(xboxBox.x + xboxBox.width * 0.62, xboxBox.y + xboxBox.height * 0.47);
  await page.screenshot({ path: test.info().outputPath("joysticks-dark.png") });
  await joys.getByRole("button", { name: "Restore pane" }).click();
  await joys.getByLabel("Joystick", { exact: true }).selectOption("1");
  await expect(joys.getByRole("region", { name: "Joystick 0" })).toHaveCount(0);
  await expect(joys.getByRole("region", { name: "Joystick 1" })).toBeVisible();
});
