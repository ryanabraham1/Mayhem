// The desktop app's native commands (app/src-tauri), implemented in Node so the web build can run
// every page the way the desktop app does: in the browser tests (app/e2e) and the agent's app driver
// (scripts/app.mjs). Files, git and the sim proof are real (a test repo with no Gradle wrapper gets a
// scripted stand-in sim, scripts/fake-sim.mjs); the robot, the team website and GitHub
// are fakes held in `state`, so nothing here reaches a real robot, website or pull request.
//
// Every command the app invokes must be handled here: an unknown one throws, and
// app/tests/desktop-bridge.test.ts checks the list against the app's source.
import { execFileSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { inflateRawSync } from "node:zlib";
import { basename, delimiter, dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gitSnapshot, reaches, readProofNotes, reviewBranches } from "./review-git.mjs";
// The sim runner is loaded on first use: it locates its probe file when imported.
const nodeRunner = async (repo) => (await import("./review-sim.mjs")).nodeRunner(repo);

const GENERATED_HEADER = "src/main/include/commands/MayhemProject.h";
const VENDOR_SNAPSHOT = "docs/mayhem/vendor-snapshot.json";
const MAX_PROJECT = 10 * 1024 * 1024;
const MATCH_VIDEO = join(dirname(fileURLToPath(import.meta.url)), "../app/tests/fixtures/match-video.webm");

/**
 * The fakes and recordings a bridge shares with its caller:
 * - `picks`: paths the next file dialogs return, in order (otherwise the repo).
 * - `answers`: buttons the next ask/confirm dialogs click, in order (otherwise the OK one).
 * - `robot`: `stamp` (the build stamp read off the robot; empty = no robot), `deploys` (recorded,
 *   never run) and `logs` (a folder whose .wpilog files the robot "has").
 * - `team`: the team website's library, `{ name, sha256, size, path, uploaded, folder }` each.
 *   `teamFolderError`: when set, the website refuses folder changes with this message.
 * - `teamAccount`: who "Sign in with 3256 Tools" signed this computer in as (team_auth.rs), with the
 *   token the fake Rust side keeps (never returned to the app), or null. `teamSignIn`: what the fake
 *   website does when the browser opens: "approve" (default), "deny", or "wait" (until Cancel).
 * - `opened`: everything the app asked the computer to open (files, URLs), recorded.
 * - `merges`, `mainUpdates`: pull request merges and main updates asked for, recorded, not done.
 * - `pulls`: every pull asked for (review_pull), recorded; the pull itself is real git.
 * - `ascope`: 3D models. `roots`: extra asset folders listed like AdvantageScope's (a folder named
 *   userAssets holds the team's own; MAYHEM_FAKE_ASCOPE_ROOTS); `offers`: what the fake GitHub release offers; `source`: a
 *   folder of real extracted assets a download copies from (MAYHEM_FAKE_ASCOPE_ASSETS), otherwise a
 *   download writes a small generated model; `downloads`: names downloaded, recorded; `fail`: the
 *   error the next download throws; `home`: also list this computer's real AdvantageScope folders
 *   (the app driver does; browser tests don't, so they never depend on what someone has installed).
 * - `hoot`: CTRE's owlet Hoot converter (hoot.rs). `licenseAccepted`: whether CTRE's license was
 *   accepted (conversions are refused until it is); `builds`: what the fake CTRE index offers this
 *   computer, `{ version, compliancy }` each; `downloads`: builds downloaded (`owlet-<version>-C<n>`),
 *   recorded; `conversions`: Hoot logs converted, recorded. The fake owlet writes a small WPILOG of
 *   Phoenix 6 signals; a log containing the text NONPRO has non-Pro devices, DAMAGED makes part of
 *   owlet's output unreadable, and BADHOOT makes owlet fail.
 * - `video`: Studio's video downloads (video.rs). `file`: the video every download "gets" (default
 *   app/tests/fixtures/match-video.webm); `downloads`: links downloaded, recorded; `fail`: the error the next
 *   download ends with; `titles`: YouTube titles by video id. `tba`: The Blue Alliance's API: `key`, the
 *   key it accepts (any non-empty one if empty); `responses`, its answers by path (events/<year>,
 *   event/<key>, match/<key>); `requests`: paths asked for, recorded.
 * - `windows`: Studio pop-out windows opened (label, url, title), recorded; the page opens each with window.open.
 * - `orion`: Orion vision coprocessors (cameras.rs). An address answers with `byHost[address]` if set, else
 *   `recordings` (Orion's `Recording[]`), except those in `offline`; a recording's files are read from
 *   `dir/<recording id>/<file>`.
 *   An MP4 conversion finishes at once: each camera's `mp4` becomes its video's name with .mp4 (that file must
 *   be in `dir`); `exports`: recording ids converted, recorded; `unavailable`: why the Orion can't convert
 *   (empty = it can). Downloads copy into `<dataDir>/cameras/<device>__<id>/` as the app does; `downloads`: `<device>/<id>`, recorded.
 */
export function bridgeState(repo, dataDir = join(tmpdir(), `mayhem-bridge-${process.pid}`)) {
  return {
    repo,
    dataDir,
    picks: [],
    answers: [],
    robot: { stamp: "", deploys: [], logs: "" },
    team: [],
    teamAccount: null,
    teamSignIn: "approve",
    opened: [],
    merges: [],
    mainUpdates: [],
    pulls: [],
    opens: [],
    ascope: { roots: (process.env.MAYHEM_FAKE_ASCOPE_ROOTS ?? "").split(delimiter).filter(Boolean), offers: ASCOPE_OFFERS.map((o) => ({ ...o })), source: process.env.MAYHEM_FAKE_ASCOPE_ASSETS ?? "", downloads: [], fail: "", home: true },
    video: { file: "", downloads: [], fail: "", titles: {} },
    tba: { key: "", responses: {}, requests: [] },
    windows: [],
    orion: { recordings: [], byHost: {}, dir: "", offline: [], exports: [], unavailable: "", downloads: [], cameras: [{ id: "usb-front", config: { nickname: "front" } }] },
    hoot: { licenseAccepted: false, builds: [{ version: "26.3.0", compliancy: 19 }, { version: "25.4.0", compliancy: 17 }, { version: "24.3.0", compliancy: 6 }], downloads: [], conversions: [] },
  };
}

/** A WPILOG of the kind owlet writes from a Hoot log: Phoenix 6 signals with units in their metadata. */
export function fakeOwletWPILog() {
  const parts = [];
  const u32 = (n) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    return b;
  };
  const text = (t) => Buffer.concat([u32(Buffer.byteLength(t)), Buffer.from(t)]);
  const record = (id, micros, payload) => {
    const head = Buffer.alloc(17);
    head[0] = 0x7f; // 4-byte id, 4-byte size, 8-byte timestamp
    head.writeUInt32LE(id, 1);
    head.writeUInt32LE(payload.length, 5);
    head.writeBigUInt64LE(BigInt(Math.round(micros)), 9);
    parts.push(head, payload);
  };
  const extra = "Simulation";
  parts.push(Buffer.from("WPILOG"), Buffer.from([0, 1]), u32(extra.length), Buffer.from(extra));
  const signals = [
    ["Phoenix6/TalonFX-1/DutyCycle", "double", "fractional", (t) => Math.sin(t)],
    ["Phoenix6/TalonFX-1/SupplyCurrent", "double", "A", (t) => 20 + 10 * Math.sin(t / 2)],
    ["Phoenix6/Pigeon2-1/Yaw", "double", "deg", (t) => (t * 30) % 360],
    ["Phoenix6/TalonFX-1/RobotEnable", "string", "", (t) => (t > 1 ? "Enabled" : "Disabled")],
  ];
  signals.forEach(([name, type, units], i) => record(0, 0, Buffer.concat([Buffer.from([0]), u32(i + 1), text(name), text(type), text(JSON.stringify({ summary: "", units }))])));
  for (let step = 0; step <= 100; step++) {
    const t = step / 20;
    signals.forEach(([, type, , value], i) => {
      if (type === "string") return record(i + 1, t * 1e6, Buffer.from(value(t)));
      const b = Buffer.alloc(8);
      b.writeDoubleLE(value(t));
      record(i + 1, t * 1e6, b);
    });
  }
  return Buffer.concat(parts);
}

/** The 3D models the real AdvantageScopeAssets release (default-assets-v2) offers, as assets3d.rs lists them. */
const ASCOPE_OFFERS = [
  { name: "Field3d_2022FRCFieldV1", size: 2412345 },
  { name: "Field3d_20262027FTCFieldV1", size: 1534567 },
  { name: "Field3d_2025FRCFieldAndyMarkV3", size: 3789831 },
  { name: "Field3d_2025FRCFieldWeldedV3", size: 3787054 },
  { name: "Field3d_2026FRCFieldV2", size: 4872257 },
  { name: "Robot_2026FRCKitBotV2", size: 8575189 },
];

/**
 * A small binary glTF of coloured boxes, Y up like AdvantageScope's models: `boxes` of
 * { name, size: [x, y, z], at: [x, y, z], color: [r, g, b] }.
 */
export function fakeGlb(boxes) {
  const corners = [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]];
  const index = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 1, 2, 6, 1, 6, 5, 3, 0, 4, 3, 4, 7];
  const indexBytes = Buffer.from(new Uint16Array(index).buffer);
  const chunks = [indexBytes];
  let offset = indexBytes.length;
  const json = { asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: boxes.map((_, i) => i) }], nodes: [], meshes: [], materials: [], accessors: [{ bufferView: 0, componentType: 5123, count: index.length, type: "SCALAR" }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: indexBytes.length }] };
  boxes.forEach((b, i) => {
    const half = b.size.map((v) => v / 2);
    const pos = new Float32Array(corners.flatMap((c) => c.map((v, k) => v * half[k])));
    const bytes = Buffer.from(pos.buffer);
    json.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length });
    json.accessors.push({ bufferView: i + 1, componentType: 5126, count: 8, type: "VEC3", min: half.map((v) => -v), max: half });
    json.materials.push({ pbrMetallicRoughness: { baseColorFactor: [...b.color, 1], metallicFactor: 0, roughnessFactor: 0.9 } });
    json.meshes.push({ primitives: [{ attributes: { POSITION: i + 1 }, indices: 0, material: i }] });
    json.nodes.push({ name: b.name, mesh: i, translation: b.at });
    chunks.push(bytes);
    offset += bytes.length;
  });
  const bin = Buffer.concat(chunks);
  json.buffers = [{ byteLength: bin.length }];
  const pad = (buf, fill) => Buffer.concat([buf, Buffer.alloc((4 - (buf.length % 4)) % 4, fill)]);
  const jsonChunk = pad(Buffer.from(JSON.stringify(json)), 0x20);
  const binChunk = pad(bin, 0);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binChunk.length, 8);
  const chunkHead = (len, type) => {
    const h = Buffer.alloc(8);
    h.writeUInt32LE(len, 0);
    h.writeUInt32LE(type, 4);
    return h;
  };
  return Buffer.concat([header, chunkHead(jsonChunk.length, 0x4e4f534a), jsonChunk, chunkHead(binChunk.length, 0x004e4942), binChunk]);
}

/**
 * Writes a small stand-in for an AdvantageScope asset folder (`dir`/`name`): a field (carpet,
 * walls, two hubs and one staged game piece, plus its game piece model) or a robot (base and one
 * articulated arm).
 */
export function writeFakeAscopeAsset(dir, name) {
  const folder = join(dir, name);
  mkdirSync(folder, { recursive: true });
  if (name.startsWith("Field3d_")) {
    const [L, W] = [651.22 * 0.0254, 317.677 * 0.0254];
    // Y up, centred on the field; the config turns it Z up. Model z is the field's -y.
    writeFileSync(
      join(folder, "config.json"),
      JSON.stringify({
        name: `${name.match(/\d{4}/)?.[0] ?? ""} ${/FTC/.test(name) ? "FTC " : ""}Field (test)`,
        // AdvantageScope's convention per field: the robot's alliance wall in 2022, FTC's rotated centre, the blue wall since 2023.
        coordinateSystem: /2022/.test(name) ? "wall-alliance" : /FTC/.test(name) ? "center-rotated" : "wall-blue",
        rotations: [{ axis: "x", degrees: 90 }],
        widthInches: 651.22,
        heightInches: 317.677,
        // 2025 had two pieces (AdvantageScope's Coral and Algae); 2026 one.
        gamePieces: name.includes("2025")
          ? [
              { name: "Coral", rotations: [], position: [0, 0, 0], stagedObjects: [] },
              { name: "Algae", rotations: [], position: [0, 0, 0], stagedObjects: [] },
            ]
          : [{ name: "Fuel", rotations: [], position: [0, 0, 0], stagedObjects: ["GE-26900_Fuel"] }],
        // AdvantageScope's 2026 values: blue 1-3 then red 1-3, and two of its tags (one per alliance wall).
        driverStations: [[8.2775425, -3.07975], [8.2775425, -1.25095], [8.2775425, 1.8288], [-8.2775425, 3.07975], [-8.2775425, 1.25095], [-8.2775425, -1.8288]],
        aprilTags: [
          { variant: "36h11-6.5in", id: 26, rotations: [{ axis: "z", degrees: 0 }], position: [-8.262, -0.143, 0.552] },
          { variant: "36h11-6.5in", id: 10, rotations: [{ axis: "z", degrees: 180 }], position: [8.262, -0.143, 0.552] },
        ],
      }),
    );
    writeFileSync(
      join(folder, "model.glb"),
      fakeGlb([
        { name: "Carpet", size: [L, 0.02, W], at: [0, -0.01, 0], color: [0.28, 0.3, 0.33] },
        { name: "WallNear", size: [L, 0.5, 0.05], at: [0, 0.25, W / 2], color: [0.75, 0.78, 0.82] },
        { name: "WallFar", size: [L, 0.5, 0.05], at: [0, 0.25, -W / 2], color: [0.75, 0.78, 0.82] },
        // AdvantageScope's models have the blue alliance at +x.
        { name: "BlueHub", size: [1.2, 1.8, 1.2], at: [L / 2 - 4.6, 0.9, 0], color: [0.18, 0.34, 0.84] },
        { name: "RedHub", size: [1.2, 1.8, 1.2], at: [-L / 2 + 4.6, 0.9, 0], color: [0.81, 0.2, 0.2] },
        { name: "GE-26900_Fuel", size: [0.15, 0.15, 0.15], at: [0, 0.075, 0], color: [0.95, 0.75, 0.1] },
      ]),
    );
    if (name.includes("2025")) {
      // Coral: a long white pipe; Algae: a big teal ball (a box here).
      writeFileSync(join(folder, "model_0.glb"), fakeGlb([{ name: "Coral", size: [0.3, 0.11, 0.11], at: [0, 0, 0], color: [0.95, 0.95, 0.95] }]));
      writeFileSync(join(folder, "model_1.glb"), fakeGlb([{ name: "Algae", size: [0.4, 0.4, 0.4], at: [0, 0, 0], color: [0.1, 0.7, 0.6] }]));
    } else writeFileSync(join(folder, "model_0.glb"), fakeGlb([{ name: "Fuel", size: [0.15, 0.15, 0.15], at: [0, 0, 0], color: [0.95, 0.75, 0.1] }]));
  } else {
    // A kit robot looks different from the team's: green bumpers and a tall orange tower.
    const kit = /Kit/i.test(name);
    // Robot: Y up in the model, AdvantageScope's usual rotations turn it Z up and x forward.
    writeFileSync(
      join(folder, "config.json"),
      JSON.stringify({
        name: `${name.replace(/^Robot_/, "")} (test)`,
        rotations: [{ axis: "x", degrees: 90 }],
        position: [0, 0, 0],
        components: [{ zeroedRotations: [], zeroedPosition: [0, 0, 0] }],
        // A driver camera at the robot's front, looking forward and a little down (AdvantageScope's format).
        cameras: [{ name: "Front camera", rotations: [{ axis: "y", degrees: 15 }], position: [0.35, 0, 0.6], resolution: [960, 720], fov: 90 }],
      }),
    );
    writeFileSync(
      join(folder, "model.glb"),
      fakeGlb([
        { name: "Bumpers", size: [0.8, 0.14, 0.8], at: [0, 0.09, 0], color: kit ? [0.1, 0.75, 0.2] : [0.1, 0.25, 0.8] },
        kit ? { name: "Tower", size: [0.3, 1.2, 0.3], at: [-0.1, 0.75, 0], color: [0.95, 0.5, 0.05] } : { name: "Tower", size: [0.3, 0.6, 0.3], at: [-0.1, 0.45, 0], color: [0.85, 0.85, 0.88] },
      ]),
    );
    writeFileSync(join(folder, "model_0.glb"), fakeGlb([{ name: "Arm", size: [0.6, 0.06, 0.06], at: [0.3, 0, 0], color: [0.95, 0.55, 0.1] }]));
  }
  return folder;
}

/** AdvantageScope's asset folders on this computer (assets3d.rs). */
function ascopeRoots() {
  const home = process.env.HOME ?? "";
  const base = process.platform === "darwin" ? join(home, "Library/Application Support/AdvantageScope") : process.platform === "win32" ? join(process.env.APPDATA ?? "", "AdvantageScope") : join(home, ".config/AdvantageScope");
  return [join(base, "userAssets"), join(base, "autoAssets")];
}

/** The app's version from app/package.json (a placeholder where this file isn't on disk, as in unit tests). */
function appVersion() {
  try {
    return JSON.parse(readFileSync(new URL("../app/package.json", import.meta.url), "utf8")).version;
  } catch {
    return "0.0.0";
  }
}
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const isLog = (path) => /\.(wpilog|json)$/i.test(path);

function readProject(path) {
  if (statSync(path).size > MAX_PROJECT) throw new Error("Project exceeds the current 10 MB limit");
  const value = JSON.parse(readFileSync(path, "utf8"));
  if (value?.format !== "mayhem-suite" || value.version !== 1) throw new Error("Expected a Mayhem suite v1 project");
  return value;
}

function localLogs(directory) {
  if (!existsSync(directory) || !statSync(directory).isDirectory()) throw new Error(`${directory} is not a folder.`);
  const out = [];
  const walk = (folder, depth) => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      const s = statSync(path);
      if (s.isDirectory() && depth < 1) walk(path, depth + 1);
      else if (s.isFile() && name.endsWith(".wpilog")) out.push({ name, path, size: s.size });
    }
  };
  walk(directory, 0);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** `handle(cmd, args)` for one bridge. `state` from bridgeState(); see it for the fakes. */
export function createBridge(state) {
  const repo = state.repo;
  const library = join(state.dataDir, "recordings");
  const incoming = join(state.dataDir, "logs");
  const ascopeCache = join(state.dataDir, "advantagescope-assets");
  const ascope = state.ascope ?? bridgeState(repo).ascope;
  const homeRoots = () => (ascope.home === false ? [] : ascopeRoots());
  const hoot = state.hoot ?? bridgeState(repo).hoot;
  const owletDir = join(state.dataDir, "owlet");
  const hootWaiting = new Map();
  const video = state.video ?? bridgeState(repo).video;
  const tba = state.tba ?? bridgeState(repo).tba;
  const orion = (state.orion ??= bridgeState(repo).orion);
  const cameras = join(state.dataDir, "cameras");
  const cameraJobs = new Map();
  const safeName = (n) => typeof n === "string" && /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,199}$/.test(n);
  const orionAt = (host) => {
    const h = String(host ?? "").trim().replace(/^https?:\/\//i, "").split("/")[0];
    if (!h || !/^[A-Za-z0-9.:_-]+$/.test(h)) throw new Error(`"${host}" is not an Orion address. Use its name or IP address, e.g. orion.local or 10.32.56.11.`);
    if (orion.offline.includes(h)) throw new Error(`Can't reach Orion at ${h.includes(":") ? h : `${h}:5800`}. Is it on, and is this computer on the robot's network?`);
    return h;
  };
  const listed = (host) => orion.byHost?.[host] ?? orion.recordings;
  const deviceKey = (d) => String(d ?? "").trim().slice(0, 64).replace(/[^A-Za-z0-9._-]/g, "-").replace(/^\.+/, "") || "orion";
  const exportState = () => ({ state: orion.exports.length ? "done" : "idle", recording: orion.exports.at(-1) ?? null, video: null, outputs: [], index: 0, count: 0, frame: 0, frames: 0, encoder: "libx264", error: null, available: !orion.unavailable, unavailableReason: orion.unavailable || null });
  const windows = (state.windows ??= []);
  const videoWaiting = new Map();
  let videoJobs = 0;
  let hootIds = 0;
  const readAsset = (dir, user, team = false) => {
    const name = basename(dir);
    if (!/^(Robot|Field3d)_/.test(name) || name.includes("_download") || !existsSync(join(dir, "config.json"))) return undefined;
    return { kind: name.startsWith("Robot_") ? "robot" : "field", name, dir, user, config: readFileSync(join(dir, "config.json"), "utf8"), models: readdirSync(dir).filter((f) => /^model.*\.glb$/.test(f)).sort(), team };
  };
  return async function handle(cmd, args = {}) {
    // The robot repo a command names (review_*, the sim), as the real app does: the open project's,
    // which is not always the one the bridge started with.
    const repo = typeof args.repo === "string" && args.repo ? args.repo : state.repo;
    const git = (...a) => execFileSync("git", ["-C", repo, ...a], { stdio: "pipe" }).toString().trim();
    // Tauri plugins.
    if (cmd.startsWith("plugin:event|")) return 1;
    if (cmd === "plugin:dialog|open") return state.picks.shift() ?? repo;
    if (cmd === "plugin:dialog|save") {
      const pick = state.picks.shift();
      if (pick !== undefined) return pick;
      // Studio's exports default to their own name in the temp folder.
      const named = args.options?.defaultPath;
      if (typeof named === "string" && /\.(csv|wpilog|mcap)$/i.test(named)) return join(tmpdir(), basename(named));
      return process.env.MAYHEM_VIDEO ?? join(tmpdir(), "replay.webm");
    }
    // ask/confirm: the clicked button's label (the OK one unless `answers` says otherwise).
    if (cmd === "plugin:dialog|message" || cmd === "plugin:dialog|ask" || cmd === "plugin:dialog|confirm") {
      const answer = state.answers.shift();
      if (answer !== undefined) return answer;
      return args.buttons?.OkCancelCustom?.[0] ?? args.buttons?.OkCustom ?? "Yes";
    }
    if (cmd === "plugin:shell|open" || cmd === "plugin:opener|open_url") {
      state.opened.push({ kind: "url", target: args.path ?? args.url });
      return null;
    }
    if (cmd === "plugin:updater|check") return null; // no update
    if (cmd === "plugin:app|version") return appVersion();
    if (cmd.startsWith("plugin:process|")) return null;

    // Robot ("On the robot now", deploy, robot logs): a fake roboRIO.
    if (cmd === "robot_build_info") {
      if (!state.robot.stamp) throw new Error("Robot SFTP failed: no route to host");
      return state.robot.stamp;
    }
    if (cmd === "robot_deploy") {
      state.robot.deploys.push({ rev: args.rev, team: args.team });
      state.robot.stamp = JSON.stringify({ sha: git("rev-parse", args.rev), branch: "rollback", dirty: [], builtAt: new Date().toISOString(), builtBy: "mayhem" });
      return "BUILD SUCCESSFUL\nDeployed to roborio-3256-frc.local";
    }
    if (cmd === "list_robot_logs") {
      if (!state.robot.logs) throw new Error("Could not reach the robot: no route to host");
      return localLogs(state.robot.logs).map((l) => ({ ...l, path: `${args.directory}/${l.name}` }));
    }
    if (cmd === "download_robot_log") {
      if (!state.robot.logs) throw new Error("Could not reach the robot: no route to host");
      const source = join(state.robot.logs, basename(args.remote));
      if (statSync(source).size !== args.expectedSize) throw new Error("The log changed during transfer. Wait until recording stops, refresh the list, and retry.");
      mkdirSync(incoming, { recursive: true });
      const target = join(incoming, `${Date.now()}-${basename(args.remote)}`);
      copyFileSync(source, target);
      return target;
    }

    // Project files and the generated header (projects.rs).
    if (cmd === "suite_project_stamp") {
      if (!existsSync(args.path)) return null;
      const st = statSync(args.path);
      return `${st.size}:${Math.round(st.mtimeMs * 1e6)}`;
    }
    if (cmd === "read_suite_project") {
      if (args.allowMissing && !existsSync(args.path)) return null;
      return readProject(args.path);
    }
    if (cmd === "write_suite_project") {
      const p = args.project;
      if (p?.format !== "mayhem-suite" || p.version !== 1) throw new Error("Invalid project format");
      const actual = existsSync(args.path) ? readProject(args.path).revision : null;
      if ((actual ?? null) !== (args.expectedRevision ?? null))
        throw new Error(`Project changed on disk (revision ${actual === null ? "None" : `Some(${actual})`}). Reopen it before saving to avoid overwriting the other edit.`);
      if (p.revision !== (actual === null ? 0 : actual + 1)) throw new Error("Saved revision must advance by one");
      const text = JSON.stringify(p, null, 2);
      if (text.length > MAX_PROJECT) throw new Error("Project exceeds the current 10 MB limit");
      const temporary = join(dirname(args.path), `.mayhem-${process.hrtime.bigint()}.tmp`);
      writeFileSync(temporary, text);
      renameSync(temporary, args.path);
      return null;
    }
    if (cmd === "generated_header") {
      const header = join(dirname(args.path), GENERATED_HEADER);
      if (!existsSync(header)) return null;
      const snapshot = join(dirname(args.path), VENDOR_SNAPSHOT);
      let pinnedCommit = null;
      if (existsSync(snapshot))
        try {
          pinnedCommit = JSON.parse(readFileSync(snapshot, "utf8")).commit ?? "";
        } catch {
          pinnedCommit = "";
        }
      return { projectText: readFileSync(args.path, "utf8"), headerPath: header, current: readFileSync(header, "utf8"), pinnedCommit };
    }
    if (cmd === "write_generated_header") {
      if (readFileSync(args.path, "utf8") !== args.projectText) return false;
      const header = join(dirname(args.path), GENERATED_HEADER);
      if (existsSync(header) && readFileSync(header, "utf8") === args.code) return true;
      writeFileSync(header, args.code);
      return true;
    }
    if (cmd === "take_opened_projects") return state.opens.splice(0);

    // Git review (review.rs).
    if (cmd === "review_git_root") {
      const dir = existsSync(args.path) && statSync(args.path).isDirectory() ? args.path : dirname(args.path);
      try {
        return execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { stdio: "pipe" }).toString().trim() || null;
      } catch {
        return null;
      }
    }
    if (cmd === "review_repo")
      return {
        root: repo,
        branch: git("rev-parse", "--abbrev-ref", "HEAD"),
        head: git("rev-parse", "HEAD"),
        dirty: git("status", "--porcelain").split("\n").filter(Boolean).map((l) => l.slice(3)),
        revisions: [
          ...git("for-each-ref", "--format=%(refname:short)\t%(objectname)\t%(subject)", "refs/heads").split("\n").filter(Boolean).map((l) => {
            const [rev, sha, label] = l.split("\t");
            return { rev, sha, label, kind: "branch", date: "" };
          }),
          ...git("log", "-30", "--format=%H\t%s").split("\n").map((l) => {
            const [sha, subject] = l.split("\t");
            return { rev: sha, sha, label: subject, kind: "commit", date: "" };
          }),
        ],
      };
    if (cmd === "review_snapshot") return gitSnapshot(repo, args.rev);
    if (cmd === "review_branches") {
      const found = await reviewBranches(repo);
      return { main: found.main ?? null, branches: found.branches };
    }
    if (cmd === "review_reaches") return Promise.all(args.targets.map(async (t) => (await reaches(repo, args.base, args.tip, t)) ?? null));
    if (cmd === "review_proofs") return readProofNotes(repo, args.commits);
    if (cmd === "review_proof_save") {
      git("-c", "user.name=Mayhem", "-c", "user.email=mayhem@localhost", "notes", "--ref=refs/notes/mayhem-proof", "add", "-f", "-m", args.text, args.commitId);
      return null;
    }
    if (cmd === "review_history") {
      if (!args.paths.length) return [];
      return git("log", `-${args.limit ?? 8}`, "--format=%H%x1f%s%x1f%an %cr%x1e", "--", ...args.paths).split("\x1e").filter((e) => e.trim()).map((e) => {
        const [sha, subject, body] = e.trim().split("\x1f");
        return { sha, subject, body: body ?? "" };
      });
    }
    if (cmd === "review_commits") {
      const range = `${args.before === "WORKTREE" ? "HEAD" : args.before}..${args.after === "WORKTREE" ? "HEAD" : args.after}`;
      return git("log", "--format=%H%x1f%s%x1f%b%x1e", range).split("\x1e").filter((e) => e.trim()).map((e) => {
        const [sha, subject, body] = e.trim().split("\x1f");
        return { sha, subject, body: body ?? "" };
      });
    }
    if (cmd === "review_write_file") {
      const path = join(repo, args.path);
      const current = existsSync(path) ? readFileSync(path, "utf8") : "";
      if (current !== args.expected) throw new Error("changed on disk");
      writeFileSync(path, args.text);
      return null;
    }
    // Sim proof: the CLI's runner (the robot's real Gradle build). A test repo without a Gradle
    // wrapper gets scripts/fake-sim.mjs instead, which plays the steps on a toy shooter.
    if (cmd === "review_sim_prepare") {
      if (existsSync(join(repo, "gradlew"))) return (await nodeRunner(repo)).prepare(args.rev);
      const dir = join(state.dataDir, "fake-sim", basename(repo), String(args.rev).replace(/[^\w.-]/g, "_"));
      mkdirSync(dir, { recursive: true });
      return { dir, cached: false };
    }
    if (cmd === "review_sim_run") {
      if (!String(args.dir).startsWith(join(state.dataDir, "fake-sim"))) return (await nodeRunner(repo)).run(args.dir, args.id, args.scenario);
      const { fakeRun } = await import("./fake-sim.mjs");
      const out = join(args.dir, args.id);
      mkdirSync(out, { recursive: true });
      const { log, result } = fakeRun(JSON.parse(args.scenario));
      writeFileSync(join(out, "run.wpilog"), log);
      return { log: join(out, "run.wpilog"), result, ok: true, output: "" };
    }
    // Live sim (review_sim.rs sim_session_*): the same probe session the CLI drives, on a real build.
    if (cmd === "sim_session_start") {
      if (String(args.dir).startsWith(join(state.dataDir, "fake-sim"))) throw new Error("The test app's toy robot (no Gradle build) has no live sim: open a real robot repo to drive one.");
      const session = await (await import("./review-sim.mjs")).openSession(args.dir, { alliance: args.alliance, field: args.field });
      (state.sessions ??= new Map()).set(session.id, session);
      return { id: session.id, folder: session.dir, state: JSON.stringify(session.first) };
    }
    if (cmd === "sim_session_send") {
      const session = state.sessions?.get(args.id);
      if (!session) throw new Error("That live sim has stopped.");
      return JSON.stringify(await session.request(JSON.parse(args.request)));
    }
    if (cmd === "sim_session_running") return (state.sessions?.size ?? 0) > 0;
    if (cmd === "sim_session_stop") {
      const session = state.sessions?.get(args.id);
      state.sessions?.delete(args.id);
      const done = session ? await session.stop() : {};
      return { log: done.log ?? null, result: done.result ? JSON.stringify(done.result) : null };
    }
    // GitHub (github.rs): no pull request unless one is faked; merges and main updates are recorded, not done.
    if (cmd === "review_pr")
      return { kind: "found", prs: state.prs ?? [], repo: { nameWithOwner: "team/robot", mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true, viewerDefaultMergeMethod: "MERGE" } };
    if (cmd === "review_pr_merge") {
      state.merges.push({ number: args.number, method: args.method, head: args.head });
      return `Merged pull request #${args.number} (recorded by the test app; nothing was merged).`;
    }
    if (cmd === "review_update_main") {
      state.mainUpdates.push({ keepEdits: args.keepEdits });
      return { status: "updated", message: "On main and up to date (recorded by the test app; nothing was pulled).", edits: [] };
    }

    // Pull (pull.rs): real git, but it fetches only from a remote that is a folder on this computer,
    // so the test app never reaches the network; otherwise it pulls what was last fetched.
    if (cmd === "review_pull") {
      state.pulls.push({ repo: args.repo });
      const run = (...a) => execFileSync("git", ["-C", args.repo, ...a], { stdio: "pipe", env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" } }).toString().trim();
      const tryRun = (...a) => {
        try {
          return { ok: run(...a) };
        } catch (e) {
          return { error: String(e.stderr ?? e.message).trim() };
        }
      };
      const answer = (status, over = {}) => ({ status, branch: "", upstream: "", commits: 0, ahead: 0, files: [], detail: "", ...over });
      const branch = tryRun("symbolic-ref", "--short", "-q", "HEAD").ok;
      if (!branch) return answer("noBranch");
      const upstream = tryRun("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}").ok;
      if (!upstream) return answer("noUpstream", { branch });
      const remote = tryRun("config", `branch.${branch}.remote`).ok ?? "";
      const url = remote && remote !== "." ? (tryRun("remote", "get-url", remote).ok ?? "") : "";
      if (url && existsSync(resolve(args.repo, url.replace(/^file:\/\//, "")))) {
        const fetched = tryRun("fetch", "--quiet", remote);
        if (fetched.error !== undefined) return answer("unreachable", { branch, upstream, detail: fetched.error });
      }
      const [ahead, behind] = run("rev-list", "--left-right", "--count", "HEAD...@{upstream}").split(/\s+/).map(Number);
      const at = (status, over) => answer(status, { branch, upstream, commits: behind, ahead, ...over });
      if (!behind) return at("upToDate");
      if (ahead) return at("diverged");
      const merged = tryRun("merge", "--ff-only", "--quiet", "@{upstream}");
      if (merged.error === undefined) return at("pulled");
      // The files git lists (indented by a tab) under "would be overwritten".
      const files = [];
      let listing = false;
      for (const line of merged.error.split("\n")) {
        if (line.includes("would be overwritten")) listing = true;
        else if (listing && line.startsWith("\t")) files.push(line.trim());
        else listing = false;
      }
      return at(files.length ? "dirty" : "failed", { files, detail: merged.error });
    }

    // Logs: Mayhem's library folder, files on this computer, and the team website (logs.rs).
    if (cmd === "read_log_file" && !/\.(wpilog|json|gz|dslog|dsevents|csv|rlog|revlog|hoot)$/i.test(args.path))
      throw new Error("Select a robot log: WPILOG, Driver Station (.dslog, .dsevents), CSV, RLOG, REVLOG or Hoot.");
    if (cmd === "read_log_file" || cmd === "ascope_model") return readFileSync(args.path).toString("base64");
    if (cmd === "list_local_logs") return localLogs(args.directory);
    if (cmd === "archive_log_file") {
      if (!isLog(args.path)) throw new Error("Select a WPILOG or recording JSON file.");
      const bytes = readFileSync(args.path);
      if (sha256(bytes) !== args.expectedHash) throw new Error("Recording changed while being imported. Retry after it finishes writing.");
      mkdirSync(library, { recursive: true });
      const target = join(library, `${args.expectedHash}${extname(args.path)}`);
      if (resolve(args.path) !== target) writeFileSync(target, bytes);
      return target;
    }
    if (cmd === "delete_library_file") {
      if (!existsSync(args.path)) return null;
      if (resolve(dirname(args.path)) !== resolve(library) || !isLog(args.path)) throw new Error("Mayhem only deletes recordings saved in its own library folder.");
      unlinkSync(args.path);
      return null;
    }
    if (cmd === "reveal_log_file") {
      if (!existsSync(args.path)) throw new Error("Select a WPILOG or recording JSON file.");
      state.opened.push({ kind: "reveal", target: args.path });
      return null;
    }
    // "Sign in with 3256 Tools" (team_auth.rs): the browser and the website are fakes.
    const origin = (site) => {
      const url = new URL(String(site ?? ""));
      if (url.protocol !== "https:") throw new Error("Use an HTTPS team website URL.");
      return url.origin;
    };
    const publicAccount = ({ token, ...account }) => account;
    const signedIn = (site) => {
      const account = state.teamAccount;
      if (!account || account.site !== origin(site)) throw new Error("Sign in with 3256 Tools to use the team cloud.");
      return account;
    };
    if (cmd === "team_sign_in_start") {
      const site = origin(args.site);
      const signIn = (state.pendingSignIn = { site, cancelled: false });
      const url = new URL("/connect/mayhem", site);
      for (const [k, v] of Object.entries({ client: "mayhem", state: "fake-state", code_challenge: "fake-challenge", code_challenge_method: "S256", redirect_uri: "http://127.0.0.1:49152/callback", device: args.device || "Mayhem on this computer" }))
        url.searchParams.set(k, v);
      signIn.url = url.toString();
      return { url: signIn.url };
    }
    if (cmd === "team_sign_in_cancel") {
      if (state.pendingSignIn) state.pendingSignIn.cancelled = true;
      return null;
    }
    if (cmd === "team_sign_in_finish") {
      const signIn = state.pendingSignIn;
      if (!signIn || signIn.finishing) throw new Error("Choose Sign in with 3256 Tools first.");
      signIn.finishing = true;
      while (state.teamSignIn === "wait" && !signIn.cancelled) await new Promise((r) => setTimeout(r, 50));
      if (state.pendingSignIn === signIn) state.pendingSignIn = null;
      if (signIn.cancelled) throw new Error("Sign-in cancelled.");
      if (state.teamSignIn === "deny") throw new Error("Sign-in was cancelled on the team website.");
      state.teamAccount = { site: signIn.site, device: "Mayhem on this computer", name: "Sam Builder", email: "sam@example.com", team: "3256", method: "sign-in", token: "mhm_fake_sign_in" };
      return publicAccount(state.teamAccount);
    }
    if (cmd === "team_account") {
      const account = state.teamAccount;
      return account && account.site === origin(args.site) ? publicAccount(account) : null;
    }
    if (cmd === "team_use_token") {
      if (!String(args.token ?? "").trim().startsWith("mhm_")) throw new Error("Device tokens start with mhm_. Create one on the team site's Logs › Connect Mayhem.");
      state.teamAccount = { site: origin(args.site), device: "Device token", name: "", email: "", team: "3256", method: "token", token: args.token.trim() };
      return publicAccount(state.teamAccount);
    }
    if (cmd === "team_sign_out") {
      state.teamAccount = null;
      return null;
    }
    if (cmd === "team_dashboards") {
      signedIn(args.site);
      const rows = state.dashboards ??= [];
      const b = args.body;
      if (!b) return { dashboards: rows.map(({ layout, ...row }) => row) };
      if (b.action === "create") {
        const row = { id: String(rows.length + 1), revision: 1, layout: b.layout, name: b.layout.name, mine: true, shared: false };
        rows.push(row);
        return row;
      }
      const row = rows.find((r) => r.id === b.id);
      if (!row) return { error: "Missing dashboard" };
      if (b.action === "open") return row;
      if (b.revision !== row.revision) return { error: "The cloud copy changed." };
      if (b.action === "delete") rows.splice(rows.indexOf(row), 1);
      if (b.action === "share") row.shared = b.shared;
      if (b.action === "save") Object.assign(row, { layout: b.layout, name: b.layout.name });
      row.revision++;
      return row;
    }
    if (cmd === "list_team_logs") {
      signedIn(args.site);
      // Like the website: newest first, one folder on request, and every folder's count.
      const ready = [...state.team].sort((a, b) => b.uploaded.localeCompare(a.uploaded));
      const counts = new Map();
      for (const log of ready) if (log.folder) counts.set(log.folder, (counts.get(log.folder) ?? 0) + 1);
      return {
        logs: ready.filter((l) => !args.folder || l.folder === args.folder).map(({ path, ...log }) => ({ ...log, folder: log.folder ?? null })),
        next: null,
        folders: [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => ({ name, count })),
      };
    }
    // Folders (logs.rs move_team_logs, rename_team_log_folder; the website's PATCH routes).
    const tidyFolder = (value) => {
      if (value === null || value === undefined) return null;
      const folder = String(value).split("/").map((p) => p.trim().replace(/\s+/g, " ")).filter(Boolean).join("/");
      if (folder.length > 80) throw new Error("Folder names can be at most 80 characters.");
      return folder || null;
    };
    if (cmd === "move_team_logs") {
      signedIn(args.site);
      if (state.teamFolderError) throw new Error(state.teamFolderError);
      const folder = tidyFolder(args.folder);
      const moved = state.team.filter((l) => args.ids.includes(l.sha256));
      for (const log of moved) log.folder = folder;
      return { moved: moved.length, folder };
    }
    if (cmd === "rename_team_log_folder") {
      signedIn(args.site);
      if (state.teamFolderError) throw new Error(state.teamFolderError);
      const from = tidyFolder(args.from);
      const to = tidyFolder(args.to);
      const moved = state.team.filter((l) => l.folder && (l.folder === from || l.folder.startsWith(`${from}/`)));
      for (const log of moved) log.folder = to === null ? null : to + log.folder.slice(from.length);
      return { moved: moved.length, from, to };
    }
    if (cmd === "upload_team_log") {
      signedIn(args.site);
      if (!args.path.endsWith(".wpilog")) throw new Error("Cloud sharing currently accepts WPILOG files.");
      const bytes = readFileSync(args.path);
      if (sha256(bytes) !== args.expectedHash) throw new Error("The local file changed after import. Reimport it before uploading.");
      // The real upload compacts before gzipping (log_compact.rs); the fake only gzips.
      const storedSize = gzipSync(bytes).length;
      const limit = args.maxBytes || 50e6;
      if (storedSize > limit) throw new Error(`${args.name} is ${(storedSize / 1e6).toFixed(1)} MB even compacted (from ${(bytes.length / 1e6).toFixed(1)} MB), over the ${(limit / 1e6).toFixed(1)} MB upload limit. Choose Light upload detail or raise Largest upload in Robot › Team upload.`);
      const already = state.team.some((l) => l.sha256 === args.expectedHash);
      if (!already)
        state.team.push({ name: args.name, sha256: args.expectedHash, size: bytes.length, source: args.expectedHash, sourceSize: bytes.length, storedSize, detail: args.detail, path: args.path, uploaded: new Date().toISOString(), device: state.teamAccount.device, folder: tidyFolder(args.folder) });
      else {
        // The website files an existing recording only if nobody has filed it yet.
        const log = state.team.find((l) => l.sha256 === args.expectedHash);
        log.folder ??= tidyFolder(args.folder);
      }
      return { url: `${origin(args.site)}/logs?log=${args.expectedHash}`, sha256: args.expectedHash, size: bytes.length, storedSize, alreadyUploaded: already };
    }
    if (cmd === "download_team_log") {
      signedIn(args.site);
      const log = state.team.find((l) => l.sha256 === args.sha256);
      if (!log) throw new Error("That recording is no longer in the team library.");
      mkdirSync(incoming, { recursive: true });
      const target = join(incoming, `${args.sha256}.wpilog`);
      copyFileSync(log.path, target);
      return target;
    }
    // 3D models: the robot repo's own (tools/sim/advantagescope), AdvantageScope's folders on this
    // computer, extra test folders and Mayhem's downloads.
    if (cmd === "ascope_assets")
      return [...(args.repo ? [[join(args.repo, "tools/sim/advantagescope"), true]] : []), ...[...homeRoots(), ...ascope.roots, ascopeCache].map((r) => [r, false])].flatMap(([root, team]) => {
        try {
          return readdirSync(root).flatMap((n) => (n.endsWith(".partial") ? [] : (readAsset(join(root, n), basename(root) === "userAssets", team) ?? [])));
        } catch {
          return [];
        }
      });
    // The fake GitHub release: nothing is fetched.
    if (cmd === "ascope_downloads") return ascope.offers;
    if (cmd === "ascope_download") {
      if (!/^(Field3d|Robot)_[A-Za-z0-9]+$/.test(String(args.name ?? ""))) throw new Error("Unknown 3D model.");
      const existing = readAsset(join(ascopeCache, args.name), false);
      if (existing) return existing;
      if (!ascope.offers.some((o) => o.name === args.name)) throw new Error("That 3D model is no longer offered.");
      if (ascope.fail) {
        const error = ascope.fail;
        ascope.fail = "";
        throw new Error(error);
      }
      ascope.downloads.push(args.name);
      mkdirSync(ascopeCache, { recursive: true });
      const real = ascope.source && join(ascope.source, args.name);
      if (real && existsSync(join(real, "config.json"))) {
        mkdirSync(join(ascopeCache, args.name), { recursive: true });
        for (const f of readdirSync(real)) if (f === "config.json" || /^model.*\.glb$/.test(f)) copyFileSync(join(real, f), join(ascopeCache, args.name, f));
      } else writeFakeAscopeAsset(ascopeCache, args.name);
      return readAsset(join(ascopeCache, args.name), false);
    }
    // CTRE Hoot logs (hoot.rs): the fake CTRE index and owlet; nothing is downloaded or run.
    if (cmd === "ctre_license_accepted") return hoot.licenseAccepted;
    if (cmd === "accept_ctre_license") {
      hoot.licenseAccepted = true;
      return null;
    }
    if (cmd === "hoot_convert") {
      if (!hoot.licenseAccepted) throw new Error("Hoot log files cannot be decoded without agreeing to CTRE's end user license agreement.");
      const bytes = args.__raw !== undefined ? Buffer.from(args.__raw, "base64") : readFileSync(args.path);
      if (bytes.length <= 70) throw new Error("The Hoot log file could not be opened: it is too short to be a Hoot log.");
      const compliancy = bytes[70];
      if (compliancy < 6) throw new Error("The Hoot log file is too old to be decoded. Hoot logs must be produced by Phoenix 2024 or later.");
      const build = hoot.builds.filter((b) => b.compliancy === compliancy).sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))[0];
      if (!build) throw new Error(`The Hoot log cannot be decoded: CTRE has no owlet converter for this log's version (compliancy ${compliancy}) on this computer.`);
      const owlet = `owlet-${build.version}-C${compliancy}`;
      if (!existsSync(join(owletDir, owlet))) {
        hoot.downloads.push(owlet);
        mkdirSync(owletDir, { recursive: true });
        writeFileSync(join(owletDir, owlet), "fake owlet");
      }
      const said = bytes.toString("latin1");
      if (said.includes("BADHOOT")) throw new Error("CTRE's owlet converter could not convert this Hoot log: Could not read to end of input file: No such file or directory");
      const id = `mayhem-hoot-${(++hootIds).toString(16).padStart(16, "0")}`;
      const wpilog = fakeOwletWPILog();
      hootWaiting.set(id, wpilog);
      hoot.conversions.push({ owlet, bytes: bytes.length });
      return { id, bytes: wpilog.length, sourceBytes: wpilog.length * 40, skippedBytes: said.includes("DAMAGED") ? 193418 : 0, allPro: !said.includes("NONPRO") };
    }
    if (cmd === "hoot_output") {
      const wpilog = hootWaiting.get(args.id);
      if (!wpilog) throw new Error("That Hoot conversion is gone; open the log again.");
      hootWaiting.delete(args.id);
      return wpilog.toString("base64");
    }
    // Orion camera recordings (cameras.rs): fake Orions from `orion`, real files in <dataDir>/cameras.
    if (cmd === "orion_recordings") {
      return JSON.stringify(listed(orionAt(args.host)));
    }
    if (cmd === "orion_cameras") {
      orionAt(args.host);
      return JSON.stringify(orion.cameras ?? []);
    }
    if (cmd === "orion_export_state") {
      orionAt(args.host);
      return JSON.stringify(exportState());
    }
    if (cmd === "orion_export") {
      const rec = listed(orionAt(args.host)).find((r) => r.id === args.id);
      if (!rec) throw new Error("no such recording");
      if (orion.unavailable) throw new Error(orion.unavailable);
      for (const f of rec.files) f.mp4 ??= f.video.replace(/\.mkv$/, ".mp4");
      orion.exports.push(rec.id);
      return JSON.stringify(exportState());
    }
    if (cmd === "camera_download") {
      orionAt(args.host);
      const rec = JSON.parse(String(args.recording ?? "null"));
      if (!rec || !safeName(rec.id)) throw new Error("That is not an Orion recording id.");
      const names = [];
      for (const f of rec.files ?? []) {
        if (!f.mp4) throw new Error(`Camera ${f.camera} has no MP4 yet; Orion has to convert it first.`);
        names.push(f.mp4, ...[f.index, f.meta].filter(Boolean));
      }
      if (!names.every(safeName)) throw new Error("Orion named a file Mayhem won't write.");
      const key = `${deviceKey(args.device)}__${rec.id}`;
      const dest = join(cameras, key);
      rmSync(dest, { recursive: true, force: true });
      mkdirSync(dest, { recursive: true });
      let bytes = 0;
      for (const n of names) {
        const from = join(orion.dir, rec.id, n);
        if (!existsSync(from)) throw new Error(`Orion wouldn't send ${n}: no such file`);
        copyFileSync(from, join(dest, n));
        bytes += statSync(from).size;
      }
      writeFileSync(join(dest, "recording.json"), JSON.stringify({ ...rec, host: String(args.host).trim(), device: String(args.device ?? "").trim() || "orion", downloadedAt: Date.now() }, null, 2));
      orion.downloads.push(`${args.device}/${rec.id}`);
      const job = `cam${cameraJobs.size + 1}`;
      cameraJobs.set(job, { state: "done", doneBytes: bytes, detail: null });
      return job;
    }
    if (cmd === "camera_job") {
      const job = cameraJobs.get(args.job);
      if (!job) throw new Error("No such download.");
      return job;
    }
    if (cmd === "camera_cancel") return null;
    if (cmd === "camera_list") {
      if (!existsSync(cameras)) return [];
      return readdirSync(cameras)
        .filter((d) => !d.endsWith(".part") && existsSync(join(cameras, d, "recording.json")))
        .map((d) => ({ ...JSON.parse(readFileSync(join(cameras, d, "recording.json"), "utf8")), dir: join(cameras, d), key: d }));
    }
    if (cmd === "camera_frame_times") {
      if (!safeName(args.key) || !safeName(args.index)) throw new Error("That is not a downloaded camera recording.");
      const [head, ...rows] = readFileSync(join(cameras, args.key, args.index), "utf8").trim().split(/\r?\n/);
      const cols = head.split(",").map((c) => c.trim());
      const fi = cols.indexOf("frame_index"),
        mi = cols.indexOf("capture_mono_us");
      const out = [];
      let first = null;
      for (const row of rows) {
        const c = row.split(",");
        const i = Number(c[fi]),
          mono = Number(c[mi]);
        if (!Number.isInteger(i) || !Number.isFinite(mono)) continue;
        first ??= mono;
        while (out.length <= i) out.push(-1);
        out[i] = mono - first;
      }
      return out;
    }
    if (cmd === "camera_delete") {
      if (!safeName(args.key)) throw new Error("That is not a downloaded camera recording.");
      rmSync(join(cameras, args.key), { recursive: true, force: true });
      return null;
    }
    // What the page's mayhem-camera:// URLs load (installBridge routes them here): a file in the cameras folder.
    if (cmd === "__camera_file") {
      const [id, name] = decodeURIComponent(String(args.path ?? "")).split("/");
      if (!safeName(id) || !safeName(name) || !existsSync(join(cameras, id, name))) return null;
      return readFileSync(join(cameras, id, name));
    }
    // Studio's video pane (video.rs): YouTube downloads finish at once with `video.file`; TBA answers from `tba`.
    if (cmd === "video_download") {
      const url = String(args.url ?? "");
      const id = /(?:v=|youtu\.be\/|\/shorts\/|\/embed\/|^)([\w-]{11})(?:[?&#]|$)/.exec(url)?.[1];
      if (!id) throw new Error("That is not a YouTube link.");
      video.downloads.push(url);
      const job = `${id}-${(++videoJobs).toString(16).padStart(12, "0")}`;
      const fail = video.fail;
      video.fail = "";
      videoWaiting.set(job, fail ? { state: "error", progress: 0, detail: fail } : { state: "done", progress: 1, detail: null, file: video.file || MATCH_VIDEO });
      return job;
    }
    if (cmd === "video_status") {
      const job = videoWaiting.get(args.job);
      if (!job) throw new Error("No such download.");
      return { state: job.state, progress: job.progress, detail: job.detail, bytes: job.file ? statSync(job.file).size : null };
    }
    if (cmd === "video_cancel") {
      const job = videoWaiting.get(args.job);
      if (job && job.state !== "done") job.state = "cancelled";
      return null;
    }
    if (cmd === "video_read") {
      const job = videoWaiting.get(args.job);
      if (job?.state !== "done") throw new Error("That video has not finished downloading.");
      return readFileSync(job.file).toString("base64");
    }
    if (cmd === "video_titles") return (args.ids ?? []).map((id) => video.titles[id] ?? null);
    if (cmd === "tba_get") {
      const path = String(args.path ?? "");
      if (!/^(events|event|match)\/[A-Za-z0-9_]+$/.test(path)) throw new Error("Studio only asks The Blue Alliance for events and matches.");
      tba.requests.push(path);
      if (!args.key || (tba.key && args.key !== tba.key)) throw new Error("The Blue Alliance refused the API key. Check it in thebluealliance.com/account.");
      if (!(path in tba.responses)) throw new Error(`The Blue Alliance has nothing at ${path}.`);
      return JSON.stringify(tba.responses[path]);
    }
    if (cmd === "plugin:webview|create_webview_window") {
      windows.push({ label: args.options?.label, url: args.options?.url, title: args.options?.title });
      return null;
    }
    // A season's field for the Changes and Robot pages' 3D views: from the fake release when it offers
    // it, else the real public file (as the desktop app gets it), so the app driver shows the real field.
    if (cmd === "ascope_fetch_field") {
      if (!/^Field3d_[A-Za-z0-9]+$/.test(args.name)) throw new Error(`${args.name} is not an AdvantageScope field asset.`);
      if ([...homeRoots(), ...ascope.roots, ascopeCache].some((r) => existsSync(join(r, args.name, "model.glb")))) return null;
      if (ascope.offers.some((o) => o.name === args.name)) return (await handle("ascope_download", { name: args.name }), null);
      const reply = await fetch(`https://github.com/Mechanical-Advantage/AdvantageScopeAssets/releases/download/archive-v1/${args.name}.zip`);
      if (!reply.ok) throw new Error(`Could not download the field model (${args.name}): HTTP ${reply.status}`);
      const files = unzip(Buffer.from(await reply.arrayBuffer()));
      // Into this run's own folder (Mayhem's downloads on a real computer), so tests never see a real download.
      const partial = join(ascopeCache, `${args.name}.partial`);
      rmSync(partial, { recursive: true, force: true });
      mkdirSync(partial, { recursive: true });
      for (const [name, bytes] of files) writeFileSync(join(partial, name), bytes);
      rmSync(join(ascopeCache, args.name), { recursive: true, force: true });
      renameSync(partial, join(ascopeCache, args.name));
      return null;
    }
    if (cmd === "save_replay_video") {
      writeFileSync(args.path, Buffer.from(args.bytes));
      return null;
    }
    // Studio (studio_io.rs): an export saved where the save dialog said (raw body: u32 path length, path, bytes).
    if (cmd === "studio_save_file") {
      const body = Buffer.from(args.__raw ?? "", "base64");
      const length = body.readUInt32LE(0);
      const path = body.subarray(4, 4 + length).toString("utf8");
      if (!/\.(csv|wpilog|mcap|txt|json|log)$/i.test(path)) throw new Error("Studio saves exports as csv, .wpilog, .mcap, .txt, .json, .log files.");
      writeFileSync(path, body.subarray(4 + length));
      (state.saved ??= []).push(path);
      return null;
    }
    // A robot's Phoenix 6 diagnostics server. Tests run a fake one on this computer (scripts/fake-phoenix.mjs);
    // with none running this fails as a missing robot does.
    if (cmd === "phoenix_request") {
      const address = String(args.address ?? "");
      const host = /:\d+$/.test(address) ? address : `${address}:1250`;
      if (!/^(action=getdevices|action=getsignals&|action=plotpro&)/.test(String(args.query))) throw new Error("Studio only asks the diagnostics server for devices, signals and plot data.");
      try {
        const response = await fetch(`http://${host}/?${args.query}`, { signal: AbortSignal.timeout(Number(args.timeoutMs ?? 3000)) });
        return await response.text();
      } catch {
        throw new Error(`No Phoenix diagnostics server answered at ${address}.`);
      }
    }
    throw new Error(`The test app has no fake for the desktop command "${cmd}". Add it to scripts/desktop-bridge.mjs.`);
  };
}

/** The files of a flat zip (stored or deflated), as AdvantageScope publishes its assets. */
function unzip(zip) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("The downloaded asset is not a valid zip file.");
  const files = [];
  for (let i = 0, at = zip.readUInt32LE(end + 16); i < zip.readUInt16LE(end + 10); i++) {
    const [method, packed, nameLength, local] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20), zip.readUInt16LE(at + 28), zip.readUInt32LE(at + 42)];
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    if (name.endsWith("/")) continue;
    if (/[\\/]/.test(name) || name.startsWith(".")) throw new Error(`The downloaded asset has an unexpected file: ${name}`);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + packed);
    files.push([name, method === 8 ? inflateRawSync(data) : data]);
  }
  return files;
}

/**
 * Installs the bridge on a Playwright page: window.__TAURI_INTERNALS__ calls `handle`.
 * `agents`: let AI agents reach the page through the local agent bridge (off in tests, which have no agent).
 * `bundled`: the field models that ship with the app (/ascope/, scripts/fetch-field-models.mjs). Tests get
 * none unless they say (a folder laid out like public/ascope, e.g. from writeBundledFields), so they never
 * depend on the real models; `true` serves the app's real ones (the app driver). `bundledRequests`: an
 * array that records each request for them.
 */
export async function installBridge(page, handle, { agents = false, bundled, bundledRequests } = {}) {
  if (bundled !== true) await routeBundled(page, bundled, bundledRequests);
  // Orion camera videos (convertFileSrc(…, "mayhem-camera") below): served from the bridge's cameras folder.
  await page.route(/^http:\/\/mayhem-camera\.localhost\//, async (route) => {
    const body = await handle("__camera_file", { path: new URL(route.request().url()).pathname.slice(1) });
    if (!body) return route.fulfill({ status: 404 });
    const webm = body[0] === 0x1a && body[1] === 0x45 && body[2] === 0xdf && body[3] === 0xa3;
    const contentType = webm ? "video/webm" : "video/mp4";
    // Byte ranges, as cameras.rs answers them: the player only seeks in a video it can ask parts of.
    const range = /^bytes=(\d*)-(\d*)$/.exec(route.request().headers().range ?? "");
    if (!range) return route.fulfill({ status: 200, contentType, headers: { "Accept-Ranges": "bytes" }, body });
    const first = range[1] ? Number(range[1]) : Math.max(0, body.length - Number(range[2]));
    const last = range[1] && range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
    if (first >= body.length || last < first) return route.fulfill({ status: 416, headers: { "Content-Range": `bytes */${body.length}` } });
    return route.fulfill({ status: 206, contentType, headers: { "Accept-Ranges": "bytes", "Content-Range": `bytes ${first}-${last}/${body.length}` }, body: body.subarray(first, last + 1) });
  });
  // File bytes cross as base64 in slices: one Playwright message can't carry a 100 MB log.
  const SLICE = 8 * 1024 * 1024;
  const parked = new Map();
  let nextParked = 0;
  await page.exposeFunction("__mayhemInvoke", async (cmd, args) => {
    try {
      const ok = await handle(cmd, args);
      if (typeof ok === "string" && ok.length > SLICE) {
        const id = ++nextParked;
        parked.set(id, ok);
        return { parked: id, length: ok.length };
      }
      return { ok };
    } catch (e) {
      return { error: e?.message ?? String(e) };
    }
  });
  await page.exposeFunction("__mayhemSlice", (id, start, end) => {
    const text = parked.get(id) ?? "";
    if (end >= text.length) parked.delete(id);
    return text.slice(start, end);
  });
  await page.addInitScript(
    ({ agents, SLICE }) => {
      if (localStorage.getItem("mayhem.agent-bridge") === null) localStorage.setItem("mayhem.agent-bridge", agents ? "on" : "off");
      window.__TAURI_INTERNALS__ = {
        invoke: async (cmd, args) => {
          // A raw request body (tauri::ipc::Request) crosses as base64, built in slices to stay in memory.
          if (args instanceof ArrayBuffer || ArrayBuffer.isView(args)) {
            const bytes = args instanceof ArrayBuffer ? new Uint8Array(args) : new Uint8Array(args.buffer, args.byteOffset, args.byteLength);
            const text = [];
            for (let at = 0; at < bytes.length; at += 0x8000) text.push(String.fromCharCode(...bytes.subarray(at, at + 0x8000)));
            args = { __raw: btoa(text.join("")) };
          }
          const reply = await window.__mayhemInvoke(cmd, args);
          // A pop-out window (Studio): the page opens it as the desktop app would open a native one.
          if (cmd === "plugin:webview|create_webview_window" && !("error" in reply)) window.open(args.options.url, args.options.label, "popup,width=960,height=680");
          if ("error" in reply) throw reply.error;
          if (cmd !== "read_log_file" && cmd !== "ascope_model" && cmd !== "hoot_output" && cmd !== "video_read") return reply.ok;
          // Log bytes cross as base64. Decode into one preallocated buffer: Uint8Array.from(atob(…), fn)
          // makes a string per byte and runs the tab out of memory on a 100 MB log.
          const parts = [];
          if ("parked" in reply) for (let at = 0; at < reply.length; at += SLICE) parts.push(await window.__mayhemSlice(reply.parked, at, at + SLICE));
          else parts.push(reply.ok);
          const size = parts.reduce((n, p) => n + (p.length / 4) * 3 - (p.endsWith("==") ? 2 : p.endsWith("=") ? 1 : 0), 0);
          const bytes = new Uint8Array(size);
          let o = 0;
          for (const part of parts) {
            const text = atob(part);
            for (let i = 0; i < text.length; i++) bytes[o++] = text.charCodeAt(i);
          }
          return bytes.buffer;
        },
        transformCallback: () => 1,
        // As Tauri's on Windows: a custom scheme's files load from http://<scheme>.localhost/<path>.
        convertFileSrc: (path, protocol = "asset") => `http://${protocol}.localhost/${encodeURIComponent(path)}`,
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      };
      // listen()'s unlisten calls into the event plugin's own globals.
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    },
    { agents, SLICE },
  );
}

/**
 * Serves the app's bundled field models (/ascope/…) from `dir` (laid out like public/ascope) on `page`,
 * or none (404) without one, and records each request in `requests`.
 */
export async function routeBundled(page, dir, requests = []) {
  await page.route(/\/ascope\//, (route) => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    const file = dir && normalize(decodeURIComponent(path.slice(path.indexOf("/ascope/") + "/ascope/".length)));
    if (!file || file.startsWith("..") || !existsSync(join(dir, file))) return route.fulfill({ status: 404 });
    return route.fulfill({ status: 200, contentType: file.endsWith(".json") ? "application/json" : "application/gzip", body: readFileSync(join(dir, file)) });
  });
  return requests;
}

/**
 * A fake bundled field (scripts/fetch-field-models.mjs's layout: index.json and <name>/<model>.gz) in `dir`:
 * the test field writeFakeAscopeAsset makes, as `name`.
 */
export function writeBundledFields(dir, name = "Field3d_2026FRCFieldV2") {
  writeFakeAscopeAsset(dir, name);
  const folder = join(dir, name);
  const models = readdirSync(folder).filter((f) => f.endsWith(".glb")).sort();
  for (const f of models) {
    writeFileSync(join(folder, `${f}.gz`), gzipSync(readFileSync(join(folder, f))));
    rmSync(join(folder, f));
  }
  const config = JSON.parse(readFileSync(join(folder, "config.json"), "utf8"));
  writeFileSync(join(dir, "index.json"), JSON.stringify({ assets: [{ kind: "field", name, config, models, gzip: true }] }));
  return dir;
}

/** Removes a bridge's data folder (library, downloads). */
export function clearBridgeData(state) {
  rmSync(state.dataDir, { recursive: true, force: true });
}
