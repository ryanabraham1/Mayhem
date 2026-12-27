// The 3D field's object types, as AdvantageScope's 3D Field has them: each source's type is picked in
// the same source list as the 2D field, and children attach to the robot above them (rotation
// override, swerve states, a 2D mechanism), AprilTags take their IDs from the source below them, and
// cones, axes, game pieces, heatmaps and a camera override draw on their own. The camera modes:
// orbit field, orbit robot, a driver station (picked, or the log's), and the robot's own cameras.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";
import { bridgeState, createBridge, installBridge, routeBundled, writeFakeAscopeAsset } from "../../scripts/desktop-bridge.mjs";

const quarter = (yaw: number) => [Math.cos(yaw / 2), 0, 0, Math.sin(yaw / 2)];

/**
 * A 6 s log from blue station 3: the robot sits at (4, 4) facing +x while a rotation override turns
 * it to face +y, its four swerve modules drive at 3 m/s, an arm (a Mechanism2d) swings, and the
 * vision code logs two AprilTags with their IDs, a camera pose and a turret camera.
 */
function objectsLog() {
  const log = new LiveLog("objects.wpilog");
  const e = (name: string, type: string) => log.entry(name, type);
  const robot = e("/RealOutputs/Odometry/Robot", "struct:Pose2d");
  const estimate = e("/RealOutputs/Odometry/Estimate", "struct:Pose2d");
  const heading = e("/RealOutputs/Drive/Heading", "struct:Rotation2d");
  const modules = e("/RealOutputs/Drive/ModuleStates", "struct:SwerveModuleState[]");
  const target = e("/RealOutputs/Auto/Target", "struct:Pose2d");
  const tags = e("/RealOutputs/Vision/TagPoses", "struct:Pose3d[]");
  const ids = e("/RealOutputs/Vision/TagIds", "double[]");
  const cam = e("/RealOutputs/Vision/Camera", "struct:Pose3d");
  const turret = e("/RealOutputs/Shooter/Camera", "struct:Pose3d");
  const fuel = e("/RealOutputs/Sim/Fuel", "struct:Translation3d[]");
  const station = e("/DriverStation/AllianceStation", "int64");
  const mech = "/RealOutputs/Arm/Mechanism";
  const dims = e(`${mech}/dims`, "double[]");
  const rootX = e(`${mech}/root/x`, "double");
  const rootY = e(`${mech}/root/y`, "double");
  const angle = e(`${mech}/root/arm/angle`, "double");
  const length = e(`${mech}/root/arm/length`, "double");
  const color = e(`${mech}/root/arm/color`, "string");
  const weight = e(`${mech}/root/arm/weight`, "double");
  for (let i = 0; i <= 60; i++) {
    const t = i * 100_000;
    log.append(robot, t, encodeValue("double[]", [4, 4, 0])!);
    log.append(estimate, t, encodeValue("double[]", [2 + (4 * i) / 60, 2, 0])!);
    log.append(heading, t, encodeValue("double[]", [Math.PI / 2])!);
    log.append(modules, t, encodeValue("double[]", [3, 0, 3, 0, 3, 0, 3, 0])!);
    log.append(target, t, encodeValue("double[]", [6, 5.5, 0])!);
    // Two tags 1.5 m apart at (7, 3), facing the scoring table (-y).
    log.append(tags, t, encodeValue("double[]", [7, 3, 0.6, ...quarter(-Math.PI / 2), 8.5, 3, 0.6, ...quarter(-Math.PI / 2)])!);
    log.append(ids, t, encodeValue("double[]", [1, 7])!);
    log.append(cam, t, encodeValue("double[]", [9.5, 5, 0.3, ...quarter(0.6)])!);
    // A turret camera at the blue end looking down the field.
    log.append(turret, t, encodeValue("double[]", [1.5, 4, 1.2, 1, 0, 0, 0])!);
    log.append(fuel, t, encodeValue("double[]", [10, 3, 0.075, 10.4, 3, 0.075, 10.8, 3, 0.075])!);
    log.append(angle, t, encodeValue("double", 30 + i)!);
    if (i === 0) {
      log.append(station, t, encodeValue("int64", 6)!);
      log.append(dims, t, encodeValue("double[]", [1, 2])!);
      log.append(rootX, t, encodeValue("double", 0.5)!);
      log.append(rootY, t, encodeValue("double", 0.15)!);
      log.append(length, t, encodeValue("double", 1.2)!);
      log.append(color, t, encodeValue("string", "#ff00ff")!);
      log.append(weight, t, encodeValue("double", 12)!);
    }
  }
  return Buffer.from(log.bytes());
}

async function openLog(page: Page, buffer = objectsLog()) {
  await page.goto("/");
  await page.getByRole("button", { name: "Toggle navigation" }).click();
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByLabel("Open log file").setInputFiles({ name: "objects.wpilog", mimeType: "application/octet-stream", buffer });
  await page.getByRole("button", { name: "Build from this log" }).click();
  await expect(page.getByRole("region", { name: "2D field", exact: true })).toBeVisible();
}

async function newField3d(page: Page, signal: string) {
  await page.getByLabel("Search signals").fill(signal);
  await page.getByRole("treeitem", { name: new RegExp(signal.split("/").pop()!) }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "New 3d field" }).click();
  await page.getByLabel("Search signals").fill("");
  return page.getByRole("region", { name: "3D field", exact: true });
}

/** Picks from a source's dropdown (what it is drawn as, its options, visibility and color). */
async function fromSourceMenu(page: Page, pane: Locator, name: string, item: string, group?: string) {
  await pane.getByRole("button", { name: `${name} options`, exact: true }).click();
  const menu = page.getByRole("menu");
  await (group ? menu.getByRole("group", { name: group }) : menu).getByRole(group === "Show as" ? "menuitemradio" : "menuitem", { name: item, exact: true }).click();
}

async function dropOn(page: Page, signal: string, pane: Locator) {
  await page.getByLabel("Search signals").fill(signal);
  // A search lists signals by their full path.
  await page.getByRole("treeitem", { name: signal, exact: true }).first().dragTo(pane.getByLabel(/^3D field view/));
  await page.getByLabel("Search signals").fill("");
}

/** Drags a folder (a Mechanism2d) from the signal tree, opening the folders above it. */
async function dropFolder(page: Page, path: string, pane: Locator) {
  const tree = page.getByRole("tree", { name: "Signal list" });
  const parts = path.split("/").filter(Boolean);
  for (const part of parts.slice(0, -1)) {
    const item = tree.getByRole("treeitem", { name: part, exact: true }).first();
    if ((await item.getAttribute("aria-expanded")) !== "true") await item.click();
  }
  await tree.getByRole("treeitem", { name: parts.at(-1)!, exact: true }).first().dragTo(pane.getByLabel(/^3D field view/));
}

const snap = async (view: Locator) => (await view.screenshot()).toString("base64");
/** How many pixels differ clearly between two pictures, and how many of `b` are magenta. */
async function compare(page: Page, a: string, b: string) {
  return page.evaluate(
    async ([a, b]) => {
      const read = async (png: string) => {
        const img = new Image();
        img.src = `data:image/png;base64,${png}`;
        await img.decode();
        const c = document.createElement("canvas");
        [c.width, c.height] = [img.width, img.height];
        const ctx = c.getContext("2d")!;
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, c.width, c.height).data;
      };
      const [da, db] = [await read(a), await read(b)];
      let changed = 0,
        magenta = 0;
      for (let i = 0; i < Math.min(da.length, db.length); i += 4) {
        if (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]) > 60) changed++;
        if (db[i] > 170 && db[i + 2] > 170 && db[i + 1] < 90) magenta++;
      }
      return { changed, magenta };
    },
    [a, b],
  );
}

/** Hiding a source changes the picture (it draws something), and showing it brings it back. */
async function draws(page: Page, pane: Locator, name: string, min = 40) {
  const view = pane.getByLabel(/^3D field view/);
  await page.waitForTimeout(300);
  const shown = await snap(view);
  await fromSourceMenu(page, pane, name, "Hide");
  await expect.poll(async () => (await compare(page, shown, await snap(view))).changed, { message: `${name} draws something` }).toBeGreaterThan(min);
  await fromSourceMenu(page, pane, name, "Show");
  await expect.poll(async () => (await compare(page, shown, await snap(view))).changed).toBeLessThan(min);
}

const source = (pane: Locator, name: string) => pane.getByRole("listitem", { name: new RegExp(`^${name.replace("/", "\\/")}, `) });

test("picks each source's 3D type like AdvantageScope: attachments to the robot, AprilTags with IDs, cones, axes, game pieces, heatmap and a camera override", async ({ page }) => {
  test.setTimeout(120_000);
  page.on("pageerror", (error) => {
    throw error;
  });
  // The web build with no field model (none shipped either): the simple field.
  await routeBundled(page);
  await openLog(page);
  const pane = await newField3d(page, "/RealOutputs/Odometry/Robot");
  const view = pane.getByLabel(/^3D field view/);
  await expect(view).toBeVisible();
  await expect(source(pane, "Odometry/Robot")).toHaveAccessibleName("Odometry/Robot, Robot");
  // Room to work: the pane maximized, and the simple-field note (this is the web build) put away.
  await pane.getByRole("button", { name: "Maximize pane" }).click();
  await pane.getByRole("status", { name: "3D field notes" }).getByRole("button", { name: "Hide note" }).click();

  // Dropped sources take the type their value and name say: AdvantageScope's choices.
  for (const s of [
    "/RealOutputs/Drive/Heading",
    "/RealOutputs/Drive/ModuleStates",
    "/RealOutputs/Auto/Target",
    "/RealOutputs/Vision/TagPoses",
    "/RealOutputs/Vision/TagIds",
    "/RealOutputs/Vision/Camera",
    "/RealOutputs/Shooter/Camera",
    "/RealOutputs/Sim/Fuel",
    "/RealOutputs/Odometry/Estimate",
  ])
    await dropOn(page, s, pane);
  // A Mechanism2d is a folder; it attaches to the robot above it in the list (the only robot once the types below are picked).
  await dropFolder(page, "/RealOutputs/Arm/Mechanism", pane);
  await expect(source(pane, "Drive/Heading")).toHaveAccessibleName("Drive/Heading, Rotation override");
  await expect(source(pane, "Drive/ModuleStates")).toHaveAccessibleName("Drive/ModuleStates, Swerve states");
  await expect(source(pane, "Arm/Mechanism")).toHaveAccessibleName("Arm/Mechanism, Mechanism");
  await expect(source(pane, "Vision/TagIds")).toHaveAccessibleName("Vision/TagIds, AprilTag IDs");
  await expect(source(pane, "Sim/Fuel")).toHaveAccessibleName("Sim/Fuel, Game piece");

  // The rest are picked from the 3D field's own list (the 2D field's arrow is the 3D cone).
  const pick = async (name: string, type: string) => {
    await fromSourceMenu(page, pane, name, type, "Show as");
    await expect(source(pane, name)).toHaveAccessibleName(`${name}, ${type}`);
  };
  await pane.getByRole("button", { name: "Vision/TagPoses options", exact: true }).click();
  const choices = await page.getByRole("menu").getByRole("group", { name: "Show as" }).getByRole("menuitemradio").allTextContents();
  await page.keyboard.press("Escape");
  expect(choices).toEqual(expect.arrayContaining(["Robot", "Ghost", "Component", "Trajectory", "AprilTag", "Axes", "Cone", "Game piece", "Camera override"]));
  await pick("Auto/Target", "Cone");
  await pick("Vision/TagPoses", "AprilTag");
  await pick("Vision/Camera", "Axes");
  await pick("Shooter/Camera", "Camera override");
  await pick("Odometry/Estimate", "Heatmap");
  await page.waitForTimeout(500);
  await page.screenshot({ path: test.info().outputPath("objects-light.png") });

  // Every one of them draws, and its attachments change the robot.
  await draws(page, pane, "Drive/Heading");
  await draws(page, pane, "Drive/ModuleStates");
  await draws(page, pane, "Arm/Mechanism");
  await draws(page, pane, "Auto/Target", 20);
  await draws(page, pane, "Vision/TagPoses");
  await draws(page, pane, "Vision/TagIds", 10);
  await draws(page, pane, "Vision/Camera", 20);
  await draws(page, pane, "Sim/Fuel", 10);
  await draws(page, pane, "Odometry/Estimate");
  // The mechanism's arm is drawn in its own colour, on the robot.
  expect((await compare(page, await snap(view), await snap(view))).magenta).toBeGreaterThan(20);

  // The mechanism's plane: the side view turns to a front view.
  const side = await snap(view);
  await pane.getByRole("button", { name: "Arm/Mechanism options" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Front view (YZ plane)" }).click();
  await expect.poll(async () => (await compare(page, side, await snap(view))).changed).toBeGreaterThan(20);

  // Orbit robot: the camera turns with the robot (the rotation override turns it).
  await pane.getByRole("button", { name: "Robot", exact: true }).click();
  await page.waitForTimeout(700);
  const turned = await snap(view);
  await fromSourceMenu(page, pane, "Drive/Heading", "Hide");
  await expect.poll(async () => (await compare(page, turned, await snap(view))).changed).toBeGreaterThan(500);
  await fromSourceMenu(page, pane, "Drive/Heading", "Show");

  // Driver station: the log says blue 3, so "auto" is blue 3; red 1 is across the field.
  await pane.getByRole("button", { name: "Driver station" }).click();
  await expect(pane.getByLabel("Driver station")).toHaveValue("auto");
  await page.waitForTimeout(700);
  const auto = await snap(view);
  await pane.getByLabel("Driver station").selectOption({ label: "Blue 3" });
  await page.waitForTimeout(700);
  const blue3 = (await compare(page, auto, await snap(view))).changed;
  await pane.getByLabel("Driver station").selectOption({ label: "Blue 2" });
  await page.waitForTimeout(700);
  const blue2 = (await compare(page, auto, await snap(view))).changed;
  expect(blue3 * 4).toBeLessThan(blue2);
  await pane.getByLabel("Driver station").selectOption({ label: "Red 1" });
  await expect.poll(async () => (await compare(page, auto, await snap(view))).changed).toBeGreaterThan(2000);
  await page.waitForTimeout(600);
  await page.screenshot({ path: test.info().outputPath("red-1.png") });

  // The camera override is a robot camera: the view from the turret camera's pose, at 4:3.
  await pane.getByRole("button", { name: "Robot camera" }).click();
  await expect(pane.getByRole("button", { name: "Robot camera" })).toHaveAttribute("aria-pressed", "true");
  await page.waitForTimeout(300);
  const turretView = await snap(view);
  await page.screenshot({ path: test.info().outputPath("camera-override.png") });
  await fromSourceMenu(page, pane, "Shooter/Camera", "Hide");
  await expect(pane.getByText("This robot model has no cameras.")).toBeVisible();
  expect((await compare(page, turretView, await snap(view))).changed).toBeGreaterThan(2000);
  await fromSourceMenu(page, pane, "Shooter/Camera", "Show");
  await pane.getByRole("button", { name: "Field", exact: true }).click();

  // Dark mode.
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await page.waitForTimeout(700);
  await page.screenshot({ path: test.info().outputPath("objects-dark.png") });
});

/** The desktop app's commands, with the team's robot CAD (one front camera) and the season's field model. */
async function desktop(page: Page) {
  const repo = mkdtempSync(join(tmpdir(), "field3d-objects-repo-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  const state = bridgeState(repo, mkdtempSync(join(tmpdir(), "field3d-objects-data-")));
  const user = join(mkdtempSync(join(tmpdir(), "field3d-objects-assets-")), "userAssets");
  writeFakeAscopeAsset(user, "Robot_TeamBot");
  writeFakeAscopeAsset(user, "Field3d_2026FRCFieldV2");
  state.ascope.roots = [user];
  await installBridge(page, createBridge(state));
}

test("the robot model's own cameras and the field model's driver stations are camera views", async ({ page }) => {
  test.setTimeout(90_000);
  page.on("pageerror", (error) => {
    throw error;
  });
  await desktop(page);
  await openLog(page);
  const pane = await newField3d(page, "/RealOutputs/Odometry/Robot");
  const view = pane.getByLabel(/^3D field view/);
  await pane.getByRole("button", { name: "View options" }).click();
  await expect(pane.getByLabel("Robot model")).toHaveValue("");
  await expect(pane.getByRole("status", { name: "3D field notes" })).toBeHidden();

  // The team robot's config has a front camera: the robot camera looks out of it.
  await pane.getByRole("button", { name: "Robot camera" }).click();
  await page.waitForTimeout(400);
  const front = await snap(view);
  await page.screenshot({ path: test.info().outputPath("robot-camera.png") });
  // Turning the robot (a rotation override) turns its camera.
  await dropOn(page, "/RealOutputs/Drive/Heading", pane);
  await expect(source(pane, "Drive/Heading")).toHaveAccessibleName("Drive/Heading, Rotation override");
  await expect.poll(async () => (await compare(page, front, await snap(view))).changed).toBeGreaterThan(2000);

  // Driver stations come from the field model's config: each of the six is its own view.
  await pane.getByRole("button", { name: "Driver station" }).click();
  await pane.getByLabel("Driver station").selectOption({ label: "Blue 1" });
  await page.waitForTimeout(700);
  const blue1 = await snap(view);
  await pane.getByLabel("Driver station").selectOption({ label: "Blue 3" });
  await expect.poll(async () => (await compare(page, blue1, await snap(view))).changed).toBeGreaterThan(500);
  await page.waitForTimeout(600);
  await page.screenshot({ path: test.info().outputPath("blue-3.png") });
});

/**
 * A 2025 log: two robots side by side, the simulation's coral (two pieces), one AprilTag pose with no
 * ID and a camera override half a metre in front of it, looking at it.
 */
function choicesLog() {
  const log = new LiveLog("choices.wpilog");
  const e = (name: string, type: string) => log.entry(name, type);
  const robot = e("/RealOutputs/Odometry/Robot", "struct:Pose2d");
  const other = e("/RealOutputs/Odometry/Partner", "struct:Pose2d");
  const coral = e("/RealOutputs/Sim/Coral", "struct:Pose3d[]");
  const tag = e("/RealOutputs/Vision/TagPoses", "struct:Pose3d[]");
  const ids = e("/RealOutputs/Vision/TagIds", "double[]");
  const cam = e("/RealOutputs/Vision/TagCamera", "struct:Pose3d");
  for (let i = 0; i <= 30; i++) {
    const t = i * 100_000;
    log.append(robot, t, encodeValue("double[]", [2.5, 2, 0])!);
    log.append(other, t, encodeValue("double[]", [6.5, 2, 0])!);
    log.append(coral, t, encodeValue("double[]", [4.5, 1.5, 0.3, 1, 0, 0, 0, 4.5, 2.5, 0.3, 1, 0, 0, 0])!);
    // The tag faces the scoring table (-y); the camera looks at it (+y).
    log.append(tag, t, encodeValue("double[]", [8, 6, 0.6, ...quarter(-Math.PI / 2)])!);
    log.append(ids, t, encodeValue("double[]", [3])!);
    log.append(cam, t, encodeValue("double[]", [8, 5.6, 0.6, ...quarter(Math.PI / 2)])!);
  }
  return Buffer.from(log.bytes());
}

/** Pixels of `png` whose colour passes `test` (r, g, b 0-255). */
const countPixels = (page: Page, png: string, test: string) =>
  page.evaluate(
    async ([png, test]) => {
      const img = new Image();
      img.src = `data:image/png;base64,${png}`;
      await img.decode();
      const c = document.createElement("canvas");
      [c.width, c.height] = [img.width, img.height];
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      const pass = new Function("r", "g", "b", `return ${test};`) as (r: number, g: number, b: number) => boolean;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (pass(d[i], d[i + 1], d[i + 2])) n++;
      return n;
    },
    [png, test],
  );
/** The middle of a picture: how bright it is (0-255), and how alike its left and right halves are (0-1). */
const middle = (page: Page, png: string) =>
  page.evaluate(async (png) => {
    const img = new Image();
    img.src = `data:image/png;base64,${png}`;
    await img.decode();
    const c = document.createElement("canvas");
    [c.width, c.height] = [img.width, img.height];
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const side = Math.round(Math.min(img.width, img.height) * 0.3);
    const [x0, y0] = [Math.round(img.width / 2 - side / 2), Math.round(img.height / 2 - side / 2)];
    const d = ctx.getImageData(x0, y0, side, side).data;
    const lum = (x: number, y: number) => {
      const i = (y * side + x) * 4;
      return (d[i] + d[i + 1] + d[i + 2]) / 3;
    };
    let sum = 0,
      alike = 0;
    for (let y = 0; y < side; y++)
      for (let x = 0; x < side; x++) {
        sum += lum(x, y);
        if (Math.abs(lum(x, y) - lum(side - 1 - x, y)) < 60) alike++;
      }
    return { brightness: sum / side / side, symmetry: alike / side / side };
  }, png);

test("each robot picks its own model, a game piece source picks one of the field's pieces, and a tag with no ID is a smiley", async ({ page }) => {
  test.setTimeout(120_000);
  page.on("pageerror", (error) => {
    throw error;
  });
  const repo = mkdtempSync(join(tmpdir(), "field3d-choices-repo-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  const state = bridgeState(repo, mkdtempSync(join(tmpdir(), "field3d-choices-data-")));
  const user = join(mkdtempSync(join(tmpdir(), "field3d-choices-assets-")), "userAssets");
  writeFakeAscopeAsset(user, "Robot_TeamBot");
  writeFakeAscopeAsset(user, "Robot_KitBot");
  writeFakeAscopeAsset(user, "Field3d_2025FRCFieldWeldedV3");
  state.ascope.roots = [user];
  await installBridge(page, createBridge(state));

  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByLabel("Open log file").setInputFiles({ name: "choices.wpilog", mimeType: "application/octet-stream", buffer: choicesLog() });
  const pane = await newField3d(page, "/RealOutputs/Odometry/Robot");
  const view = pane.getByLabel(/^3D field view/);
  await pane.getByRole("button", { name: "Maximize pane" }).click();
  await pane.getByRole("button", { name: "3D field options" }).click();
  await page.getByRole("menuitemcheckbox", { name: "2025 field" }).click();
  await expect(pane.getByRole("status", { name: "3D field notes" })).toBeHidden();
  for (const s of ["/RealOutputs/Odometry/Partner", "/RealOutputs/Sim/Coral"]) await dropOn(page, s, pane);
  await fromSourceMenu(page, pane, "Odometry/Partner", "Robot", "Show as");
  await expect(source(pane, "Sim/Coral")).toHaveAccessibleName("Sim/Coral, Game piece");

  // Every robot is the pane's model (the team robot) until a source picks its own: the kit robot's
  // green bumpers appear with the partner, and only there.
  await pane.getByRole("button", { name: "View options" }).click();
  await pane.getByLabel("Robot model").selectOption({ label: "TeamBot (test)" });
  const green = "g > 140 && r < 90 && b < 110";
  await page.waitForTimeout(500);
  const team = await snap(view);
  expect(await countPixels(page, team, green)).toBeLessThan(10);
  await pane.getByRole("button", { name: "Odometry/Partner options" }).click();
  await expect(page.getByRole("menuitemcheckbox", { name: "Robot model: pane default (TeamBot (test))" })).toBeChecked();
  await page.getByRole("menuitemcheckbox", { name: "Robot model: KitBot (test)" }).click();
  await expect.poll(async () => countPixels(page, await snap(view), green)).toBeGreaterThan(60);
  // The pane's model changes the robot that has no model of its own, not the partner.
  const kit = await countPixels(page, await snap(view), green);
  await pane.getByLabel("Robot model").selectOption({ label: "Simple box" });
  await page.waitForTimeout(500);
  expect(Math.abs((await countPixels(page, await snap(view), green)) - kit)).toBeLessThan(kit * 0.25);
  await pane.getByRole("button", { name: "Odometry/Partner options" }).click();
  await expect(page.getByRole("menuitemcheckbox", { name: "Robot model: KitBot (test)" })).toBeChecked();
  await page.getByRole("menuitemcheckbox", { name: "Robot model: KitBot (test)" }).click();
  await page.screenshot({ path: test.info().outputPath("robot-models.png") });

  // The coral is the season's first piece (a white pipe); the source can draw the field's algae instead.
  const teal = "g > 120 && b > 100 && r < 70 && g - r > 70";
  await page.waitForTimeout(300);
  expect(await countPixels(page, await snap(view), teal)).toBeLessThan(10);
  await pane.getByRole("button", { name: "Sim/Coral options" }).click();
  await expect(page.getByRole("menuitemcheckbox", { name: "Game piece: Coral" })).toBeChecked();
  await page.getByRole("menuitemcheckbox", { name: "Game piece: Algae" }).click();
  await expect.poll(async () => countPixels(page, await snap(view), teal)).toBeGreaterThan(40);
  await page.screenshot({ path: test.info().outputPath("game-piece-algae.png") });

  // A tag with no ID is AdvantageScope's smiley: seen through a camera override in front of it, a
  // bright face (not a blank black square), the same left and right. Its ID turns it into the real tag.
  for (const s of ["/RealOutputs/Vision/TagPoses", "/RealOutputs/Vision/TagCamera"]) await dropOn(page, s, pane);
  await fromSourceMenu(page, pane, "Vision/TagPoses", "AprilTag", "Show as");
  await fromSourceMenu(page, pane, "Vision/TagCamera", "Camera override", "Show as");
  await pane.getByRole("button", { name: "Robot camera" }).click();
  await page.waitForTimeout(500);
  const smiley = await middle(page, await snap(view));
  await page.screenshot({ path: test.info().outputPath("smiley-tag.png") });
  // A blank tag's middle is black; the face is light grey under the field's lights.
  expect(smiley.brightness).toBeGreaterThan(60);
  expect(smiley.symmetry).toBeGreaterThan(0.95);
  await dropOn(page, "/RealOutputs/Vision/TagIds", pane);
  await expect(source(pane, "Vision/TagIds")).toHaveAccessibleName("Vision/TagIds, AprilTag IDs");
  await expect.poll(async () => (await middle(page, await snap(view))).symmetry).toBeLessThan(0.9);
});

/** 6 s: an estimate logged once and never again, and a path replanned at 3 s between the same two ends. */
function changesLog() {
  const log = new LiveLog("changes.wpilog");
  const estimate = log.entry("/RealOutputs/Odometry/Estimate", "struct:Pose2d");
  const path = log.entry("/RealOutputs/Auto/Path", "struct:Pose2d[]");
  const robot = log.entry("/RealOutputs/Odometry/Robot", "struct:Pose2d");
  log.append(estimate, 0, encodeValue("double[]", [4, 4, 0])!);
  const through = (y: number) => encodeValue("double[]", [6, 4, 0, 9, y, 0, 12, 4, 0])!;
  log.append(path, 0, through(7));
  log.append(path, 3_000_000, through(1));
  for (let i = 0; i <= 60; i++) log.append(robot, i * 100_000, encodeValue("double[]", [2, 2, 0])!);
  return Buffer.from(log.bytes());
}

test("a ghost takes a new color and fades out, and a path replanned between the same ends is drawn anew", async ({ page }) => {
  test.setTimeout(90_000);
  await routeBundled(page);
  await openLog(page, changesLog());
  const pane = await newField3d(page, "/RealOutputs/Odometry/Estimate");
  const view = pane.getByLabel(/^3D field view/);
  await pane.getByRole("button", { name: "Maximize pane" }).click();
  await pane.getByRole("status", { name: "3D field notes" }).getByRole("button", { name: "Hide note" }).click();
  await fromSourceMenu(page, pane, "Odometry/Estimate", "Ghost", "Show as");
  await page.waitForTimeout(500);

  const before = await snap(view);
  await pane.getByRole("button", { name: "Odometry/Estimate options", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Color #e5534b" }).click();
  await expect.poll(async () => (await compare(page, before, await snap(view))).changed, { message: "the ghost is red" }).toBeGreaterThan(100);

  // Its value stopped updating at 0 s: 5 s later it has faded away.
  await pane.getByRole("button", { name: "Odometry/Estimate options", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Fade out when it stops updating" }).click();
  // (By keyboard: the timeline's buttons show a tooltip over the view.)
  await page.waitForTimeout(300);
  const solid = await snap(view);
  await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(async () => (await compare(page, solid, await snap(view))).changed, { message: "the ghost fades" }).toBeGreaterThan(100);

  await page.keyboard.press("Shift+ArrowLeft");
  await dropOn(page, "/RealOutputs/Auto/Path", pane);
  await expect(source(pane, "Auto/Path")).toHaveAccessibleName("Auto/Path, Trajectory");
  await fromSourceMenu(page, pane, "Odometry/Estimate", "Hide");
  await page.waitForTimeout(500);
  const first = await snap(view);
  await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(async () => (await compare(page, first, await snap(view))).changed, { message: "the replanned path" }).toBeGreaterThan(200);
});
