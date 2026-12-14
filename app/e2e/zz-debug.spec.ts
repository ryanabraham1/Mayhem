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
test.describe.configure({ mode: "default", timeout: 480_000 });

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
  await page.evaluate(([eye, at]) => (document.querySelector(".mx-live-3d canvas") as any).mayhem3d.look(eye, at), [eye, at]);
  const before = (await report(page)).frames;
  await expect.poll(async () => (await report(page)).frames, { timeout: 10_000 }).toBeGreaterThan(before);
}
async function shot(page: Page, name: string) {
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

test("debug speckle", async ({ page }) => {
  const frames = fixture("pivotvator-abba.json");
  const field = { length: 17.548, width: 8.052 };
  const repo = projectRepo({ name: "2025 REEFSCAPE", width: field.length, height: field.width }, { x: frames[0].RobotPose[0], y: frames[0].RobotPose[1] }, ROBOT);
  await openLive(page, repo, frames, "Competition");
  await showFrame(page, frames, 0);
  await look(page, [-0.5, 4.03, 3.2], [6, 4.03, 0]);
  const ratio = await page.evaluate(() => { const c=document.querySelector(".mx-live-3d canvas") as HTMLCanvasElement; return [c.width, c.clientWidth, c.height, c.clientHeight]; });
  console.log("RATIO", JSON.stringify(ratio));
  console.log("GL", JSON.stringify(await page.evaluate(() => { const c=document.createElement("canvas"); const gl=c.getContext("webgl2",{antialias:true})!; const d=gl.getExtension("WEBGL_debug_renderer_info"); return {depth: gl.getParameter(gl.DEPTH_BITS), samples: gl.getParameter(gl.SAMPLES), renderer: d? gl.getParameter(d.UNMASKED_RENDERER_WEBGL):"?", clip: !!gl.getExtension("EXT_clip_control")}; })));
  const p = await shot(page, "dbg-reef");
  const img = await luminance(page, p);
  const box = await page.getByRole("region", { name: "Field in 3D" }).boundingBox();
  const canvas = await page.locator(".mx-live-3d canvas").first().boundingBox();
  // Bright pixels on the reef base's dark front face (screenshot coords 330-560 x 500-590)
  const hits: any[] = [];
  for (let y = 505; y < 585; y++) for (let x = 360; x < 560; x++) {
    const l = img.at(x, y);
    if (l > 0.45 && img.at(x-2,y) < 0.25 && img.at(x+2,y) < 0.25) hits.push([x, y, l]);
  }
  console.log("HITS", hits.length);
  const names = await page.evaluate(() => { const sc=(document.querySelector(".mx-live-3d canvas") as any).mayhem3d.scene; const out:string[]=[]; sc.traverse((o:any)=>{ if(o.isMesh||o.isLine||o.isPoints) out.push(o.uuid+"|"+o.type+"|"+o.name+"|"+(o.material?.transparent)+"|"+(o.material?.color?.getHexString?.())); }); return out; });
  console.log("MESHES", names.length, names.filter(n=>!n.includes("component")).slice(0,40).map(n=>n.split("|").slice(1).join("|")).join(" ; "));
  const at = [[361,567],[542,528],[362,582]];
  const lum = async () => { const p2 = await shot(page, "dbg-tmp"); const im = await luminance(page, p2); return at.map(([x,y])=>im.at(x,y).toFixed(2)).join(","); };
  console.log("BASE", await lum());
  for (const n of names) {
    const [uuid, type, name] = n.split("|");
    if (name.startsWith("component") ) continue;
    await page.evaluate((u) => { const sc=(document.querySelector(".mx-live-3d canvas") as any).mayhem3d.scene; sc.getObjectByProperty("uuid",u).visible=false; }, uuid);
    await look(page, [-0.5, 4.03, 3.2], [6, 4.03, 0]);
    const l = await lum();
    await page.evaluate((u) => { const sc=(document.querySelector(".mx-live-3d canvas") as any).mayhem3d.scene; sc.getObjectByProperty("uuid",u).visible=true; }, uuid);
    if (name.startsWith("mat_") || type !== "Mesh") console.log("HIDE", type, name, l);
  }
});
