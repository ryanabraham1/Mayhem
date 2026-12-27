import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desktop } from "./reviewBridge";
import { orionTagCorners, ORION_SIM, startFakeNT4 } from "../../scripts/fake-nt4.mjs";

// Orion cameras live in Studio's Cameras view (views/CamerasView.tsx, core/orion.ts): with Orion's vision
// simulator, each camera's view drawn from the 3D field at its true pose and lens, the tags it detected outlined on
// it, and each camera's frustum in the 3D field; on a real robot, each camera's preview video from its Orion.

test.use({ storageState: { cookies: [], origins: [] } });
const pane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

async function connect(page: Page, port: number) {
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByRole("textbox", { name: "Robot address" }).fill(`localhost:${port}`);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByText(/^Streaming from 127\.0\.0\.1/)).toBeVisible();
}

async function addView(page: Page, name: string) {
  await page.getByRole("button", { name: "Add view" }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: new RegExp(`^${name}`) }).click();
}

test("Orion's simulator: each camera drawn from its pose and lens, with the tags it saw outlined where they are", async ({ page }) => {
  // CI draws WebGL on the CPU: a smaller window keeps two camera views from starving the page, and alongside the
  // rest of the suite two live 3D views still take a while.
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1100, height: 700 });
  const robot = await startFakeNT4({ port: 0, orionSim: true, hz: 10 });
  try {
    await page.goto("/");
    await connect(page, robot.port);
    await addView(page, "Cameras");
    const view = pane(page, "Cameras");
    // The Cameras view's code loads on first use; beside CPU-drawn WebGL on CI that can take a while.
    await expect(view).toContainText("Orion simulator · 2 cameras · drawn from each camera's pose", { timeout: 20_000 });

    const front = view.getByRole("figure", { name: "Camera front" });
    await expect(front).toHaveAttribute("data-tags", "26");
    await expect(front).toContainText("50 fps · 12 ms · tags 26");
    // Then disconnect: the recorded session stays with the same views.
    // (Events here and below: on CPU-drawn WebGL Playwright's wait for a button to hold still can outlast the test.)
    await page.getByRole("button", { name: "Disconnect", exact: true }).dispatchEvent("click");
    await expect(page.getByRole("button", { name: "Disconnect", exact: true })).toHaveCount(0);
    await expect(view).toContainText("Orion simulator · 2 cameras · drawn from each camera's pose");
    await expect(front).toHaveAttribute("data-tags", "26");
    await expect(front.getByRole("img", { name: "Tags seen: 26" })).toBeVisible();
    // The outline is where the simulator says tag 26's corners are (no distortion: the same pixels).
    const want = orionTagCorners();
    const points = await front.locator(".st-camera-overlay polygon").getAttribute("points");
    const got = points!.split(" ").map((p) => p.split(",").map(Number));
    got.forEach(([u, v], i) => {
      expect(u).toBeCloseTo(want[i][0], 1);
      expect(v).toBeCloseTo(want[i][1], 1);
    });
    // The overlay is drawn in the camera's own frame, 1280×800, over the view of the same shape.
    await expect(front.locator(".st-camera-overlay")).toHaveAttribute("viewBox", `0 0 ${ORION_SIM.info[0]} ${ORION_SIM.info[1]}`);
    const back = view.getByRole("figure", { name: "Camera back" });
    await expect(back.getByRole("img", { name: "No tags seen" })).toBeVisible();
    await expect(back).toContainText("no tags");
    // Each tile draws the field from its camera (a canvas of its own).
    await expect(front.locator("canvas")).toHaveCount(1);
    await expect(back.locator("canvas")).toHaveCount(1);

    await page.waitForTimeout(1500);
    await view.screenshot({ path: test.info().outputPath("orion-sim-cameras.png") });
    // Enlarge one camera, then back to both.
    await front.getByRole("button", { name: "Enlarge front" }).dispatchEvent("click");
    await expect(view.getByRole("figure")).toHaveCount(1);
    await view.getByRole("button", { name: "Show all cameras" }).dispatchEvent("click");
    await expect(view.getByRole("figure")).toHaveCount(2);
  } finally {
    await robot.close();
  }
});

test("the 3D field draws each Orion camera's frustum where it looks, green while it sees a tag", async ({ page }) => {
  const robot = await startFakeNT4({ port: 0, orionSim: true, hz: 10 });
  try {
    await page.goto("/");
    await connect(page, robot.port);
    await addView(page, "Field");
    await pane(page, "2D field").getByRole("group", { name: "Field view" }).getByRole("button", { name: "3D" }).click();
    const canvas = pane(page, "3D field").locator("canvas").first();
    await expect(canvas).toHaveAttribute("data-orion-cameras", "back:none,front:sees");
    // Nothing on the field moves while the log grows, so the field isn't drawn again (a frame of the season's field takes
    // seconds where WebGL runs on the CPU, and this was one after another, starving the page).
    await expect(canvas).toHaveAttribute("data-field", /Field3d/, { timeout: 60_000 });
    const frames = async () => Number(await canvas.getAttribute("data-frames"));
    const settled = async () => {
      const n = await frames();
      await page.waitForTimeout(1000);
      return (await frames()) - n;
    };
    await expect.poll(settled, { timeout: 60_000 }).toBe(0);
    const drawn = await frames();
    expect(drawn).toBeGreaterThan(0);
    const time = page.locator(".st-timeline");
    const before = await time.textContent();
    await expect.poll(() => time.textContent()).not.toBe(before);
    expect(await frames()).toBe(drawn);
    await page.getByRole("button", { name: "Disconnect", exact: true }).dispatchEvent("click");
    await expect(page.getByRole("button", { name: "Disconnect", exact: true })).toHaveCount(0);
    await page.waitForTimeout(1500);
    await pane(page, "3D field").screenshot({ path: test.info().outputPath("orion-sim-frustums.png") });
  } finally {
    await robot.close();
  }
});

test("a real robot, live: each Orion camera's preview video, from the Orions connected to the robot", async ({ page }) => {
  const robot = await startFakeNT4({ port: 0, orions: [{ name: "shooter", conn: "127.0.0.1:52114" }] });
  try {
    const repo = mkdtempSync(join(tmpdir(), "mayhem-orion-live-"));
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    const bridge = await desktop(page, repo);
    bridge.orion.cameras = [
      { id: "usb-front", config: { nickname: "front", enabled: true } },
      { id: "usb-back", config: { nickname: "back", enabled: true } },
      { id: "usb-spare", config: { nickname: "spare", enabled: false } },
    ];
    // Orion's MJPEG preview: a picture per camera.
    const asked: string[] = [];
    await page.route(/:5800\/api\/v1\/cameras\/[^/]+\/stream\.mjpg/, (route) => {
      const url = new URL(route.request().url());
      asked.push(`${url.hostname}${url.pathname}${url.search}`);
      const name = url.pathname.split("/")[4];
      return route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#334"/><text x="40" y="200" font-size="48" fill="#fff">${name}</text></svg>` });
    });
    await page.goto("/");
    await connect(page, robot.port);
    await addView(page, "Cameras");
    const view = pane(page, "Cameras");
    await expect(view).toContainText(new RegExp(`Live from 127\\.0\\.0\\.1:${robot.port} · 2 cameras`));
    for (const [name, id] of [
      ["front", "usb-front"],
      ["back", "usb-back"],
    ]) {
      const video = view.getByRole("figure", { name: `Camera ${name}` }).getByRole("img", { name: `${name} live video` });
      await expect(video).toBeVisible();
      await expect.poll(() => video.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
      expect(asked).toContain(`127.0.0.1/api/v1/cameras/${id}/stream.mjpg?overlay=1&scale=2&fps=15&quality=60`);
    }
    // A camera Orion has turned off isn't shown.
    await expect(view.getByRole("figure", { name: "Camera spare" })).toHaveCount(0);
    await view.screenshot({ path: test.info().outputPath("orion-live-video.png") });
  } finally {
    await robot.close();
  }
});
