import { expect, test, type Page } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBundledFields } from "../../scripts/desktop-bridge.mjs";
import { desktop, fixtureRepo } from "./reviewBridge";

// The live sim on a robot with no toolchain here: the probe's session (probe.cpp MAYHEM_SESSION) is
// played by a tiny robot in the page that follows the same protocol. Steps change its controller;
// waits move it by the left stick and turn it by the right; the Shooter shoots while A is held and
// the robot is enabled, like the fixture's machines.json says. AdvantageScope's field model can't
// be downloaded here, so the 3D view says so and the test drives on the 2D field.

/** A tiny robot in the page that plays the probe's session protocol (see the first test). */
async function liveRobot(page: Page) {
  await page.addInitScript(() => {
    type Step = { kind: string; [k: string]: any };
    const robot = { time: 0, mode: "disabled", x: 3, y: 4, heading: 0, a: false, estop: false, axes: {} as Record<string, number>, stopped: false };
    const sent: Step[][] = [];
    const fetched: string[] = [];
    const assetRepos: unknown[] = [];
    (window as any).__liveAssetRepos = assetRepos;
    (window as any).__liveSent = sent;
    (window as any).__liveFetched = fetched;
    (window as any).__liveRobot = robot;
    const shooter = () => (robot.a && robot.mode !== "disabled" ? "SHOOTING" : "OFF");
    const state = (waits: unknown[] = []) => ({
      time: robot.time,
      mode: robot.mode,
      matchTime: -1,
      estop: robot.estop,
      states: { Shooter: shooter() },
      pose: { x: robot.x, y: robot.y, heading: robot.heading },
      ...(waits.length ? { waits } : {}),
    });
    const advance = (seconds: number) => {
      for (let t = 0; t < seconds - 1e-9; t += 0.02) {
        robot.time += 0.02;
        if (robot.mode === "disabled") continue;
        // Field-relative like the robot's drive: forward (stick -Y) is +x, left (stick -X) is +y.
        robot.x += -(robot.axes.leftY ?? 0) * 3 * 0.02;
        robot.y += -(robot.axes.leftX ?? 0) * 3 * 0.02;
        robot.heading += -(robot.axes.rightX ?? 0) * 2 * 0.02;
      }
    };
    const internals = (window as any).__TAURI_INTERNALS__;
    const invoke = internals.invoke;
    internals.invoke = async (cmd: string, args: any) => {
      if (cmd === "review_sim_prepare") return { dir: "/sim", cached: true };
      if (cmd === "ascope_assets") {
        assetRepos.push(args.repo);
        return [];
      }
      if (cmd === "ascope_fetch_field") {
        fetched.push(args.name);
        throw new Error("Could not download the field model (offline).");
      }
      if (cmd === "sim_session_start") {
        robot.stopped = false;
        (robot as any).started = true;
        return { id: "session-1", folder: "/sim/sessions/session-1", state: JSON.stringify(state()) };
      }
      if (cmd === "sim_session_running") return !!(robot as any).started && !robot.stopped;
      if (cmd === "sim_session_stop") {
        robot.stopped = true;
        return { log: "/sim/sessions/session-1/robot.wpilog", result: null };
      }
      if (cmd === "sim_session_send") {
        const steps: Step[] = JSON.parse(args.request).steps;
        sent.push(steps);
        const waits: unknown[] = [];
        for (const s of steps) {
          if (s.kind === "mode") robot.mode = s.mode;
          else if (s.kind === "axis") robot.axes[s.axis] = s.value;
          else if (s.kind === "button" && s.button === "A") robot.a = s.down;
          else if (s.kind === "estop") robot.estop = s.on;
          else if (s.kind === "wait") advance(s.seconds);
          else if (s.kind === "waitUntil") {
            const from = robot.time;
            for (let t = 0; t <= s.seconds && shooter() !== s.value; t += 0.02) advance(0.02);
            waits.push({ text: s.text, from, met: shooter() === s.value, time: robot.time, last: shooter() });
          }
        }
        return JSON.stringify(state(waits));
      }
      return invoke(cmd, args);
    };
  });
}

test("drives the robot code live: 3D by default, keyboard driving, robot modes, go to a state, controller buttons and match controls", async ({ page }) => {
  const repo = fixtureRepo();
  await desktop(page, repo);
  await liveRobot(page);
  await page.goto("/");
  await page.getByRole("navigation", { name: "Suite tools" }).getByRole("button", { name: "Simulation" }).click();
  await page.getByRole("button", { name: "Choose robot code folder" }).click();

  // Before it runs: what it does and Start.
  await expect(page.getByRole("heading", { name: "Drive the robot code live" })).toBeVisible();
  await page.getByRole("button", { name: "Start", exact: true }).click();

  // 3D first: the season's field model, fetched from AdvantageScope's assets when the computer
  // has none. Offline it says why and offers 2D.
  await expect(page.getByRole("group", { name: "View" }).getByRole("button", { name: "3D" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("region", { name: "Field in 3D" })).toContainText("Could not download the field model (offline).");
  expect(await page.evaluate(() => (window as any).__liveFetched)).toContain("Field3d_2026FRCFieldV2");
  // The team's robot model is looked for in the robot code itself (tools/sim/advantagescope).
  expect(await page.evaluate(() => (window as any).__liveAssetRepos)).toContain(repo);
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "2D" }).click();
  await expect(page.getByRole("img", { name: "Robot on the field" })).toBeVisible();
  const activity = page.getByRole("list", { name: "Activity" });
  await expect(activity).toContainText("Started on the blue alliance");
  await expect(page.getByRole("group", { name: "Shooter" }).getByRole("button", { name: "Go to Shooter Off" })).toHaveAttribute("aria-pressed", "true");

  // Teleop, then W held drives forward: the driver's left stick, sent while the key is down.
  await page.getByRole("group", { name: "Robot mode" }).getByRole("button", { name: "Teleop" }).click();
  await expect(page.getByRole("group", { name: "Robot mode" }).getByRole("button", { name: "Teleop" })).toHaveAttribute("aria-pressed", "true");
  const startX = await page.evaluate(() => (window as any).__liveRobot.x);
  await page.keyboard.down("w");
  await expect(page.getByRole("img", { name: "Left stick 0.0, 1.0" })).toBeVisible();
  await page.waitForTimeout(600);
  await page.keyboard.up("w");
  await expect(page.getByRole("img", { name: "Left stick 0.0, 0.0" })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__liveRobot.x)).toBeGreaterThan(startX + 0.5);
  const sent = await page.evaluate(() => (window as any).__liveSent.flat());
  expect(sent).toContainEqual({ kind: "axis", axis: "leftY", value: -1 });
  expect(sent).toContainEqual({ kind: "axis", axis: "leftY", value: 0 });

  // Go to a state: holds A (the machine's "A held (shoot)") and waits until it's there.
  await page.getByRole("button", { name: "Go to Shooter Shooting" }).click();
  await expect(activity).toContainText("Shooter is SHOOTING: yes");
  await expect(page.getByRole("button", { name: "Go to Shooter Shooting" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Release A" }).click();
  await expect(page.getByRole("button", { name: "Go to Shooter Off" })).toHaveAttribute("aria-pressed", "true");

  // Any controller button, by clicking: tapped, or held until released.
  const controls = page.getByRole("region", { name: "Live controls" });
  await controls.getByRole("button", { name: "Tap X", exact: true }).click();
  await expect(activity).toContainText("Tapped X");
  await controls.getByRole("group", { name: "Tap or hold" }).getByRole("button", { name: "Hold" }).click();
  await controls.getByRole("button", { name: "Hold B", exact: true }).click();
  await expect(controls.getByRole("button", { name: "Release B" }).first()).toBeVisible();
  await controls.getByRole("button", { name: "Release B" }).first().click();
  await expect(controls.getByRole("button", { name: "Hold B", exact: true })).toHaveAttribute("aria-pressed", "false");
  let steps = await page.evaluate(() => (window as any).__liveSent.flat());
  expect(steps).toContainEqual({ kind: "button", button: "X", down: true });
  expect(steps).toContainEqual({ kind: "button", button: "X", down: false });
  expect(steps).toContainEqual({ kind: "button", button: "B", down: true });

  // What the Driver Station and field say: match time and the e-stop.
  await controls.getByRole("button", { name: "Endgame" }).click();
  await controls.getByRole("button", { name: "E-stop", exact: true }).click();
  await expect(page.getByRole("toolbar", { name: "Robot" })).toContainText("E-stopped");
  await controls.getByRole("button", { name: "Clear e-stop" }).click();
  await expect(page.getByRole("toolbar", { name: "Robot" })).not.toContainText("E-stopped");
  steps = await page.evaluate(() => (window as any).__liveSent.flat());
  expect(steps).toContainEqual({ kind: "matchTime", seconds: 20 });
  expect(steps).toContainEqual({ kind: "estop", on: true });

  // Typing in a field isn't driving.
  await controls.getByRole("textbox", { name: "Game data" }).fill("wasd");
  await expect(page.getByRole("img", { name: "Left stick 0.0, 0.0" })).toBeVisible();

  // The controls fold away for a wider field, and come back.
  await controls.getByRole("button", { name: "Hide controls" }).click();
  await expect(controls).toBeHidden();
  await page.getByRole("button", { name: "Show controls" }).click();
  await expect(controls).toBeVisible();
  await page.getByRole("group", { name: "Robot mode" }).getByRole("button", { name: "Disabled" }).click();
  await expect(page.getByRole("group", { name: "Robot mode" }).getByRole("button", { name: "Disabled" })).toHaveAttribute("aria-pressed", "true");

  // Stop ends the program and keeps its log.
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByText("/sim/sessions/session-1/robot.wpilog")).toBeVisible();
  expect(await page.evaluate(() => (window as any).__liveRobot.stopped)).toBe(true);
});

test("the live 3D view shows the season field that ships with the app, without downloading it", async ({ page }) => {
  const repo = fixtureRepo();
  const bundledRequests: string[] = [];
  await desktop(page, repo, { bundled: writeBundledFields(mkdtempSync(join(tmpdir(), "live-bundled-"))), bundledRequests });
  await liveRobot(page);
  await page.goto("/");
  await page.getByRole("navigation", { name: "Suite tools" }).getByRole("button", { name: "Simulation" }).click();
  await page.getByRole("button", { name: "Choose robot code folder" }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  const view = page.getByRole("region", { name: "Field in 3D" });
  await expect(view).toBeVisible();
  await expect.poll(() => bundledRequests).toContain("/ascope/Field3d_2026FRCFieldV2/model.glb.gz");
  await expect(view.locator(".mx-live-3d-status")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__liveFetched)).toEqual([]);
  await page.screenshot({ path: test.info().outputPath("live-bundled-field.png") });
});

test("Watch in Studio opens Studio in a window of its own, streaming the running sim", async ({ page, context }) => {
  await desktop(page, fixtureRepo());
  await liveRobot(page);
  await page.goto("/");
  await page.getByRole("navigation", { name: "Suite tools" }).getByRole("button", { name: "Simulation" }).click();
  await page.getByRole("button", { name: "Choose robot code folder" }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByRole("list", { name: "Activity" })).toContainText("Started on the blue alliance");
  // The sim keeps running in this window (leaving the Simulation page would end it); Studio opens beside it.
  const opened = context.waitForEvent("page");
  await page.getByRole("button", { name: "Watch in Studio" }).click();
  const studio = await opened;
  const url = new URL(studio.url());
  expect(url.searchParams.get("page")).toBe("studio");
  expect(url.searchParams.get("sim")).toBe("1");
  expect(url.searchParams.get("window")).toBeTruthy();
  await expect(page.getByRole("heading", { name: "Simulation", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeEnabled();
});
