// Camera sources on both fields: drawn where they are with what they see, any number of them, and looked
// through in the 3D field with their own lens.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";
import type { Inspectable } from "../src/three/inspect.ts";
import { routeBundled } from "../../scripts/desktop-bridge.mjs";

const FRONT = "/RealOutputs/Vision/FrontCam";
const BACK = "/RealOutputs/Vision/BackCam";
const TARGETS = "/RealOutputs/Vision/Targets";

/** A robot at (4, 4) facing +x, a camera above it looking the same way, one across the field looking back at it, and two targets between them. */
function camerasLog() {
  const log = new LiveLog("cameras.wpilog");
  const put = (name: string, type: string, values: number[]) => log.append(log.entry(name, type), 0, encodeValue("double[]", values)!);
  put("/RealOutputs/Odometry/Robot", "struct:Pose2d", [4, 4, 0]);
  put(FRONT, "struct:Pose3d", [4.4, 4, 1, 1, 0, 0, 0]);
  put(BACK, "struct:Pose3d", [12, 4, 1.5, 0, 0, 0, 1]);
  put(TARGETS, "struct:Pose3d[]", [8, 5, 1, 1, 0, 0, 0, 8, 3.5, 1.4, 1, 0, 0, 0]);
  log.append(log.entry("/Battery", "double"), 5_000_000, encodeValue("double", 12)!);
  return Buffer.from(log.bytes());
}

const option = async (page: Page, pane: Locator, source: string, item: string) => {
  await pane.getByRole("button", { name: `${source} options`, exact: true }).click();
  await page.getByRole("menu").locator("[role^=menuitem]").getByText(item, { exact: true }).click();
};
const add = async (page: Page, signal: string, onto: Locator) => {
  await page.getByLabel("Search signals").fill(signal);
  await page.getByRole("treeitem", { name: signal, exact: true }).first().dragTo(onto);
  await page.getByLabel("Search signals").fill("");
};
type View = HTMLCanvasElement & { mayhem3d: Inspectable };
const eye = (canvas: Locator) => canvas.evaluate((c) => (c as View).mayhem3d.cameras!().main.map((v) => Math.round(v * 100) / 100));
/** Where each camera's body is, to 0.1 m. */
const drawnCameras = (canvas: Locator) =>
  canvas.evaluate((c) =>
    Object.fromEntries(
      (c as View).mayhem3d
        .report()
        .others.filter((o) => o.name.startsWith("camera:"))
        .map((o) => [o.name.slice(7), [0, 1, 2].map((i) => Math.round(((o.min[i] + o.max[i]) / 2) * 10) / 10)]),
    ),
  );

test("cameras are drawn on both fields with what they see, and the 3D field looks through any of them with its own lens", async ({ page }) => {
  test.setTimeout(120_000);
  page.on("pageerror", (error) => {
    throw error;
  });
  await routeBundled(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByLabel("Open log file").setInputFiles({ name: "cameras.wpilog", mimeType: "application/octet-stream", buffer: camerasLog() });
  await page.getByLabel("Search signals").fill("Odometry/Robot");
  await page.getByRole("treeitem", { name: "/RealOutputs/Odometry/Robot", exact: true }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "New 3d field" }).click();
  await page.getByLabel("Search signals").fill("");
  let pane = page.getByRole("region", { name: "3D field", exact: true });
  await pane.getByRole("button", { name: "Maximize pane" }).click();
  await pane.getByRole("status", { name: "3D field notes" }).getByRole("button", { name: "Hide note" }).click();
  const canvas = pane.locator("canvas").first();
  for (const s of [FRONT, BACK, TARGETS]) await add(page, s, pane.getByLabel(/^3D field view/));
  await option(page, pane, "Vision/FrontCam", "Camera");
  await option(page, pane, "Vision/BackCam", "Camera");
  await option(page, pane, "Vision/Targets", "Vision target");

  // Both where the log has them, each with its frame, and sight lines from the camera above the targets.
  await expect.poll(() => drawnCameras(canvas)).toEqual({ [FRONT]: [4.4, 4, 1], [BACK]: [12, 4, 1.5] });
  await expect(pane.getByRole("button", { name: "Vision/Targets options" })).toHaveAttribute("title", /Attached to Vision\/BackCam/);
  await canvas.evaluate((c) => (c as View).mayhem3d.look([8, -3, 5], [8, 4, 1]));
  await page.waitForTimeout(400);
  await page.screenshot({ path: test.info().outputPath("cameras-3d.png") });

  // Robot camera: the first camera until another is picked. Neither it nor its frame is in its own picture.
  await pane.getByRole("button", { name: "Robot camera" }).click();
  await expect(canvas).toHaveAttribute("data-camera-sources", `${FRONT}:through,${BACK}:1`);
  expect(await eye(canvas)).toEqual([4.4, 4, 1]);
  expect(Object.keys(await drawnCameras(canvas))).toEqual([BACK]);
  await page.waitForTimeout(300);
  await page.screenshot({ path: test.info().outputPath("front-camera.png") });

  // Picked from its list, or the source's own menu; its targets are dots in its picture.
  await pane.getByLabel("Robot camera", { exact: true }).last().selectOption({ label: "Vision/BackCam" });
  await expect.poll(() => eye(canvas)).toEqual([12, 4, 1.5]);
  // Its lens: 100° across in 16:9 sees more than the default, and the target dots draw closer together.
  const default43 = await canvas.screenshot();
  await option(page, pane, "Vision/BackCam", "Field of view: 100° across");
  await option(page, pane, "Vision/BackCam", "Picture: 16:9");
  await page.waitForTimeout(400);
  expect((await canvas.screenshot()).equals(default43)).toBe(false);
  await page.screenshot({ path: test.info().outputPath("back-camera-wide.png") });
  await option(page, pane, "Vision/FrontCam", "Look through this camera");
  await expect.poll(() => eye(canvas)).toEqual([4.4, 4, 1]);

  // The same view in 2D: both cameras on the field.
  await pane.getByRole("button", { name: "Restore pane" }).click();
  await pane.getByRole("button", { name: /2D/ }).first().click();
  pane = page.getByRole("region", { name: "2D field", exact: true });
  await expect(pane.locator("canvas").first()).toHaveAttribute("aria-description", /Vision\/FrontCam \(camera\) at x 4\.40 m .*Vision\/BackCam \(camera\) at x 12\.00 m/);
  await pane.getByRole("button", { name: "Maximize pane" }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: test.info().outputPath("cameras-2d.png") });
});
