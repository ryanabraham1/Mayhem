// The visual check: the live Simulation's 3D view with the real season fields (the ones the app ships),
// a real robot model (a welded copy of FRC_Pivotvator_2026's CAD, scripts/make-robot-fixture.mjs) and
// real logged poses (e2e/fixtures/*.json: Sim/* topics recorded from the robots' own sims, played back
// by a stand-in for the robot code's probe session). It fails when what is drawn is wrong: piece size
// and orientation, a scored coral not lined up on its branch, robot parts away from their logged poses,
// AprilTags away from WPILib's layout or not crisp, anything off the field. The pictures it takes are
// in test-results/sim-visual (CI keeps them with the browser report): look at them after any 3D change.
import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tagCells } from "../src/three/aprilTags.ts";
import type { SceneReport } from "../src/three/inspect.ts";
import { writeFakeAscopeAsset } from "../../scripts/desktop-bridge.mjs";
import { desktop, dialogPicks } from "./reviewBridge";

const here = dirname(fileURLToPath(import.meta.url));
const FIELDS = join(here, "../public/ascope");
const SHOTS = join(here, "../test-results/sim-visual");
const ROBOT = join(here, "fixtures/Robot_Pivotvator2025");

type V3 = [number, number, number];
interface Frame {
  t: number;
  RobotPose: number[];
  Components: number[];
  Coral: number[];
  Algae: number[];
  Fuel: number[];
  /** Sim/FlyingFuel (2026): Fuel in the air. */
  Flying?: number[];
}
const fixture = (name: string) => JSON.parse(readFileSync(join(here, "fixtures", name), "utf8")).frames as Frame[];

// The season fields ship with the app (pnpm build fetches them into public/ascope); CI builds first.
test.skip(!existsSync(join(FIELDS, "index.json")) && !process.env.CI, "needs the season field models (run pnpm build once)");
// One at a time, in one worker: each draws a whole field with software WebGL on CI, and two at once starve each other.
// Full resolution (see shot()) in software WebGL: the 2025 test draws about 60 pictures of the whole field.
test.describe.configure({ mode: "default", timeout: 900_000 });

// WPILib's quaternion is w, x, y, z.
const rotate = (q: number[], v: V3): V3 => {
  const [w, x, y, z] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (y * vz - z * vy),
    ty = 2 * (z * vx - x * vz),
    tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
};
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: V3) => Math.hypot(...a);
const poses = (v: number[]) => Array.from({ length: Math.floor(v.length / 7) }, (_, i) => ({ p: v.slice(i * 7, i * 7 + 3) as V3, q: v.slice(i * 7 + 3, i * 7 + 7) }));
const points = (v: number[]) => Array.from({ length: Math.floor(v.length / 3) }, (_, i) => v.slice(i * 3, i * 3 + 3) as V3);
const near = (a: V3, b: V3, tol: number) => len(sub(a, b)) <= tol;

/** A robot repo whose project is on `field`, with `robot`'s 3D model where robot code keeps it (tools/sim/advantagescope). */
function projectRepo(field: { name: string; width: number; height: number }, start: { x: number; y: number }, robot?: string) {
  const repo = mkdtempSync(join(tmpdir(), "mayhem-visual-"));
  const project = JSON.parse(readFileSync(join(here, "../../examples/suite/competition.mayhem.json"), "utf8"));
  project.field = field;
  project.robot.start = { ...project.robot.start, ...start };
  writeFileSync(join(repo, "robot.mayhem.json"), JSON.stringify(project, null, 2));
  mkdirSync(join(repo, "tools/mayhem"), { recursive: true });
  writeFileSync(join(repo, "tools/mayhem/machines.json"), JSON.stringify({ machines: [] }));
  if (robot) cpSync(robot, join(repo, "tools/sim/advantagescope", robot.split(/[\\/]/).pop()!), { recursive: true });
  const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("-c", "user.name=Test", "-c", "user.email=test@example.com", "add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "Robot code");
  return repo;
}

/**
 * The robot code's live session, played from a recording: every reply carries that moment's Sim/*
 * values. `window.__visualFrame` pins the frame shown (the test sets it), so each check is of a known moment.
 */
async function recordedRobot(page: Page, frames: Frame[]) {
  await page.addInitScript(
    (frames) => {
      const w = window as any;
      w.__visualFrame = 0;
      const values = () => {
        const f = frames[Math.max(0, Math.min(frames.length - 1, w.__visualFrame))];
        const v = (doubles: number[]) => ({ doubles });
        return {
          "/AdvantageKit/RealOutputs/Sim/RobotPose": v(f.RobotPose),
          "/AdvantageKit/RealOutputs/Sim/Components": v(f.Components),
          ...(f.Coral.length || frames.some((x) => x.Coral.length) ? { "/AdvantageKit/RealOutputs/Sim/Coral": v(f.Coral) } : {}),
          ...(frames.some((x) => x.Algae.length) ? { "/AdvantageKit/RealOutputs/Sim/Algae": v(f.Algae) } : {}),
          "/AdvantageKit/RealOutputs/Sim/Fuel": v(f.Fuel),
          ...(f.Flying ? { "/AdvantageKit/RealOutputs/Sim/FlyingFuel": v(f.Flying) } : {}),
        };
      };
      let time = 0;
      const state = () => {
        const f = frames[Math.max(0, Math.min(frames.length - 1, w.__visualFrame))];
        const [x, y, , qw, , , qz] = f.RobotPose;
        return { time, mode: "disabled", matchTime: -1, estop: false, states: {}, pose: { x, y, heading: 2 * Math.atan2(qz, qw) }, values: values() };
      };
      const internals = w.__TAURI_INTERNALS__;
      const invoke = internals.invoke;
      internals.invoke = async (cmd: string, args: any) => {
        if (cmd === "review_sim_prepare") return { dir: "/sim", cached: true };
        if (cmd === "ascope_fetch_field") throw new Error("The field should ship with the app (offline here).");
        if (cmd === "sim_session_start") return { id: "visual", folder: "/sim/sessions/visual", state: JSON.stringify(state()) };
        if (cmd === "sim_session_stop") return { log: "/sim/sessions/visual/robot.wpilog", result: null };
        if (cmd === "sim_session_send") {
          const steps = JSON.parse(args.request).steps;
          (w.__visualSent ??= []).push(...steps);
          for (const s of steps) if (s.kind === "wait") time += s.seconds;
          await new Promise((r) => setTimeout(r, 20));
          return JSON.stringify(state());
        }
        return invoke(cmd, args);
      };
    },
    frames,
  );
}

/**
 * Pauses the recorded sim (the test pins each frame it shows, so sim time doesn't matter): software
 * WebGL draws a field in seconds, the sim then reads as falling behind, and the view would step down
 * to fewer pixels (Live3D's quality steps), so the pictures would not be what a GPU shows. With a GPU
 * the view keeps up at full quality (checked on an RTX 3060: 1.0x, no "draws 3D too slowly").
 */
async function holdQuality(page: Page) {
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
}

/**
 * Opens the live sim. `decoy`: another version of the season's field installed on this computer (a
 * small generated model in an AdvantageScope-like folder); the view must still draw the field the
 * season names (WPILib's layout), which ships with the app.
 */
async function openLive(page: Page, repo: string, frames: Frame[], name: string, decoy?: string) {
  const bundledRequests: string[] = [];
  // Its own app data: another test's download of a fake field model must not stand in for the shipped one.
  const state = await desktop(page, repo, { bundled: FIELDS, bundledRequests, dataDir: mkdtempSync(join(tmpdir(), "mayhem-visual-")) });
  if (decoy) {
    const root = join(mkdtempSync(join(tmpdir(), "mayhem-visual-")), "autoAssets");
    writeFakeAscopeAsset(root, decoy);
    state.ascope.roots.push(root);
  }
  await recordedRobot(page, frames);
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.goto("/");
  dialogPicks.push(join(repo, "robot.mayhem.json"));
  await page.getByRole("button", { name: "Switch project" }).click();
  await page.getByRole("button", { name: "Open project file" }).click();
  await expect(page.getByRole("button", { name: "Switch project" })).toContainText(name);
  await page.keyboard.press("Escape");
  await page.getByRole("navigation", { name: "Suite tools" }).getByRole("button", { name: "Simulation" }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await holdQuality(page);
  const view = page.getByRole("region", { name: "Field in 3D" });
  await expect(view).toBeVisible();
  await expect(view.locator(".mx-live-3d-status")).toHaveCount(0, { timeout: 180_000 });
  return view;
}

const report = (page: Page) => page.evaluate(() => (document.querySelector(".mx-live-3d canvas") as any).mayhem3d.report()) as Promise<SceneReport>;
/** Shows frame `i` and waits until the view has drawn it (its robot where the frame has it). */
async function showFrame(page: Page, frames: Frame[], i: number) {
  await page.evaluate((i) => ((window as any).__visualFrame = i), i);
  const f = frames[i];
  const [x, y] = f.RobotPose;
  // Drawn: the robot where the frame has it, and every one of its pieces.
  const want: [string, V3[]][] = [
    ["coral", poses(f.Coral).map((c) => c.p)],
    ["algae", points(f.Algae)],
    ["fuel", points([...f.Fuel, ...(f.Flying ?? [])])],
  ];
  await expect
    .poll(
      async () => {
        const r = await report(page);
        if (!r.robot || Math.hypot(r.robot.origin[0] - x, r.robot.origin[1] - y) > 0.005) return false;
        return want.every(([kind, list]) => !r.pieces[kind] || (r.pieces[kind].length === list.length && list.every((p, k) => len(sub(r.pieces[kind][k].center, p)) < 0.005)));
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  return report(page);
}
async function look(page: Page, eye: V3, at: V3) {
  // Read and aim in one browser task. An unrelated draw between the two would
  // make the previous camera pass this check. A still scene may draw only once.
  const before = await page.evaluate(([eye, at]) => {
    const view = (document.querySelector(".mx-live-3d canvas") as any).mayhem3d;
    const frames = view.report().frames;
    view.look(eye, at);
    return frames;
  }, [eye, at]);
  await expect.poll(async () => (await report(page)).frames, { timeout: 10_000 }).toBeGreaterThan(before);
}
async function shot(page: Page, name: string) {
  // Drawn at full quality: at least one pixel per screen pixel. Below that (the view's quality steps when the
  // sim falls behind) bolts, rivets and edges turn to speckle that crawls as the camera moves, and tags blur.
  const [drawn, css] = await page.locator(".mx-live-3d canvas").first().evaluate((c: HTMLCanvasElement) => [c.width, c.clientWidth]);
  expect(drawn, `${name}: the 3D view draws every screen pixel (${drawn} for ${css})`).toBeGreaterThanOrEqual(css);
  await expect(page.locator(".mx-live-3d-slow"), `${name}: no "draws 3D too slowly" banner`).toHaveCount(0);
  // WebGL submits work before the browser presents the canvas to screenshots.
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  mkdirSync(SHOTS, { recursive: true });
  const path = join(SHOTS, `${name}.png`);
  await page.getByRole("region", { name: "Field in 3D" }).screenshot({ path });
  await test.info().attach(name, { path, contentType: "image/png" });
  return path;
}

/** The checks every frame must pass: the drawn pieces are the logged ones, at the right size and turn; the robot's parts are at their logged poses; nothing off the field. */
function checkFrame(r: SceneReport, f: Frame, field: { length: number; width: number }, kinds: { coral?: boolean; algae?: boolean; fuel?: number }) {
  if (kinds.coral) {
    const logged = poses(f.Coral);
    expect(r.pieces.coral, "one coral drawn per logged coral").toHaveLength(logged.length);
    logged.forEach((c, i) => {
      const d = r.pieces.coral[i];
      // The real coral: 11 7/8 in long, 4.5 in across, centred on its pose with its tube along the pose's x.
      expect(d.size[0]).toBeCloseTo(11.875 * 0.0254, 3);
      expect(d.size[1]).toBeCloseTo(4.5 * 0.0254, 3);
      expect(d.size[2]).toBeCloseTo(4.5 * 0.0254, 3);
      expect(len(sub(d.center, c.p)), `coral ${i} centred on its pose`).toBeLessThan(0.005);
      expect(dot(d.axis, rotate(c.q, [1, 0, 0])), `coral ${i} along its pose's x`).toBeGreaterThan(0.999);
    });
    expect(r.staged.coral, "the field's own static coral are hidden while the sim logs every coral").toBe(false);
  }
  if (kinds.algae) {
    const logged = points(f.Algae);
    expect(r.pieces.algae).toHaveLength(logged.length);
    logged.forEach((a, i) => {
      expect(r.pieces.algae[i].size[0]).toBeCloseTo(0.406, 2);
      expect(len(sub(r.pieces.algae[i].center, a))).toBeLessThan(0.005);
    });
    expect(r.staged.algae).toBe(false);
  }
  if (kinds.fuel !== undefined) {
    const logged = points([...f.Fuel, ...(f.Flying ?? [])]);
    expect(r.pieces.fuel).toHaveLength(logged.length);
    logged.forEach((p, i) => {
      expect(r.pieces.fuel[i].size[0]).toBeCloseTo(kinds.fuel!, 2);
      expect(len(sub(r.pieces.fuel[i].center, p))).toBeLessThan(0.005);
    });
  }
  // The robot and its parts where the log has them: each part's joint at robot pose ∘ component pose.
  const robot = poses(f.RobotPose)[0];
  expect(len(sub(r.robot!.origin, robot.p))).toBeLessThan(0.002);
  poses(f.Components).forEach((c, i) => {
    if (!r.robot!.components[i]) return;
    const joint = add(robot.p, rotate(robot.q, c.p));
    expect(len(sub(r.robot!.components[i].joint, joint)), `robot part ${i} at its logged pose`).toBeLessThan(0.002);
  });
  // Nothing off the field: the robot and every piece over the carpet, nothing stray in the scene.
  const inField = (p: V3, m = 0.05) => p[0] > -m && p[0] < field.length + m && p[1] > -m && p[1] < field.width + m && p[2] > -0.02;
  expect(inField(r.robot!.box.min, 0.2) && inField(r.robot!.box.max, 0.2), `robot inside the field: ${JSON.stringify(r.robot!.box)}`).toBe(true);
  for (const [kind, list] of Object.entries(r.pieces)) for (const p of list) expect(inField(p.center), `${kind} at ${p.center} is on the field`).toBe(true);
  expect(r.others, "no meshes besides the field, the robot and the pieces").toEqual([]);
  // The field model itself: centred on the field (its driver stations and walls stand around it), not shifted or flung off.
  expect(Math.abs((r.field!.min[0] + r.field!.max[0]) / 2 - field.length / 2), `field model centred along x: ${JSON.stringify(r.field)}`).toBeLessThan(0.3);
  expect(Math.abs((r.field!.min[1] + r.field!.max[1]) / 2 - field.width / 2), `field model centred along y: ${JSON.stringify(r.field)}`).toBeLessThan(0.3);
  expect(r.field!.max[0] - r.field!.min[0]).toBeLessThan(field.length + 7);
  expect(r.field!.max[1] - r.field!.min[1]).toBeLessThan(field.width + 3);
}

/** REEFSCAPE's blue reef branches (lib-cpp/include/mayhem/games/reefscape2025.hpp): each branch's pipes as segments. */
function branches() {
  const IN = 0.0254;
  const center: V3 = [4.4893, 4.0259, 0];
  const out: { name: string; a: V3; b: V3 }[] = [];
  const pipes = [
    ["L2", [0.537, 0.625], [0.776, 0.795]],
    ["L3", [0.537, 1.03], [0.776, 1.2]],
    ["L4", [0.78, 1.58], [0.78, 1.83]],
  ] as const;
  for (const deg of [180, 240, 300, 0, 60, 120]) {
    const n: V3 = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180), 0];
    const side: V3 = [-n[1], n[0], 0];
    for (const s of [-1, 1])
      for (const [name, [r0, z0], [r1, z1]] of pipes) {
        const at = (r: number, z: number): V3 => [center[0] + n[0] * r + side[0] * s * 6.469 * IN, center[1] + n[1] * r + side[1] * s * 6.469 * IN, z];
        out.push({ name: `${name} ${deg}° ${s}`, a: at(r0, z0), b: at(r1, z1) });
      }
  }
  return out;
}
/** Distance from a point to a segment, and how far along it (0-1). */
function toSegment(p: V3, a: V3, b: V3) {
  const ab = sub(b, a);
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / dot(ab, ab)));
  return { d: len(sub(p, add(a, [ab[0] * t, ab[1] * t, ab[2] * t]))), t };
}

/** Pixels of a screenshot (decoded by the page): luminance 0-1 at x, y. */
async function luminance(page: Page, path: string) {
  const { width, data } = await page.evaluate(async (b64) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
    c.drawImage(bitmap, 0, 0);
    const px = c.getImageData(0, 0, bitmap.width, bitmap.height).data;
    const lum: number[] = [];
    for (let i = 0; i < px.length; i += 4) lum.push((0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 255);
    return { width: bitmap.width, data: lum };
  }, readFileSync(path).toString("base64"));
  return { at: (x: number, y: number) => data[Math.round(y) * width + Math.round(x)] };
}

/** Where field point `p` is drawn on the canvas (CSS pixels from its top left), seen from `eye` looking at `at` (the view's 45° camera). */
function project(p: V3, eye: V3, at: V3, w: number, h: number): [number, number] {
  const unit = (a: V3): V3 => {
    const l = len(a);
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const forward = unit(sub(at, eye));
  const right = unit(cross(forward, [0, 0, 1]));
  const up = cross(right, forward);
  const d = sub(p, eye);
  const t = Math.tan((22.5 * Math.PI) / 180);
  return [((dot(d, right) / (dot(d, forward) * t * (w / h)) + 1) / 2) * w, ((1 - dot(d, up) / (dot(d, forward) * t)) / 2) * h];
}

/**
 * A flat, dark face seen from across the field is one even colour: no speckle (pixels of another surface
 * showing through where two surfaces fight over depth, or sub-pixel parts crawling), the same after two
 * slight camera moves. `corners`: a patch of the face (field metres) with nothing on it; `surface`: what a
 * pick through its middle must hit first. Fails on more than 1% stray pixels in any of the three pictures.
 */
async function flatFace(page: Page, name: string, eye: V3, at: V3, corners: V3[], surface: RegExp) {
  const canvas = page.locator(".mx-live-3d canvas").first();
  const region = await page.getByRole("region", { name: "Field in 3D" }).boundingBox();
  const c = (await canvas.boundingBox())!;
  const strays: number[] = [];
  for (const [k, nudge] of ([[0, 0, 0], [0.012, -0.009, 0.006], [-0.008, 0.011, -0.004]] as V3[]).entries()) {
    const from = add(eye, nudge);
    await look(page, from, at);
    const path = await shot(page, k ? `${name}-moved-${k}` : name);
    const img = await luminance(page, path);
    const px = corners.map((p) => project(p, from, at, c.width, c.height));
    const middle = px.reduce((m, q) => [m[0] + q[0] / px.length, m[1] + q[1] / px.length], [0, 0]);
    const hit = (await page.evaluate(([x, y]) => (document.querySelector(".mx-live-3d canvas") as any).mayhem3d.pick(x, y), middle))[0];
    expect(hit?.path, `${name}: the patch is the face (${JSON.stringify(hit)})`).toMatch(surface);
    // Every pixel inside the patch (shrunk a pixel from its edges), against the patch's median.
    const [x0, x1] = [Math.min(...px.map((q) => q[0])) + 1, Math.max(...px.map((q) => q[0])) - 1];
    const [y0, y1] = [Math.min(...px.map((q) => q[1])) + 1, Math.max(...px.map((q) => q[1])) - 1];
    const values: number[] = [];
    for (let y = Math.ceil(y0); y <= y1; y++) for (let x = Math.ceil(x0); x <= x1; x++) values.push(img.at(c.x - region!.x + x, c.y - region!.y + y));
    expect(values.length, `${name}: the patch covers enough pixels`).toBeGreaterThan(400);
    const median = [...values].sort((p, q) => p - q)[values.length >> 1];
    expect(median, `${name}: the face is dark`).toBeLessThan(0.35);
    strays.push(values.filter((v) => Math.abs(v - median) > 0.08).length / values.length);
  }
  console.log(`${name}: stray pixels ${strays.map((s) => (s * 100).toFixed(2) + "%").join(", ")}`);
  for (const s of strays) expect(s, `${name}: stray pixels on a flat face (speckle), in each of three slightly moved pictures`).toBeLessThan(0.01);
}

/**
 * Finds a tag's 10x10 grid (white margin, black border, data) in a picture near (cx, cy) with cells
 * about `cell0` pixels: the place and size whose cell centres match the pattern best. Returns it
 * with the picture's dark and light levels and the threshold between them.
 */
function fitTag(img: { at: (x: number, y: number) => number }, cells: boolean[][], cx: number, cy: number, cell0: number) {
  const samples: number[] = [];
  for (let y = -5; y <= 5; y += 0.5) for (let x = -5; x <= 5; x += 0.5) samples.push(img.at(cx + x * cell0, cy + y * cell0));
  samples.sort((p, q) => p - q);
  const dark = samples[Math.floor(samples.length * 0.05)],
    light = samples[Math.floor(samples.length * 0.95)],
    mid = (dark + light) / 2;
  const score = (x0: number, y0: number, s: number) => {
    let n = 0;
    // Nine points in each cell (its middle and 0.35 cell out each way), so only the true size and place match them all.
    for (let r = 0; r < 10; r++)
      for (let c = 0; c < 10; c++)
        for (const u of [-0.35, 0, 0.35]) for (const w of [-0.35, 0, 0.35]) if (img.at(x0 + (c - 4.5 + u) * s, y0 + (r - 4.5 + w) * s) > mid === cells[r][c]) n++;
    return n;
  };
  let best = { n: -1, x: cx, y: cy, s: cell0 };
  for (let s = cell0 * 0.85; s <= cell0 * 1.15; s += cell0 * 0.02)
    for (let dx = -1.5 * s; dx <= 1.5 * s; dx += 2)
      for (let dy = -1.5 * s; dy <= 1.5 * s; dy += 2) {
        const n = score(cx + dx, cy + dy, s);
        if (n > best.n) best = { n, x: cx + dx, y: cy + dy, s };
      }
  return { dark, light, mid, cell: best.s, centre: (r: number, c: number): [number, number] => [best.x + (c - 4.5) * best.s, best.y + (r - 4.5) * best.s] };
}

/**
 * Looks at tag `id` face on from 0.55 m (along `normal`, its face's way out) and checks the picture:
 * its 10x10 cells are tag36h11 #id's, at the real size (6.5 in black square), clean square cells (no
 * jagged, smeared or grey ones), and the same after the camera moves away and back.
 */
async function tagPicture(page: Page, name: string, id: number, centre: V3, normal: V3) {
  const from = (d: number, nudge: V3 = [0, 0, 0]): V3 => add(add(centre, [normal[0] * d, normal[1] * d, normal[2] * d]), nudge);
  await look(page, from(0.55), centre);
  const first = await shot(page, name);
  await look(page, from(0.55, [0.02, 0.02, 0.01]), centre);
  await look(page, from(0.55), centre);
  const again = await shot(page, `${name}-again`);
  const a = await luminance(page, first),
    b = await luminance(page, again);
  const box = await page.getByRole("region", { name: "Field in 3D" }).boundingBox();
  const canvas = await page.locator(".mx-live-3d canvas").first().boundingBox();
  // The camera: 45° vertical field of view, 0.55 m from the tag: a 6.5 in black square is 8 cells.
  const cell0 = (6.5 * 0.0254 * (canvas!.height / (2 * 0.55 * Math.tan((22.5 * Math.PI) / 180)))) / 8;
  const cells = tagCells("36h11", id);
  const fit = fitTag(a, cells, canvas!.x - box!.x + canvas!.width / 2, canvas!.y - box!.y + canvas!.height / 2, cell0);
  let wrong = 0,
    blurred = 0,
    changed = 0;
  for (let row = 0; row < 10; row++)
    for (let col = 0; col < 10; col++) {
      const [x, y] = fit.centre(row, col);
      const l = a.at(x, y);
      if (l > fit.mid !== cells[row][col]) wrong++;
      if (Math.abs(l - fit.mid) < (fit.light - fit.dark) / 4) blurred++;
      if (Math.abs(l - b.at(x, y)) > 0.06) changed++;
      // A quarter cell from its centre each way, a cell is still its own colour: clean square cells, no jagged or smeared edges.
      if (row > 0 && row < 9 && col > 0 && col < 9)
        for (const [dx, dy] of [[-0.25, -0.25], [0.25, -0.25], [-0.25, 0.25], [0.25, 0.25]]) if (a.at(x + dx * fit.cell, y + dy * fit.cell) > fit.mid !== cells[row][col]) wrong++;
    }
  expect(fit.cell / cell0, `tag ${id} is its real size (6.5 in black square)`).toBeCloseTo(1, 1);
  expect(wrong, `tag ${id}'s cells are tag36h11 #${id}'s, clean to their edges`).toBe(0);
  expect(blurred, `tag ${id}: no grey, smeared cells`).toBe(0);
  expect(changed, `tag ${id} looks the same frame after frame`).toBe(0);
}

test("2025 REEFSCAPE: Pivotvator's live sim draws every coral and algae where its physics has them, its arm on its logged poses, and crisp AprilTags", async ({ page }) => {
  const frames = fixture("pivotvator-abba.json");
  const field = { length: 17.548, width: 8.052 };
  const repo = projectRepo({ name: "2025 REEFSCAPE", width: field.length, height: field.width }, { x: frames[0].RobotPose[0], y: frames[0].RobotPose[1] }, ROBOT);
  // AdvantageScope keeps 2025's AndyMark field too, listed before the welded one: the view must still draw WPILib's welded field.
  await openLive(page, repo, frames, "Competition", "Field3d_2025FRCFieldAndyMarkV3");

  // The sim ticks every few milliseconds; while nothing on the field moves, the large field is not drawn again
  // (on a machine without a GPU each draw takes seconds, and the page would do nothing else).
  await showFrame(page, frames, 0);
  const sent = () => page.evaluate(() => ((window as any).__visualSent ?? []).length as number);
  // openLive paused the sim (holdQuality); it runs only for these few seconds. The view may step down a
  // little meanwhile: the first steps lower the frame rate, not the pixels.
  const paused = await sent();
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  // Resuming draws once more, and after a slow draw the view lets the sim tick before drawing again
  // (software WebGL takes seconds over a draw on CI): time the still field once the sim is ticking and
  // the view has gone quiet. A view that drew on every tick would never go quiet.
  await expect.poll(sent, { timeout: 60_000 }).toBeGreaterThan(paused + 2);
  let seen = -1;
  const quiet = async () => {
    const drawn = (await report(page)).frames;
    const still = drawn === seen;
    seen = drawn;
    return still;
  };
  await expect.poll(quiet, { message: "the view stops drawing while nothing moves", intervals: [500], timeout: 60_000 }).toBe(true);
  const [before, ticked] = [await report(page), await sent()];
  await page.waitForTimeout(1500);
  expect(await sent(), "the sim kept ticking").toBeGreaterThanOrEqual(ticked + 5);
  // One more draw at most (the camera settling), besides one for each quality step the view took (a slow
  // sim steps it down); before, it drew again on every tick.
  const after = await report(page);
  const stepped = after.quality!.changes - before.quality!.changes;
  expect(after.frames - before.frames - stepped, "redraws while nothing moves").toBeLessThanOrEqual(1);
  await holdQuality(page);

  // Every frame of the run: pieces, robot parts, nothing off the field (and the view keeps up).
  for (let i = 0; i < frames.length; i += 8) checkFrame(await showFrame(page, frames, i), frames[i], field, { coral: true, algae: true });

  // The start: the staged "lollipops" (a coral standing on end, an algae on top) and the preload in the end effector.
  let r = await showFrame(page, frames, 0);
  checkFrame(r, frames[0], field, { coral: true, algae: true });
  const standing = r.pieces.coral.filter((c) => Math.abs(c.axis[2]) > 0.99 && c.center[2] < 0.2);
  expect(standing.length, "staged coral stand on end").toBeGreaterThanOrEqual(3);
  for (const c of standing) expect(r.pieces.algae.some((a) => near(a.center, [c.center[0], c.center[1], a.center[2]], 0.03) && a.center[2] > c.center[2] + 0.3), "an algae on each staged coral").toBe(true);
  await look(page, [1.2 + 1.6, 4.03 - 1.4, 1.1], [1.22, 4.03, 0.3]);
  await shot(page, "2025-staged-lollipops");
  await look(page, [frames[0].RobotPose[0] - 1.6, frames[0].RobotPose[1] - 1.4, 1.3], [frames[0].RobotPose[0], frames[0].RobotPose[1], 0.3]);
  await shot(page, "2025-robot-preload");

  // Carrying a coral: it moves with the end effector, turned as the sim has it.
  const carrying = frames.findIndex((f, i) => i > 0 && poses(f.Coral).some((c) => c.p[2] > 1.0 && c.p[2] < 1.4 && poses(frames[i - 1].Coral).some((d) => near(d.p, c.p, 0.3) && !near(d.p, c.p, 0.01))));
  expect(carrying).toBeGreaterThan(0);
  r = await showFrame(page, frames, carrying);
  checkFrame(r, frames[carrying], field, { coral: true, algae: true });
  const [cx, cy] = frames[carrying].RobotPose;
  await look(page, [cx - 1.2, cy - 1.8, 1.8], [cx + 0.3, cy, 1.0]);
  await shot(page, "2025-carrying-coral");

  // Scoring, as a sequence from one fixed camera: the coral leaves the end effector and goes onto the branch.
  const onReef = (f: Frame) => poses(f.Coral).filter((c) => c.p[2] > 0.6 && Math.hypot(c.p[0] - 4.4893, c.p[1] - 4.0259) < 1.3 && !near(c.p, add(poses(f.RobotPose)[0].p, [0, 0, c.p[2]]), 0.9)).length;
  const scoredAt = frames.findIndex((f) => onReef(f) > 0);
  expect(scoredAt, "a coral gets onto the reef").toBeGreaterThan(0);
  for (const [k, i] of [scoredAt - 6, scoredAt - 3, scoredAt, scoredAt + 3, scoredAt + 8].entries()) {
    const at = Math.max(0, Math.min(frames.length - 1, i));
    checkFrame(await showFrame(page, frames, at), frames[at], field, { coral: true, algae: true });
    await look(page, [2.2, 2.9, 2.3], [3.72, 4.1, 1.45]);
    await shot(page, `2025-scoring-${k + 1}`);
  }

  // The end: four coral scored, each with its bore on a branch (L4 posts standing, L3 pipes at 35°).
  const last = frames.length - 1;
  r = await showFrame(page, frames, last);
  checkFrame(r, frames[last], field, { coral: true, algae: true });
  const all = branches();
  const scored = r.pieces.coral.filter((c) => c.center[2] > 0.6);
  expect(scored.length, "coral on branches at the end").toBeGreaterThanOrEqual(4);
  for (const c of scored) {
    const best = all.map((b) => ({ b, ...toSegment(c.center, b.a, b.b) })).sort((x, y) => x.d - y.d)[0];
    const dir = sub(best.b.b, best.b.a);
    // The pipe runs through the bore: the coral's axis along the pipe, its centre within the bore's play of the pipe's line.
    expect(Math.abs(dot(c.axis, dir)) / len(dir), `coral at ${c.center} lined up with ${best.b.name}`).toBeGreaterThan(0.98);
    expect(best.d, `coral at ${c.center} on ${best.b.name}`).toBeLessThan(0.035);
  }
  expect(scored.some((c) => Math.abs(c.axis[2]) > 0.99), "a coral on an L4 post").toBe(true);
  expect(scored.some((c) => Math.abs(Math.asin(Math.abs(c.axis[2])) * (180 / Math.PI) - 35) < 3), "a coral on an L3 pipe, 35° up").toBe(true);
  await look(page, [3.71 - 1.5, 4.03 - 0.9, 2.2], [3.75, 4.03, 1.4]);
  await shot(page, "2025-scored-L4-L3");
  await look(page, [3.71 - 1.6, 4.03, 1.3], [3.75, 4.03, 1.3]);
  await shot(page, "2025-scored-side");

  // The field: every AprilTag modelled where WPILib's 2025 layout has it (so the field is not turned or mirrored).
  const WELDED_2025: Record<number, V3> = {
    1: [16.6972, 0.6553, 1.4859], 2: [16.6972, 7.3965, 1.4859], 3: [11.5608, 8.0556, 1.3017], 4: [9.2761, 6.1377, 1.8679], 5: [9.2761, 1.9149, 1.8679],
    6: [13.4744, 3.3063, 0.3081], 7: [13.8905, 4.0259, 0.3081], 8: [13.4744, 4.7455, 0.3081], 9: [12.6434, 4.7455, 0.3081], 10: [12.2273, 4.0259, 0.3081],
    11: [12.6434, 3.3063, 0.3081], 12: [0.8512, 0.6553, 1.4859], 13: [0.8512, 7.3965, 1.4859], 14: [8.2723, 6.1377, 1.8679], 15: [8.2723, 1.9149, 1.8679],
    16: [5.9875, -0.0038, 1.3017], 17: [4.0739, 3.3063, 0.3081], 18: [3.6576, 4.0259, 0.3081], 19: [4.0739, 4.7455, 0.3081], 20: [4.9047, 4.7455, 0.3081],
    21: [5.321, 4.0259, 0.3081], 22: [4.9047, 3.3063, 0.3081],
  };
  // Measured on the model's geometry (each tag sheet's outer face), not on pixels: the shipped welded field has
  // every tag within 3.1 mm of WPILib's (AdvantageScope's AndyMark field: up to 3.2 cm). Each FE-00083 is a plate printed on both sides: its back
  // print, 7 mm behind, faces into the structure.
  for (const [id, at] of Object.entries(WELDED_2025)) {
    const spots = r.tagSpots.filter((s) => s.id === Number(id));
    expect(spots.length, `tag ${id} is modelled`).toBeGreaterThan(0);
    expect(Math.min(...spots.map((s) => len(sub(s.center, at)))), `tag ${id}'s face on WPILib's ${at}`).toBeLessThan(0.005);
    for (const s of spots) expect(len(sub(s.center, at)), `tag ${id}'s plate at WPILib's ${at}`).toBeLessThan(0.012);
  }

  // Tag 18 face on, close: its 6x6 data cells are tag36h11 #18's, each a clean square, the same frame after frame.
  const tag: V3 = [3.6576, 4.0259, 0.3081];
  await showFrame(page, frames, 0); // the robot away at its start, not in front of the tag
  await tagPicture(page, "2025-apriltag-18", 18, tag, [-1, 0, 0]);
  // A slanted one too (the blue coral station's, 54° to the field's axes), where a grid can't line up with its cells.
  const station = (await report(page)).tags.find((t) => t.id === 12 && dot(t.normal, sub([field.length / 2, field.width / 2, t.center[2]], t.center)) > 0)!;
  expect(len(sub(station.center, [0.8512, 0.6553, 1.4859])), "tag 12's print on WPILib's tag 12").toBeLessThan(0.012);
  await tagPicture(page, "2025-apriltag-12", 12, station.center, station.normal);
  await look(page, [tag[0] - 1.6, tag[1] + 1.2, 0.9], tag);
  await shot(page, "2025-apriltag-18-angle");
  await look(page, [-0.5, 4.03, 3.2], [6, 4.03, 0]);
  await shot(page, "2025-field-from-blue-wall");
  // The reef base's dark face beside tag 18, from the blue wall (5 m): no speckle.
  const reefFace: V3[] = [[3.66, 4.2, 0.12], [3.66, 4.4, 0.12], [3.66, 4.4, 0.4], [3.66, 4.2, 0.4]];
  await flatFace(page, "2025-speckle-reef-base", [-0.5, 4.03, 3.2], [6, 4.03, 0], reefFace, /^Mesh: field \/ mat_\d+/);
  // The blue coral stations (tags 12 and 13): chute, wall and floor where the field has them.
  await look(page, [2.9, 1.9, 1.7], [0.6, 0.55, 0.7]);
  await shot(page, "2025-coral-station-right");
  await look(page, [2.9, 6.15, 1.7], [0.6, 7.5, 0.7]);
  await shot(page, "2025-coral-station-left");
});

test("2026 REBUILT: the live sim draws every Fuel where the robot code's sim has it, the field's tags by their IDs", async ({ page }) => {
  const frames = fixture("offseason-2026.json");
  const field = { length: 16.541, width: 8.0692 };
  const repo = projectRepo({ name: "2026 REBUILT", width: field.length, height: field.width }, { x: frames[0].RobotPose[0], y: frames[0].RobotPose[1] });
  await openLive(page, repo, frames, "Competition");
  for (let i = 0; i < frames.length; i += Math.max(1, Math.floor(frames.length / 8))) checkFrame(await showFrame(page, frames, i), frames[i], field, { fuel: 0.15 });
  const r = await showFrame(page, frames, frames.length - 1);
  checkFrame(r, frames[frames.length - 1], field, { fuel: 0.15 });
  // The 2026 model has tag plates but no tags: the config's 32 are drawn, each by its ID, the same every frame.
  const ids = r.tags.map((t) => t.id).sort((x, y) => x! - y!);
  expect(ids).toEqual(Array.from({ length: 32 }, (_, i) => i + 1));
  const again = await report(page);
  expect(again.tags).toEqual(r.tags);
  const [x, y] = frames[frames.length - 1].RobotPose;
  await look(page, [x - 2, y - 2, 2.2], [x, y, 0.3]);
  await shot(page, "2026-robot-and-fuel");
  await look(page, [-0.5, field.width / 2, 3.2], [6, field.width / 2, 0]);
  await shot(page, "2026-field-from-blue-wall");
  // The blue hub's black band beside tags 25 and 26, from the blue wall: no speckle.
  const band: V3[] = [[4.02, 3.55, 1.04], [4.02, 3.85, 1.04], [4.02, 3.85, 1.2], [4.02, 3.55, 1.2]];
  await flatFace(page, "2026-speckle-hub-band", [-0.5, field.width / 2, 3.2], [6, field.width / 2, 0], band, /^Mesh: field \/ mat_\d+/);
  const tag = r.tags.find((t) => t.id === 26)!;
  await tagPicture(page, "2026-apriltag-26", 26, tag.center, tag.normal);
});

test("the robot close-up orbits, pans and zooms by hand, resets on double-click, keeps its angle per project, and leaves the field view and driving alone", async ({ page }) => {
  const frames = fixture("offseason-2026.json");
  const repo = projectRepo({ name: "2026 REBUILT", width: 16.541, height: 8.0692 }, { x: frames[0].RobotPose[0], y: frames[0].RobotPose[1] });
  await openLive(page, repo, frames, "Competition");
  const start = await showFrame(page, frames, 0);
  // No robot model in this robot code: the stand-in, on its wheels on the carpet (its lowest point at the pose's z), not floating.
  expect(start.robot!.box.min[2] - frames[0].RobotPose[2], "the stand-in robot stands on the carpet").toBeCloseTo(0, 2);
  const cameras = () => page.evaluate(() => (document.querySelector(".mx-live-3d canvas") as any).mayhem3d.cameras()) as Promise<{ main: V3; inset: V3 }>;
  const before = await cameras();
  const robot = frames[0].RobotPose.slice(0, 3) as V3;
  const inset = page.getByRole("group", { name: "Robot close-up" });
  const surface = inset.getByRole("img", { name: "Robot close-up camera" });
  const box = (await surface.boundingBox())!;
  const at = (fx: number, fy: number) => [box.x + box.width * fx, box.y + box.height * fy] as const;
  const fieldStays = async () => expect(len(sub((await cameras()).main, before.main)), "the field view did not move").toBeLessThan(1e-6);
  await shot(page, "inset-before-drag");

  // Drag: the close-up's camera goes round the robot at the same distance; the field view stays.
  await page.mouse.move(...at(0.3, 0.45));
  await page.mouse.down();
  await page.mouse.move(...at(0.7, 0.55), { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => len(sub((await cameras()).inset, before.inset))).toBeGreaterThan(0.5);
  const turned = await cameras();
  expect(len(sub(turned.inset, add(robot, [0, 0, 0.3])))).toBeCloseTo(len(sub(before.inset, add(robot, [0, 0, 0.3]))), 1);
  await fieldStays();
  await shot(page, "inset-after-drag");

  // Driving keys still drive after a drag in the close-up.
  await page.getByRole("group", { name: "Robot mode" }).getByRole("button", { name: "Teleop" }).click();
  await page.evaluate(() => ((window as any).__visualSent = []));
  await page.keyboard.down("w");
  // The sim ticks between frames, and a software-drawn frame can take seconds on CI.
  await expect.poll(() => page.evaluate(() => (window as any).__visualSent), { timeout: 60_000 }).toContainEqual({ kind: "axis", axis: "leftY", value: -1 });
  await page.keyboard.up("w");

  // Right-drag pans: the camera moves sideways without going round.
  const beforePan = await cameras();
  await page.mouse.move(...at(0.5, 0.45));
  await page.mouse.down({ button: "right" });
  await page.mouse.move(...at(0.65, 0.45), { steps: 4 });
  await page.mouse.up({ button: "right" });
  await expect.poll(async () => len(sub((await cameras()).inset, beforePan.inset))).toBeGreaterThan(0.05);
  await fieldStays();

  // Scroll zooms in, never closer than INSET_ZOOM.min (0.7 m) nor under the carpet.
  for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -500);
  await expect.poll(async () => (await cameras()).inset[2]).toBeGreaterThan(0.04);
  await fieldStays();
  await shot(page, "inset-zoomed");

  // Kept for this project across a restart of the app.
  const kept = await cameras();
  await page.reload();
  await page.getByRole("navigation", { name: "Suite tools" }).getByRole("button", { name: "Simulation" }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await holdQuality(page);
  await expect(page.getByRole("region", { name: "Field in 3D" })).toBeVisible();
  await expect(page.locator(".mx-live-3d-status")).toHaveCount(0, { timeout: 180_000 });
  await showFrame(page, frames, 0);
  await expect.poll(async () => len(sub((await cameras()).inset, kept.inset))).toBeLessThan(0.01);

  // Double-click puts it back to the preset angle.
  await surface.dblclick();
  await expect.poll(async () => len(sub((await cameras()).inset, before.inset))).toBeLessThan(0.01);
  await shot(page, "inset-reset");

  // Field-fixed: the robot turns, the camera keeps its direction on the field; turning with the robot, it goes round too.
  const toggle = inset.getByRole("button", { name: "Turns with robot" });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  const turnFrame = frames.findIndex((f) => Math.abs(2 * Math.atan2(f.RobotPose[6], f.RobotPose[3]) - 2 * Math.atan2(frames[0].RobotPose[6], frames[0].RobotPose[3])) > 0.5);
  if (turnFrame > 0) {
    const heading = (f: Frame) => 2 * Math.atan2(f.RobotPose[6], f.RobotPose[3]);
    const dir = (c: V3, f: Frame) => Math.atan2(c[1] - f.RobotPose[1], c[0] - f.RobotPose[0]);
    await showFrame(page, frames, turnFrame);
    const withRobot = dir((await cameras()).inset, frames[turnFrame]) - dir(before.inset, frames[0]);
    expect(Math.abs(Math.atan2(Math.sin(withRobot - (heading(frames[turnFrame]) - heading(frames[0]))), Math.cos(withRobot - (heading(frames[turnFrame]) - heading(frames[0])))))).toBeLessThan(0.05);
    await showFrame(page, frames, 0);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await showFrame(page, frames, turnFrame);
    const fixed = dir((await cameras()).inset, frames[turnFrame]) - dir(before.inset, frames[0]);
    expect(Math.abs(Math.atan2(Math.sin(fixed), Math.cos(fixed)))).toBeLessThan(0.05);
  }
});
