import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WPILogWriter } from "../src/studio/core/logwriter.ts";
import { desktop } from "./reviewBridge";
import { startFakeNT4 } from "../../scripts/fake-nt4.mjs";

// Orion camera recordings: the Orions connected to the robot are found through its NetworkTables, their
// recordings downloaded on the Logs page (converted to MP4 on the Orion first when needed), then shown in Studio
// beside the log they were recorded with, lined up by the robot clock.

test.use({ storageState: { cookies: [], origins: [] } });

const MATCH_VIDEO = join(import.meta.dirname, "../tests/fixtures/match-video.webm");
const REC = "20261203-140130_2026casj_qm42";
const pane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const videoTime = (page: Page, camera: string) => page.getByLabel(`${camera} camera video`).evaluate((v: HTMLVideoElement) => v.currentTime);

/** A robot log written from robot time 100 s to 160 s. */
function robotLog(path: string) {
  const w = new WPILogWriter("orion cameras test", 1 << 16);
  const volts = w.entry("/Robot/BatteryVoltage", "double");
  const pose = w.entry("/Robot/Speed", "double");
  for (let t = 100; t <= 160; t += 0.5) {
    w.double(volts, t * 1e6, 12.4 - (t - 100) * 0.005, false);
    w.double(pose, t * 1e6, Math.sin(t), false);
  }
  writeFileSync(path, Buffer.from(w.finish()));
}

/** What a fake Orion recorded: e.g. front (already an MP4) and back (still Motion JPEG until Orion converts it),
 * whose first frames were captured at robot time 110 s and 110.5 s. */
function orionRecording(dir: string, cameras = ["front", "back"], mp4 = ["front"]) {
  mkdirSync(join(dir, REC), { recursive: true });
  const files = cameras.map((camera) => {
    const base = `${REC}_${camera}`;
    copyFileSync(MATCH_VIDEO, join(dir, REC, `${base}.mp4`));
    writeFileSync(join(dir, REC, `${base}.frames.csv`), "frame_index,capture_mono_us,capture_server_us,synced,exposure_us,num_tags,file_offset\n0,5000000,110000000,1,100,0,0\n");
    writeFileSync(join(dir, REC, `${base}.json`), JSON.stringify({ camera }));
    return {
      camera,
      video: `${base}.mkv`,
      mp4: mp4.includes(camera) ? `${base}.mp4` : null,
      index: `${base}.frames.csv`,
      meta: `${base}.json`,
      frames: 900,
      width: 1600,
      height: 1200,
      complete: true,
      interrupted: false,
      startMonoUs: 5_000_000,
      startServerUs: 110_000_000 + (camera === "back" ? 500_000 : 0),
      startSynced: true,
      videoStartServerUs: 110_000_000 + (camera === "back" ? 500_000 : 0),
    };
  });
  return { id: REC, label: "", match: "2026casj_qm42", startedAt: null, durationS: 30, sizeBytes: 64 * 1024 * 1024, timeSynced: true, files };
}

test("Orion cameras: find the robot's Orions, download their recordings and watch every camera lined up with its log in Studio", async ({ page }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Two Orions on the robot (the NetworkTables clients orion-shooter and orion-intake) and one that's off.
  const robot = await startFakeNT4({ port: 0, orions: [{ name: "shooter", conn: "10.32.56.11:52114" }, { name: "intake", conn: "10.32.56.12:40022" }] });
  try {
    const repo = mkdtempSync(join(tmpdir(), "mayhem-orion-"));
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    const bridge = await desktop(page, repo, { bundled: "", bundledRequests: [], dataDir: mkdtempSync(join(tmpdir(), "mayhem-orion-data-")) });
    const orionDir = join(repo, "orion");
    bridge.orion.dir = orionDir;
    bridge.orion.byHost = { "10.32.56.11": [orionRecording(orionDir, ["front", "back"], ["front"])], "10.32.56.12": [orionRecording(orionDir, ["intake"], ["intake"])] };
    bridge.orion.offline = ["10.32.56.13"];
    await page.addInitScript((port) => localStorage.setItem("mayhem.robot.v1", JSON.stringify({ team: 3256, address: `localhost:${port}` })), robot.port);
    await page.goto("/");
    await page.getByRole("button", { name: "Logs", exact: true }).click();

    // Both Orions are found through the robot, each with its recording; nothing to type.
    const cameras = page.getByRole("region", { name: "Cameras" });
    await expect(cameras.getByRole("status")).toContainText("On the robot: intake (10.32.56.12), shooter (10.32.56.11)");
    const shooter = cameras.getByRole("group", { name: "Orion shooter" });
    const intake = cameras.getByRole("group", { name: "Orion intake" });
    await expect(shooter.getByText("2 cameras · 30 s · 64.0 MB")).toBeVisible();
    await expect(intake.getByText("1 camera · 30 s · 64.0 MB")).toBeVisible();

    // An Orion typed in that isn't on the network says so.
    await cameras.getByLabel("Other Orion addresses").fill("10.32.56.13");
    await cameras.getByRole("button", { name: "Add" }).click();
    await expect(cameras.getByRole("group", { name: "Orion 10.32.56.13" }).getByRole("alert")).toContainText("Can't reach Orion at 10.32.56.13:5800");

    // One button downloads from both; the back camera is converted to MP4 on its Orion first.
    await cameras.getByRole("button", { name: "Download all 2" }).click();
    await expect(cameras.getByLabel("2026casj_qm42 from shooter is on this computer")).toBeVisible();
    await expect(cameras.getByLabel("2026casj_qm42 from intake is on this computer")).toBeVisible();
    expect(bridge.orion.exports).toEqual([REC]);
    expect([...bridge.orion.downloads].sort()).toEqual([`intake/${REC}`, `shooter/${REC}`]);
    await expect(cameras.getByLabel("Camera recordings on this computer")).toContainText("shooter · 2 cameras");

    // The robot log from the same match, imported into the library and opened in Studio: all three cameras show
    // by themselves, placed by the robot clock.
    const logPath = join(repo, "qm42.wpilog");
    robotLog(logPath);
    bridge.picks.push(logPath);
    await page.getByRole("button", { name: "Import log" }).first().click();
    await page.getByRole("button", { name: "Open qm42.wpilog in Studio" }).click();
    const view = pane(page, "Cameras");
    await expect(view).toContainText("3 cameras · lined up by the robot clock");
    await expect(view.getByRole("figure", { name: "Camera front" })).toContainText("front · shooter");
    await expect(view.getByRole("figure", { name: "Camera intake" })).toContainText("intake");
    await expect(view.getByRole("figure", { name: "Camera back" })).toBeVisible();

    // At the log's start (robot time 100 s) the cameras weren't recording yet.
    await page.keyboard.press("Home");
    await expect(view.getByRole("figure", { name: "Camera front" })).toContainText("Not recording yet at this point in the log");
    // 20 s in (robot time 120 s): front is 10 s into its video, back 9.5 s.
    for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowRight");
    await expect.poll(() => videoTime(page, "front")).toBeCloseTo(10, 1);
    await expect.poll(() => videoTime(page, "back")).toBeCloseTo(9.5, 1);
    await expect(view.getByRole("figure", { name: "Camera front" })).not.toContainText("Not recording yet");

    // One camera fills the view, and back.
    await view.getByRole("button", { name: "Enlarge front" }).click();
    await expect(view.getByRole("figure")).toHaveCount(1);
    await view.getByRole("button", { name: "Show all cameras" }).click();
    await expect(view.getByRole("figure")).toHaveCount(3);

    // Deleted from this computer, an Orion's cameras leave the log.
    page.once("dialog", (d) => void d.accept());
    await page.getByRole("button", { name: "Logs", exact: true }).click();
    await page.getByRole("button", { name: "Delete 2026casj_qm42 from intake on this computer" }).click();
    await expect(page.getByLabel("2026casj_qm42 from intake is on this computer")).toHaveCount(0);
    await page.getByRole("button", { name: "Studio", exact: true }).click();
    await expect(pane(page, "Cameras")).toContainText("2 cameras · lined up by the robot clock");
    expect(errors).toEqual([]);
  } finally {
    await robot.close();
  }
});
