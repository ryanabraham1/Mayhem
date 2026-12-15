// Studio's 3D field: the season's real field model (shipped with the app, else downloaded from
// AdvantageScope's asset release through the desktop app), the team's robot CAD from AdvantageScope's userAssets with its moving
// parts, camera presets, and the simple field with a clear note where there is no model.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";
import { bridgeState, createBridge, installBridge, routeBundled, writeBundledFields, writeFakeAscopeAsset } from "../../scripts/desktop-bridge.mjs";

/**
 * A 6 s log on the blue alliance: the robot drives from (2, 2) to (5, 2) facing +x, its pose
 * estimate trails 0.4 m behind, its arm (one component) swings up, and three FUEL sit on the field.
 */
function robotLog() {
  const log = new LiveLog("drive.wpilog");
  const pose = log.entry("/RealOutputs/Odometry/Robot", "struct:Pose2d");
  const estimate = log.entry("/RealOutputs/Odometry/Estimate", "struct:Pose2d");
  const parts = log.entry("/RealOutputs/Robot/Components", "struct:Pose3d[]");
  const fuel = log.entry("/RealOutputs/Sim/Fuel", "struct:Translation3d[]");
  const red = log.entry("NT:/FMSInfo/IsRedAlliance", "boolean");
  for (let i = 0; i <= 60; i++) {
    const t = i * 100_000;
    const x = 2 + (3 * i) / 60;
    log.append(pose, t, encodeValue("double[]", [x, 2, 0])!);
    log.append(estimate, t, encodeValue("double[]", [x - 0.4, 2, 0])!);
    const a = (i / 60) * (Math.PI / 2);
    // The arm turns about y at the robot's front: Pose3d is x, y, z then the quaternion w, x, y, z.
    log.append(parts, t, encodeValue("double[]", [0.3, 0, 0.4, Math.cos(-a / 2), 0, Math.sin(-a / 2), 0])!);
    log.append(fuel, t, encodeValue("double[]", [8, 4, 0.075, 8.3, 4, 0.075, 8.6, 4, 0.075])!);
    if (i === 0) log.append(red, t, encodeValue("boolean", false)!);
  }
  return Buffer.from(log.bytes());
}

/**
 * The desktop app's commands, with the team's robot CAD in a userAssets folder and no field model yet:
 * none on this computer, and none shipped with the app unless `bundled` (a folder like public/ascope).
 */
async function desktop(page: Page, bundled?: string, bundledRequests?: string[]) {
  const repo = mkdtempSync(join(tmpdir(), "field3d-repo-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  const state = bridgeState(repo, mkdtempSync(join(tmpdir(), "field3d-data-")));
  const user = join(mkdtempSync(join(tmpdir(), "field3d-assets-")), "userAssets");
  writeFakeAscopeAsset(user, "Robot_TeamBot");
  state.ascope.roots = [user];
  state.ascope.source = "";
  await installBridge(page, createBridge(state), { bundled, bundledRequests });
  return state;
}

/** Where strongly blue, red and orange pixels sit in a picture of `canvas`: how many and their mean x (0-1). */
async function colours(page: Page, canvas: Locator) {
  const png = (await canvas.screenshot()).toString("base64");
  return page.evaluate(async (png) => {
    const img = new Image();
    img.src = `data:image/png;base64,${png}`;
    await img.decode();
    const c = document.createElement("canvas");
    [c.width, c.height] = [img.width, img.height];
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const out = { blue: { n: 0, x: 0 }, red: { n: 0, x: 0 }, orange: { n: 0, x: 0 } };
    for (let i = 0; i < d.length; i += 4) {
      const [r, g, b] = [d[i], d[i + 1], d[i + 2]];
      const x = ((i / 4) % c.width) / c.width;
      const hit = b > r + 70 && b > g + 40 ? out.blue : r > g + 80 && r > b + 80 && g < 110 ? out.red : r > 180 && g > 90 && g < 170 && b < 80 ? out.orange : undefined;
      if (hit) {
        hit.n++;
        hit.x += x;
      }
    }
    for (const v of Object.values(out)) v.x = v.n ? v.x / v.n : 0;
    return out;
  }, png);
}

async function openLog(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Toggle navigation" }).click();
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByLabel("Open log file").setInputFiles({ name: "drive.wpilog", mimeType: "application/octet-stream", buffer: robotLog() });
  await page.getByRole("button", { name: "Build from this log" }).click();
  await expect(page.getByRole("region", { name: "2D field", exact: true })).toBeVisible();
}

/** Puts a signal in a new 3D field pane from the signal list's menu. */
async function newField3d(page: Page, signal: string) {
  await page.getByLabel("Search signals").fill(signal);
  await page.getByRole("treeitem", { name: new RegExp(signal.split("/").pop()!) }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "New 3d field" }).click();
  await page.getByLabel("Search signals").fill("");
  return page.getByRole("region", { name: "3D field", exact: true });
}

/** Drags a signal from the signal list onto a pane. */
async function dropOn(page: Page, signal: string, pane: Locator) {
  await page.getByLabel("Search signals").fill(signal);
  await page.getByRole("treeitem", { name: new RegExp(signal.split("/").pop()!) }).first().dragTo(pane.getByLabel(/^3D field view/));
  await page.getByLabel("Search signals").fill("");
}

test("downloads the season's real field, draws the team's robot CAD with its moving parts, and moves the camera between presets", async ({ page }) => {
  test.setTimeout(90_000);
  page.on("pageerror", (error) => {
    throw error;
  });
  const state = await desktop(page);
  // The first download fails: the simple field says why and can be tried again.
  state.ascope.fail = "GitHub refused the download (503).";
  await openLog(page);
  const pane = await newField3d(page, "/RealOutputs/Odometry/Robot");
  const view = pane.getByLabel(/^3D field view/);
  await expect(view).toBeVisible();

  // No field model on this computer: Studio downloads the real one without being asked.
  const note = pane.getByRole("status", { name: "3D field notes" });
  await expect(note).toContainText("Simple field. The real 2026 field could not be downloaded.");
  await expect(note).toContainText("GitHub refused the download (503).");
  // The team's CAD (from AdvantageScope's userAssets) is the robot, without being asked.
  await pane.getByRole("button", { name: "View options" }).click();
  await expect(pane.getByLabel("Robot model")).toHaveValue("");
  await expect(pane.getByLabel("Robot model").locator("option").first()).toHaveText("Team robot");
  await page.screenshot({ path: test.info().outputPath("simple-field.png") });
  await note.getByRole("button", { name: "Try again (4.9 MB)" }).click();
  await expect(note).toBeHidden();
  // The note goes as the download starts; the download itself finishes a moment later.
  await expect.poll(() => state.ascope.downloads).toEqual(["Field3d_2026FRCFieldV2"]);

  // The real field, blue alliance on the left as seen from the scoring table, red on the right.
  await expect.poll(async () => (await colours(page, view)).red.n).toBeGreaterThan(300);
  const field = await colours(page, view);
  expect(field.red.x).toBeGreaterThan(0.6);
  expect(field.blue.x).toBeLessThan(0.4);
  await page.screenshot({ path: test.info().outputPath("real-field.png") });

  // Setup picks the matching position and component array without dragging.
  await pane.getByRole("button", { name: "Set up robot" }).click();
  const setup = page.getByRole("dialog", { name: "Set up 3D robot" });
  await expect(setup.getByLabel("Moving parts")).toHaveValue("/RealOutputs/Robot/Components");
  await expect(setup.getByRole("status")).toContainText("Matched 1 component pose");
  await setup.getByRole("button", { name: "Apply setup" }).click();
  await pane.getByRole("button", { name: "Robot", exact: true }).click();
  await expect(pane.getByRole("button", { name: "Robot", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(pane.getByRole("listitem").filter({ hasText: "Components" })).toBeVisible();
  // At the start it points straight ahead, end-on to this camera; five seconds later it stands up.
  // Wait for the 420 ms camera move before comparing the arm at two times.
  await page.waitForTimeout(500);
  const endOn = (await colours(page, view)).orange.n;
  await page.getByRole("button", { name: "Forward 5 seconds" }).click();
  await expect.poll(async () => (await colours(page, view)).orange.n).toBeGreaterThan(Math.max(60, endOn * 3));
  await page.screenshot({ path: test.info().outputPath("robot-camera.png") });

  // Driver station views: the red one looks at the field from the far end, so the red hub is close and blue far.
  const before = await colours(page, view);
  await pane.getByRole("button", { name: "Driver station" }).click();
  await expect(pane.getByRole("button", { name: "Driver station" })).toHaveAttribute("aria-pressed", "true");
  await pane.getByLabel("Driver station").selectOption({ label: "Red 2" });
  await expect.poll(async () => JSON.stringify(await colours(page, view))).not.toBe(JSON.stringify(before));
  await page.waitForTimeout(600);
  await page.screenshot({ path: test.info().outputPath("red-ds.png") });

  // The pane remembers the choice, as the agent CLI and pane menu see it.
  await pane.getByRole("button", { name: "Field", exact: true }).click();
  await pane.getByLabel("Robot model").selectOption("box");
  await expect(pane.getByLabel("Robot model")).toHaveValue("box");
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: test.info().outputPath("dark.png") });
});

test("the season's field ships with the app: shown without a download, and fetched only when a 3D view is added", async ({ page }) => {
  test.setTimeout(60_000);
  page.on("pageerror", (error) => {
    throw error;
  });
  const bundled = writeBundledFields(mkdtempSync(join(tmpdir(), "field3d-bundled-")));
  const requests: string[] = [];
  const state = await desktop(page, bundled, requests);
  // Opening a log (graphs, the 2D field) reads no field model.
  await openLog(page);
  expect(requests).toEqual([]);

  // A 3D view draws the app's own field: blue alliance on the left, red on the right, with no note.
  const pane = await newField3d(page, "/RealOutputs/Odometry/Robot");
  const view = pane.getByLabel(/^3D field view/);
  // The app's field is in the scene (fetched, inflated and parsed; a busy CI machine takes its time).
  await expect(view).toHaveAttribute("data-field", "Field3d_2026FRCFieldV2", { timeout: 30_000 });
  await expect.poll(async () => (await colours(page, view)).red.n, { timeout: 15_000 }).toBeGreaterThan(300);
  const field = await colours(page, view);
  expect(field.red.x).toBeGreaterThan(0.6);
  expect(field.blue.x).toBeLessThan(0.4);
  await expect(pane.getByRole("status", { name: "3D field notes" })).toHaveCount(0);
  // The field's game piece models (model_N.glb) wait for a game piece source to show.
  expect([...new Set(requests)].sort()).toEqual(["/ascope/Field3d_2026FRCFieldV2/model.glb.gz", "/ascope/index.json"]);
  // Nothing was downloaded from AdvantageScope's release.
  expect(state.ascope.downloads).toEqual([]);
  await page.screenshot({ path: test.info().outputPath("bundled-field.png") });
});

test("without the desktop app or a shipped field the 3D field is the simple one, and says where the real one comes from", async ({ page }) => {
  page.on("pageerror", (error) => {
    throw error;
  });
  await routeBundled(page);
  await openLog(page);
  const pane = await newField3d(page, "/RealOutputs/Odometry/Robot");
  await expect(pane.getByLabel(/^3D field view/)).toBeVisible();
  const note = pane.getByRole("status", { name: "3D field notes" });
  await expect(note).toContainText("The real field model downloads in the Mayhem desktop app.");
  await expect(note.getByRole("button", { name: /Download/ })).toHaveCount(0);
  // No robot CAD either: the simple robot, and where the team's CAD goes.
  await expect(note).toContainText("userAssets");
  await note.getByRole("button", { name: "Hide note" }).click();
  await expect(note).toBeHidden();
  // The camera presets work without any model.
  await pane.getByRole("button", { name: "Driver station" }).click();
  await expect(pane.getByRole("button", { name: "Driver station" })).toHaveAttribute("aria-pressed", "true");
  await pane.getByLabel("Driver station").selectOption({ label: "Blue 2" });
  // AdvantageScope's "Set FOV": any whole number of degrees from 10 to 160, kept with the pane.
  await pane.getByRole("button", { name: "View options" }).click();
  const fov = pane.getByLabel("Field of view");
  await expect(fov).toHaveValue("50");
  await fov.fill("145");
  await fov.press("Enter");
  // Out of range: refused, the lens stays.
  await fov.fill("200");
  await fov.press("Enter");
  await expect(fov).toHaveValue("145");
  await fov.fill("90");
  await fov.press("Enter");
  await expect(fov).toHaveValue("90");
  // Every camera mode is in the pane's menu too.
  await page.getByRole("button", { name: /3D field options$/ }).click();
  await page.getByRole("menuitemcheckbox", { name: "Camera: robot", exact: true }).click();
  await expect(pane.getByRole("button", { name: "Robot", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(pane.getByLabel("Field of view")).toHaveValue("90");
});

test("moves freely around the 3D field: W A S D fly, Q and E go down and up, and scrolling flies through", async ({ page }) => {
  page.on("pageerror", (error) => {
    throw error;
  });
  // The simple field: software WebGL draws the real one at seconds a frame, and this is about the camera.
  await routeBundled(page);
  await openLog(page);
  const pane = await newField3d(page, "/RealOutputs/Odometry/Robot");
  const view = pane.getByLabel(/^3D field view/);
  await expect(view).toBeVisible();
  await pane.getByRole("status", { name: "3D field notes" }).getByRole("button", { name: "Hide note" }).click();
  await page.waitForTimeout(500);
  // Where the camera is (x,y,z in metres, two decimals), as the view reports it each frame.
  const at = async () => (await view.getAttribute("data-camera"))!.split(",").map(Number);
  const aim = async () => (await view.getAttribute("data-target"))!;
  const fly = async (key: string, ms: number) => {
    const from = await at();
    await page.keyboard.down(key);
    await page.waitForTimeout(ms);
    await page.keyboard.up(key);
    await expect.poll(async () => Math.hypot(...(await at()).map((v, i) => v - from[i])), { message: `fly key ${key}` }).toBeGreaterThan(0.3);
    return [from, await at()];
  };

  // Fly forward, across the field, and the picture changes with it.
  const start = (await view.screenshot()).toString("base64");
  await view.click();
  await fly("w", 900);
  await expect.poll(async () => (await view.screenshot()).toString("base64")).not.toBe(start);
  // The keys are the view's: playback and the other shortcuts did not see them.
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();

  // Sideways, up and down, back.
  for (const key of ["d", "a", "s"]) await fly(key, 500);
  const [belowUp, aboveUp] = await fly("e", 500);
  expect(aboveUp[2]).toBeGreaterThan(belowUp[2]);
  const [aboveDown, belowDown] = await fly("q", 500);
  expect(belowDown[2]).toBeLessThan(aboveDown[2]);

  // I/J/K/L look around from where the camera is: the picture changes, the camera stays put.
  // The view reports the camera a frame after it moves (a key-up applies one last step), rounded to the centimetre:
  // wait for it to settle, then allow one reported step, far less than flying moves it (3 m/s).
  const settled = async () => {
    let last = "";
    await expect
      .poll(async () => {
        const now = (await view.getAttribute("data-camera"))!;
        return [now === last, (last = now)][0];
      }, { intervals: [250], message: "the camera settles" })
      .toBe(true);
    return last.split(",").map(Number);
  };
  for (const key of ["j", "i", "l", "k"]) {
    const [before, from] = [await aim(), await settled()];
    await page.keyboard.down(key);
    await page.waitForTimeout(400);
    await page.keyboard.up(key);
    await expect.poll(aim, { message: `look key ${key}` }).not.toBe(before);
    const moved = (await settled()).map((v, i) => Math.abs(v - from[i]));
    expect(Math.max(...moved), `look key ${key} moved the camera from ${from} by ${moved}`).toBeLessThanOrEqual(0.011);
  }

  // Scrolling in never stops at a point: it keeps carrying the camera forward.
  const box = (await view.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 40; i++) await page.mouse.wheel(0, -400);
  await page.waitForTimeout(400);
  const deep = await at();
  for (let i = 0; i < 20; i++) await page.mouse.wheel(0, -400);
  await expect.poll(async () => Math.hypot(...(await at()).map((v, i) => v - deep[i]))).toBeGreaterThan(0.5);
  await page.screenshot({ path: test.info().outputPath("free-camera.png") });

  // The camera stays where it was left: switching dashboards and back keeps the view.
  await page.waitForTimeout(600);
  const left = await at();
  await page.getByRole("button", { name: "New dashboard" }).click();
  await page.getByRole("tab", { name: /^Main/ }).click();
  await expect.poll(async () => (await pane.getByLabel(/^3D field view/).getAttribute("data-camera")) ?? "").toBe(left.map((v) => v.toFixed(2)).join(","));
  // Choosing the Field preset goes back to the framed field.
  await pane.getByRole("button", { name: "Field", exact: true }).click();
  await expect.poll(async () => (await pane.getByLabel(/^3D field view/).getAttribute("data-camera")) ?? "").not.toBe(left.map((v) => v.toFixed(2)).join(","));
});
