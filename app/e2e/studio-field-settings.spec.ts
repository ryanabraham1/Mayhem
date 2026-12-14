// AdvantageScope's field settings in Studio: the coordinate-system preference the 2D and 3D fields share,
// the 2D field's "Locked to Robot & Rotation" camera, the 3D field picker (the season's model, the built-in
// Evergreen and Axes fields, and every field the asset release offers), any field of view from 10° to
// 160°, and the 3D rendering modes (cinematic, standard, low power, low power on battery, antialiasing).
import { expect, test, type Locator, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";
import { bridgeState, createBridge, installBridge, writeFakeAscopeAsset } from "../../scripts/desktop-bridge.mjs";

/** A 6 s log on the blue alliance: the robot at (2, 2) turns from facing +x to facing +y at 3 s; a partner sits 2 m to its left (+y). */
function turnLog() {
  const log = new LiveLog("turn.wpilog");
  const robot = log.entry("/RealOutputs/Odometry/Robot", "struct:Pose2d");
  const partner = log.entry("/RealOutputs/Odometry/Partner", "struct:Pose2d");
  for (let i = 0; i <= 60; i++) {
    const t = i * 100_000;
    log.append(robot, t, encodeValue("double[]", [2, 2, t < 3_000_000 ? 0 : Math.PI / 2])!);
    log.append(partner, t, encodeValue("double[]", [2, 4, 0])!);
  }
  return Buffer.from(log.bytes());
}

/** Picks from a source's dropdown (what it is drawn as, its options, visibility and color). */
async function fromSourceMenu(page: Page, pane: Locator, name: string, item: string, group?: string) {
  await pane.getByRole("button", { name: `${name} options`, exact: true }).click();
  const menu = page.getByRole("menu");
  await (group ? menu.getByRole("group", { name: group }) : menu).getByRole(group === "Show as" ? "menuitemradio" : "menuitem", { name: item, exact: true }).click();
}

const region = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

/** Where pixels near `hex` sit on a 2D canvas: how many, and their centre as a fraction of its size. */
const pixels = (canvas: Locator, hex: string, tolerance = 30) =>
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

/** The screen direction (radians, y down) from the lead robot (purple, first colour) to the partner (second colour). */
async function partnerBearing(canvas: Locator) {
  const lead = await pixels(canvas, "#6b3fe6");
  const partner = await pixels(canvas, "#e5534b");
  expect(lead.n).toBeGreaterThan(20);
  expect(partner.n).toBeGreaterThan(20);
  const box = (await canvas.boundingBox())!;
  return Math.atan2((partner.y - lead.y) * box.height, (partner.x - lead.x) * box.width);
}
const turned = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

test("the 2D field's camera locked to the robot and its rotation turns the field with the robot", async ({ page }) => {
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByLabel("Open log file").setInputFiles({ name: "turn.wpilog", mimeType: "application/octet-stream", buffer: turnLog() });
  await page.getByRole("button", { name: "Build from this log" }).click();
  const field = region(page, "2D field");
  const canvas = field.getByLabel("2D field view");
  await expect(canvas).toBeVisible();
  // A plain field image, so only the two robots are coloured.
  await field.getByLabel("Field image").selectOption("evergreen");
  await page.getByLabel("Search signals").fill("/RealOutputs/Odometry/Partner");
  await page.getByRole("treeitem", { name: "/RealOutputs/Odometry/Partner", exact: true }).first().dragTo(canvas);
  await page.getByLabel("Search signals").fill("");
  await fromSourceMenu(page, field, "Odometry/Partner", "Robot", "Show as");

  // Locked to the robot: the view follows it, the field keeps its way up while the robot turns.
  await field.getByRole("button", { name: "2D field options" }).click();
  await page.getByRole("menuitem", { name: /^Camera: Unlocked/ }).click();
  await page.getByRole("menuitemcheckbox", { name: "Locked to robot", exact: true }).click();
  await page.keyboard.press("Home");
  await page.waitForTimeout(200);
  const before = await partnerBearing(canvas);
  await page.keyboard.press("End");
  await page.waitForTimeout(200);
  expect(turned(before, await partnerBearing(canvas))).toBeLessThan(0.15);

  // Locked to the robot and its rotation (AdvantageScope's): the robot always faces the same way on
  // screen, so the field (and the partner) turns a quarter turn when the robot does.
  await field.getByRole("button", { name: "2D field options" }).click();
  await page.getByRole("menuitem", { name: /^Camera: Locked to robot/ }).click();
  await page.getByRole("menuitemcheckbox", { name: "Locked to robot & rotation" }).click();
  await page.keyboard.press("Home");
  await page.waitForTimeout(200);
  const facingX = await partnerBearing(canvas);
  await page.keyboard.press("End");
  await page.waitForTimeout(200);
  expect(Math.abs(turned(facingX, await partnerBearing(canvas)) - Math.PI / 2)).toBeLessThan(0.15);
  await page.screenshot({ path: test.info().outputPath("locked-rotation.png") });
  await field.getByRole("button", { name: "2D field options" }).click();
  await expect(page.getByRole("menuitem", { name: "Camera: Locked to robot & rotation" })).toBeVisible();
});

/** The desktop app with the season's (2026) field model on this computer and the asset release's list. */
async function desktop(page: Page) {
  const repo = mkdtempSync(join(tmpdir(), "field-settings-repo-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  const state = bridgeState(repo, mkdtempSync(join(tmpdir(), "field-settings-data-")));
  const user = join(mkdtempSync(join(tmpdir(), "field-settings-assets-")), "userAssets");
  writeFakeAscopeAsset(user, "Field3d_2026FRCFieldV2");
  state.ascope.roots = [user];
  await installBridge(page, createBridge(state));
  return state;
}

async function open3d(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByLabel("Open log file").setInputFiles({ name: "turn.wpilog", mimeType: "application/octet-stream", buffer: turnLog() });
  await page.getByRole("button", { name: "Build from this log" }).click();
  await expect(region(page, "2D field")).toBeVisible();
  await page.getByLabel("Search signals").fill("/RealOutputs/Odometry/Robot");
  await page.getByRole("treeitem", { name: /Robot/ }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "New 3d field" }).click();
  await page.getByLabel("Search signals").fill("");
  const pane = region(page, "3D field");
  await pane.getByRole("button", { name: "Maximize pane" }).click();
  return pane;
}

const snap = async (view: Locator) => (await view.screenshot()).toString("base64");
/** Reads a PNG's pixels in the page and runs `measure` over them. */
const inPicture = <T,>(page: Page, pngs: string[], measure: string) =>
  page.evaluate(
    async ([pngs, measure]) => {
      const read = async (png: string) => {
        const img = new Image();
        img.src = `data:image/png;base64,${png}`;
        await img.decode();
        const c = document.createElement("canvas");
        [c.width, c.height] = [img.width, img.height];
        const ctx = c.getContext("2d")!;
        ctx.drawImage(img, 0, 0);
        return { d: ctx.getImageData(0, 0, c.width, c.height).data, w: img.width, h: img.height };
      };
      const pics = await Promise.all((pngs as string[]).map(read));
      return new Function("pics", measure)(pics);
    },
    [pngs, measure] as const,
  ) as Promise<T>;
/** Where a source is drawn: the centre (fractions of the view) of what changes when it is hidden. */
async function whereIs(page: Page, pane: Locator, name: string) {
  const view = pane.getByLabel(/^3D field view/);
  await page.waitForTimeout(400);
  const shown = await snap(view);
  await fromSourceMenu(page, pane, name, "Hide");
  await page.waitForTimeout(400);
  const hidden = await snap(view);
  await fromSourceMenu(page, pane, name, "Show");
  return inPicture<{ n: number; x: number; y: number }>(
    page,
    [shown, hidden],
    `const [a, b] = pics; let n = 0, sx = 0, sy = 0;
     for (let i = 0; i < a.d.length; i += 4)
       if (Math.abs(a.d[i] - b.d[i]) + Math.abs(a.d[i + 1] - b.d[i + 1]) + Math.abs(a.d[i + 2] - b.d[i + 2]) > 60) { n++; sx += (i / 4) % a.w; sy += Math.floor(i / 4 / a.w); }
     return { n, x: n ? sx / n / a.w : 0, y: n ? sy / n / a.h : 0 };`,
  );
}
/** The pure red of AdvantageScope's x axis: how much, and where across the view. */
const redAxis = (page: Page, png: string) =>
  inPicture<{ n: number; x: number }>(
    page,
    [png],
    `const [a] = pics; let n = 0, sx = 0;
     for (let i = 0; i < a.d.length; i += 4) if (a.d[i] > 110 && a.d[i] - a.d[i + 1] > 60 && a.d[i] - a.d[i + 2] > 60) { n++; sx += (i / 4) % a.w; }
     return { n, x: n ? sx / n / a.w : 0 };`,
  );

async function pickFromMenu(page: Page, pane: Locator, item: RegExp, choice: string) {
  await pane.getByRole("button", { name: "3D field options" }).click();
  await page.getByRole("menuitem", { name: item }).click();
  await page.getByRole("menuitemcheckbox", { name: choice, exact: true }).click();
}

test("the 3D field reads poses in the shared coordinate system, and its picker offers Evergreen, Axes and every downloadable field", async ({ page }) => {
  test.setTimeout(120_000);
  page.on("pageerror", (error) => {
    throw error;
  });
  const state = await desktop(page);
  const pane = await open3d(page);
  await pane.getByRole("button", { name: "View options" }).click();
  const picker = pane.getByLabel("Field model");
  await expect(picker).toHaveValue("");
  // The real field is here (no "simple field" note); only the simple robot's tip shows, as no robot CAD is installed.
  const notes = pane.getByRole("status", { name: "3D field notes" });
  await expect(notes).toContainText("userAssets");
  await expect(notes).not.toContainText("Simple field");
  await notes.getByRole("button", { name: "Hide note" }).click();

  // The 2026 field is the blue wall's: the robot at (2, 2) is near the blue end (left, from the scoring table).
  const wall = await whereIs(page, pane, "Odometry/Robot");
  expect(wall.n).toBeGreaterThan(100);
  expect(wall.x).toBeLessThan(0.35);

  // The same numbers from the field centre (x toward the blue wall) put it near the middle, on the red side.
  await pickFromMenu(page, pane, /^Coordinate system: Automatic/, "Field center, red's view (SystemCore)");
  const centre = await whereIs(page, pane, "Odometry/Robot");
  expect(centre.x).toBeGreaterThan(wall.x + 0.15);
  // The 2D field reads them the same way: the preference is shared.
  await pane.getByRole("button", { name: "Restore pane" }).click();
  await region(page, "2D field").getByRole("button", { name: "2D field options" }).click();
  await expect(page.getByRole("menuitem", { name: "Coordinate system: Field center, red's view (SystemCore)" })).toBeVisible();
  await page.keyboard.press("Escape");
  await pane.getByRole("button", { name: "Maximize pane" }).click();
  await notes.getByRole("button", { name: "Hide note" }).click();
  // Maximizing again shows the view fresh, with View options folded.
  await pane.getByRole("button", { name: "View options" }).click();

  // AdvantageScope's Evergreen field uses that convention itself, so "automatic" leaves the robot there.
  await picker.selectOption({ label: "Evergreen" });
  await pickFromMenu(page, pane, /^Coordinate system: Field center/, "Automatic (the field's convention)");
  const evergreen = await whereIs(page, pane, "Odometry/Robot");
  expect(Math.abs(evergreen.x - centre.x)).toBeLessThan(0.05);
  await page.screenshot({ path: test.info().outputPath("evergreen.png") });

  // The Axes field draws the coordinate system's axes at its origin: the field centre, then the blue corner.
  await picker.selectOption({ label: "Axes" });
  const view = pane.getByLabel(/^3D field view/);
  await page.waitForTimeout(500);
  const centred = await redAxis(page, await snap(view));
  expect(centred.n).toBeGreaterThan(15);
  expect(Math.abs(centred.x - 0.5)).toBeLessThan(0.1);
  await page.screenshot({ path: test.info().outputPath("axes-centre.png") });
  await pickFromMenu(page, pane, /^Coordinate system: Automatic/, "Blue alliance wall (FRC 2023 on)");
  await expect.poll(async () => (await redAxis(page, await snap(view))).x).toBeLessThan(0.35);
  await page.screenshot({ path: test.info().outputPath("axes-blue-wall.png") });

  // Every field in the asset release is offered; picking one not on this computer downloads it.
  await expect(picker.locator("option")).toContainText(["2026 Field (test)", "2022 FRC Field V1 (download 2.4 MB)", "2026-2027 FTC Field V1 (download 1.5 MB)"]);
  await picker.selectOption({ label: "2022 FRC Field V1 (download 2.4 MB)" });
  await expect.poll(() => state.ascope.downloads).toContain("Field3d_2022FRCFieldV1");
  await expect(picker.locator("option:checked")).toHaveText("2022 Field (test)");
  await expect(pane.getByRole("status", { name: "3D field download" })).toBeHidden();
  await expect(pane.getByRole("status", { name: "3D field notes" })).toBeHidden();
  // The pick is kept with the pane: back to the season's field.
  await picker.selectOption({ label: "2026 field" });
  await expect(picker).toHaveValue("");
});

test("3D rendering modes: low power on battery, cinematic shadows and antialiasing are Studio preferences", async ({ page }) => {
  test.setTimeout(90_000);
  page.on("pageerror", (error) => {
    throw error;
  });
  // A laptop on battery, as Chromium reports it (navigator.getBattery).
  await page.addInitScript(() => {
    const battery = Object.assign(new EventTarget(), { charging: false, level: 0.6 });
    (window as unknown as { __battery: typeof battery }).__battery = battery;
    Object.defineProperty(navigator, "getBattery", { value: () => Promise.resolve(battery) });
  });
  await desktop(page);
  const pane = await open3d(page);
  const view = pane.getByLabel(/^3D field view/);
  const scale = () => view.evaluate((c: HTMLCanvasElement) => c.width / c.clientWidth / devicePixelRatio);

  // On battery: low power, three quarters of the resolution.
  await expect(view).toHaveAttribute("data-render", "low-power");
  await expect.poll(scale).toBeCloseTo(0.75, 1);
  // Plugged in: the mains mode (standard), full resolution.
  await page.evaluate(() => {
    const b = (window as unknown as { __battery: EventTarget & { charging: boolean } }).__battery;
    b.charging = true;
    b.dispatchEvent(new Event("chargingchange"));
  });
  await expect(view).toHaveAttribute("data-render", "standard");
  await expect.poll(scale).toBeCloseTo(1, 1);
  await page.waitForTimeout(500);
  const standard = await snap(view);

  // Cinematic: spot lights and shadows change the picture.
  await pickFromMenu(page, pane, /^3D rendering: Standard/, "Cinematic (shadows)");
  await expect(view).toHaveAttribute("data-render", "cinematic");
  await page.waitForTimeout(800);
  const changed = await inPicture<number>(
    page,
    [standard, await snap(view)],
    `const [a, b] = pics; let n = 0; for (let i = 0; i < Math.min(a.d.length, b.d.length); i += 4) if (Math.abs(a.d[i] - b.d[i]) + Math.abs(a.d[i + 1] - b.d[i + 1]) + Math.abs(a.d[i + 2] - b.d[i + 2]) > 60) n++; return n;`,
  );
  expect(changed).toBeGreaterThan(2000);
  await page.screenshot({ path: test.info().outputPath("cinematic.png") });

  // Antialiasing off builds the renderer without it.
  await expect(view).toHaveAttribute("data-antialias", "true");
  await pane.getByRole("button", { name: "3D field options" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Antialiasing" }).click();
  await expect(view).toHaveAttribute("data-antialias", "false");

  // On battery again, with the battery mode "same as plugged in": still cinematic.
  await pickFromMenu(page, pane, /^3D rendering on battery: Low power/, "Same as plugged in");
  await page.evaluate(() => {
    const b = (window as unknown as { __battery: EventTarget & { charging: boolean } }).__battery;
    b.charging = false;
    b.dispatchEvent(new Event("chargingchange"));
  });
  await page.waitForTimeout(300);
  await expect(view).toHaveAttribute("data-render", "cinematic");
  // Kept as Studio preferences.
  const prefs = await page.evaluate(() => JSON.parse(localStorage.getItem("mayhem.studio.prefs.v1") ?? "{}"));
  expect(prefs).toMatchObject({ render3d: "cinematic", render3dBattery: "", antialias: false });
});
