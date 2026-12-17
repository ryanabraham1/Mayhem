import { expect, test, type Locator, type Page } from "@playwright/test";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";

/**
 * A 6 s blue-alliance log with one of each thing AdvantageScope's 2D field draws: the robot at (3, 2),
 * a partner robot at (13, 6) facing the blue wall, two more robots in one Pose2d[], an auto setpoint, an
 * auto path, two vision targets, swerve module states (all forward at 3 m/s), a gyro heading of 90° and
 * an aiming point.
 */
function fieldLog() {
  const log = new LiveLog("field-objects.wpilog");
  const entries: [string, string, number[]][] = [
    ["/RealOutputs/Odometry/Robot", "struct:Pose2d", [3, 2, 0]],
    ["/RealOutputs/Partner/Pose", "struct:Pose2d", [13, 6, Math.PI]],
    ["/RealOutputs/Alliance/Poses", "struct:Pose2d[]", [10, 1.5, 0, 10, 6.5, 0]],
    ["/RealOutputs/Auto/Setpoint", "struct:Pose2d", [4.5, 3, 0.5]],
    ["/RealOutputs/Auto/Trajectory", "struct:Pose2d[]", [3, 2, 0, 4, 2.5, 0, 5, 3, 0, 6, 3.5, 0, 7, 4, 0, 8, 4, 0]],
    ["/RealOutputs/Vision/Targets", "struct:Translation2d[]", [5, 6.5, 6, 0.6]],
    ["/RealOutputs/Drive/ModuleStates", "struct:SwerveModuleState[]", [3, 0, 3, 0, 3, 0, 3, 0]],
    ["/RealOutputs/Gyro/Heading", "struct:Rotation2d", [Math.PI / 2]],
    ["/RealOutputs/Aim/Point", "struct:Pose2d", [11, 4, Math.PI / 4]],
  ];
  const ids = entries.map(([name, type]) => log.entry(name, type));
  const enabled = log.entry("DS:enabled", "boolean");
  for (let i = 0; i <= 60; i++) {
    const t = i * 100_000;
    entries.forEach(([, , v], k) => log.append(ids[k], t, encodeValue("double[]", v)!));
    if (i === 0) log.append(enabled, t, encodeValue("boolean", true)!);
  }
  return Buffer.from(log.bytes());
}

/** Drags a signal from the signal list onto the 2D field. */
async function dropOn(page: Page, signal: string, target: Locator) {
  await page.getByLabel("Search signals").fill(signal);
  await page.getByRole("treeitem", { name: new RegExp(`${signal.split("/").pop()!}$`) }).first().dragTo(target);
  await page.getByLabel("Search signals").fill("");
}

/** A source in the pane's list; its data-type is what it is drawn as. */
const source = (field: Locator, name: string) => field.getByRole("list", { name: "Field sources" }).getByRole("listitem", { name: new RegExp(`^${name.replace("/", "\\/")}, `) });
/** Opens a source's dropdown: what it is drawn as, its options, visibility and color. */
async function sourceMenu(page: Page, field: Locator, name: string) {
  await field.getByRole("button", { name: `${name} options`, exact: true }).click();
  return page.getByRole("menu");
}
/** Picks what a source is drawn as from its dropdown's "Show as" group. */
async function showAs(page: Page, field: Locator, name: string, label: string) {
  await (await sourceMenu(page, field, name)).getByRole("group", { name: "Show as" }).getByRole("menuitemradio", { name: label, exact: true }).click();
}

/** How many canvas pixels a source paints: the difference between the field with it and without it. */
async function painted(page: Page, field: Locator, canvas: Locator, name: string) {
  const grab = () => canvas.evaluate((c: HTMLCanvasElement) => ((window as unknown as { shown?: Uint8ClampedArray }).shown = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data).length);
  await page.waitForTimeout(80);
  await grab();
  await (await sourceMenu(page, field, name)).getByRole("menuitem", { name: "Hide", exact: true }).click();
  await page.waitForTimeout(80);
  const n = await canvas.evaluate((c: HTMLCanvasElement) => {
    const shown = (window as unknown as { shown: Uint8ClampedArray }).shown;
    const hidden = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < shown.length; i += 4) if (Math.abs(shown[i] - hidden[i]) + Math.abs(shown[i + 1] - hidden[i + 1]) + Math.abs(shown[i + 2] - hidden[i + 2]) > 30) n++;
    return n;
  });
  await (await sourceMenu(page, field, name)).getByRole("menuitem", { name: "Show", exact: true }).click();
  return n;
}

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

test("draws every AdvantageScope 2D field object, each source with a one-click type picker, and moves them with the origin and rotation", async ({ page }) => {
  test.setTimeout(90_000);
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByLabel("Open log file").setInputFiles({ name: "field-objects.wpilog", mimeType: "application/octet-stream", buffer: fieldLog() });
  await page.getByRole("button", { name: "Build from this log" }).click();
  const field = page.getByRole("region", { name: "2D field", exact: true });
  await field.getByRole("button", { name: "Maximize pane" }).click();
  const canvas = field.getByLabel("2D field view");
  const sources = field.getByRole("list", { name: "Field sources" });
  await expect(sources.getByRole("listitem")).toHaveCount(1);
  await expect(source(field, "Odometry/Robot")).toHaveAttribute("data-type", "robot");
  await expect(canvas).toHaveAttribute("aria-description", /Odometry\/Robot \(robot\) at x 3\.00 m {2}y 2\.00 m {2}0°/);

  // Vision targets, swerve states and a gyro heading dropped under the robot attach to it: lines to the
  // targets, an arrow per module, and the robot turned to the gyro's 90°.
  await dropOn(page, "/RealOutputs/Vision/Targets", canvas);
  await expect(source(field, "Vision/Targets")).toHaveAttribute("data-type", "vision");
  await dropOn(page, "/RealOutputs/Drive/ModuleStates", canvas);
  await expect(source(field, "Drive/ModuleStates")).toHaveAttribute("data-type", "swerve");
  await dropOn(page, "/RealOutputs/Gyro/Heading", canvas);
  await expect(source(field, "Gyro/Heading")).toHaveAttribute("data-type", "rotation");
  await expect(canvas).toHaveAttribute("aria-description", /Odometry\/Robot \(robot\) at x 3\.00 m {2}y 2\.00 m {2}90°/);
  expect(await painted(page, field, canvas, "Vision/Targets")).toBeGreaterThan(150);
  expect(await painted(page, field, canvas, "Drive/ModuleStates")).toBeGreaterThan(60);

  // A second pose becomes a ghost, an array of poses a trajectory; a pose picked as a robot is a second robot.
  await dropOn(page, "/RealOutputs/Auto/Setpoint", canvas);
  await expect(source(field, "Auto/Setpoint")).toHaveAttribute("data-type", "ghost");
  await dropOn(page, "/RealOutputs/Auto/Trajectory", canvas);
  await expect(source(field, "Auto/Trajectory")).toHaveAttribute("data-type", "trajectory");
  await dropOn(page, "/RealOutputs/Partner/Pose", canvas);
  await expect(source(field, "Partner/Pose")).toHaveAttribute("data-type", "ghost");
  await showAs(page, field, "Partner/Pose", "Robot");
  await dropOn(page, "/RealOutputs/Alliance/Poses", canvas);
  await expect(source(field, "Alliance/Poses")).toHaveAttribute("data-type", "trajectory");
  await showAs(page, field, "Alliance/Poses", "Robot");
  await dropOn(page, "/RealOutputs/Aim/Point", canvas);
  await showAs(page, field, "Aim/Point", "Arrow");
  await expect(canvas).toHaveAttribute("aria-description", /Auto\/Setpoint \(ghost\) at x 4\.50 m {2}y 3\.00 m/);
  await expect(canvas).toHaveAttribute("aria-description", /Partner\/Pose \(robot\) at x 13\.00 m {2}y 6\.00 m {2}180°/);
  await expect(canvas).toHaveAttribute("aria-description", /Alliance\/Poses \(robot\) at x 10\.00 m {2}y 1\.50 m.*Alliance\/Poses \(robot\) at x 10\.00 m {2}y 6\.50 m/);
  for (const name of ["Auto/Setpoint", "Auto/Trajectory", "Partner/Pose", "Aim/Point"]) expect(await painted(page, field, canvas, name), name).toBeGreaterThan(80);
  // The type picker only offers what the value can be: swerve states are only swerve states.
  await expect((await sourceMenu(page, field, "Drive/ModuleStates")).getByRole("group", { name: "Show as" }).getByRole("menuitemradio")).toHaveText(["Swerve states"]);
  await page.keyboard.press("Escape");
  await expect((await sourceMenu(page, field, "Vision/Targets")).getByRole("group", { name: "Show as" }).getByRole("menuitemradio")).toHaveText(["Trajectory", "Vision target", "Heatmap", "Points"]);
  await page.keyboard.press("Escape");

  // Per-source options: the robot's bumpers in the alliance color, a bold path, the arrow's pose at its back.
  await (await sourceMenu(page, field, "Odometry/Robot")).getByRole("group", { name: "Color" }).getByRole("menuitemcheckbox", { name: "Alliance color (red or blue)" }).click();
  await expect.poll(async () => (await pixels(canvas, "#6b3fe6")).n).toBeLessThan(20);
  const thin = await painted(page, field, canvas, "Auto/Trajectory");
  await field.getByRole("button", { name: "Auto/Trajectory options" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Bold line" }).click();
  await expect.poll(() => painted(page, field, canvas, "Auto/Trajectory")).toBeGreaterThan(thin * 1.5);
  await field.getByRole("button", { name: "Aim/Point options" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Pose at the arrow's back" }).click();
  await page.mouse.move(0, 0);
  await page.screenshot({ path: test.info().outputPath("field-objects.png") });

  // Origin on the red wall: the same numbers now measure from the red corner, so the partner at (13, 6)
  // moves to the lower left. Rotating puts the blue wall at the bottom.
  const partner = () => painted(page, field, canvas, "Partner/Pose");
  expect(await partner()).toBeGreaterThan(80);
  await field.getByRole("button", { name: "2D field options" }).click();
  await page.getByRole("menuitem", { name: /^Coordinate system: Automatic/ }).click();
  await page.getByRole("menuitemcheckbox", { name: "This pane only: red alliance wall" }).click();
  await expect(canvas).toHaveAttribute("aria-description", /Partner\/Pose \(robot\) at x 13\.00 m {2}y 6\.00 m/);
  await field.getByRole("button", { name: "2D field options" }).click();
  await page.getByRole("menuitem", { name: /^Rotation: Auto/ }).click();
  await page.getByRole("menuitemcheckbox", { name: "Blue alliance at the bottom" }).click();
  await field.getByRole("button", { name: "2D field options" }).click();
  await expect(page.getByRole("menuitem", { name: /^Rotation: Blue alliance at the bottom/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Coordinate system: Red alliance wall (this pane)" })).toBeVisible();
  await page.getByRole("menuitem", { name: /^Units: Meters/ }).click();
  await page.getByRole("menuitemcheckbox", { name: "Inches" }).click();
  await expect(canvas).toHaveAttribute("aria-description", /Partner\/Pose \(robot\) at x 511\.81 in/);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: test.info().outputPath("field-objects-turned.png") });

  // The partner as a heatmap: a patch where it sat, no robot.
  await showAs(page, field, "Partner/Pose", "Heatmap");
  await expect.poll(() => painted(page, field, canvas, "Partner/Pose")).toBeGreaterThan(400);
  await expect(canvas).not.toHaveAttribute("aria-description", /Partner\/Pose/);
  await field.getByRole("button", { name: "Partner/Pose options" }).click();
  await expect(page.getByRole("menuitemcheckbox", { name: "Teleop without endgame" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Dark mode keeps the field image and every object.
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await page.mouse.move(0, 0);
  await page.screenshot({ path: test.info().outputPath("field-objects-dark.png") });
  await expect(canvas).toHaveAttribute("aria-description", /Alliance\/Poses \(robot\)/);
});

test("each field source has an X that removes it from the field", async ({ page }) => {
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByLabel("Open log file").setInputFiles({ name: "field-objects.wpilog", mimeType: "application/octet-stream", buffer: fieldLog() });
  await page.getByRole("button", { name: "Build from this log" }).click();
  const field = page.getByRole("region", { name: "2D field", exact: true });
  const canvas = field.getByLabel("2D field view");
  const sources = field.getByRole("list", { name: "Field sources" });
  await dropOn(page, "/RealOutputs/Auto/Setpoint", canvas);
  await expect(sources.getByRole("listitem")).toHaveCount(2);
  await expect(canvas).toHaveAttribute("aria-description", /Auto\/Setpoint \(ghost\)/);

  await field.getByRole("button", { name: "Remove Auto/Setpoint", exact: true }).click();
  await expect(sources.getByRole("listitem")).toHaveCount(1);
  await expect(source(field, "Odometry/Robot")).toHaveAttribute("data-type", "robot");
  await expect(canvas).not.toHaveAttribute("aria-description", /Auto\/Setpoint/);
});
