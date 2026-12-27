// Sim proof runner for the CLI/MCP: the same steps as the desktop app (app/src-tauri/src/review_sim.rs).
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { constants } from "node:fs";
import { chmod, copyFile, cp, mkdir, readdir, readFile, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { availableParallelism, freemem, homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseWPILog } from "../app/src/suite/core/wpilog.ts";
import { WORKTREE } from "../app/src/suite/core/review/report.ts";

const run = promisify(execFile);
const git = async (repo, args) => (await run("git", ["-C", repo, ...args], { maxBuffer: 64 << 20 })).stdout;
export const PROBE = fileURLToPath(new URL("../app/src/suite/core/review/probe.cpp", import.meta.url));
const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);
const platformOf = (os) => (os === "darwin" ? ["Osxuniversal", "osxuniversal"] : os === "win32" ? ["Windowsx86-64", "windowsx86-64"] : ["Linuxx86-64", "linuxx86-64"]);
const buildGradle = (src) => {
  try {
    return readFileSync(join(src, "build.gradle"), "utf8");
  } catch {
    return "";
  }
};
/** The project's desktop test program, as its build.gradle names it: `frcUserProgramTest` in WPILib 2026's template, `wpilibUserProgramCatch2Test` in 2027's. */
const testSuite = (src) => /(\w+)\s*\(GoogleTestTestSuiteSpec\)/.exec(buildGradle(src))?.[1] ?? "frcUserProgramTest";
/** The Gradle task that builds it. */
export const installTask = (src, os = process.platform) => {
  const suite = testSuite(src);
  return `install${suite[0].toUpperCase()}${suite.slice(1)}${platformOf(os)[0]}ReleaseGoogleTestExe`;
};
/** Runs only the probe: GoogleTest (WPILib 2026) and Catch2 (2027) pick tests differently. */
export const probeFilter = (src) => (buildGradle(src).includes("deps.catch2") ? "MayhemReviewProbe.Scenario" : "--gtest_filter=MayhemReviewProbe.*");
const installDir = (src) => join(src, "build/install", testSuite(src));
/** Where Gradle installs the probe program. On Windows the install folder holds a .bat launcher; the program is beside its DLLs in lib. */
export const exePath = (src, os = process.platform) =>
  join(installDir(src), platformOf(os)[1], "release", ...(os === "win32" ? ["lib", `${testSuite(src)}.exe`] : [testSuite(src)]));

const wpilibRoots = () => [
  join(homedir(), "wpilib"),
  join(homedir(), ".local/share/wpilib"),
  ...(process.platform === "win32" ? [join(process.env.PUBLIC ?? "C:\\Users\\Public", "wpilib")] : []),
];
/** The JDK WPILib installed for the project's year (each year's Gradle needs its own: 17 in 2026, 25 in 2027), or the newest one. */
export async function javaHome(src, roots = wpilibRoots()) {
  if (process.env.JAVA_HOME) return process.env.JAVA_HOME;
  const installs = [];
  for (const root of roots) for (const name of await readdir(root).catch(() => [])) if (existsSync(join(root, name, "jdk"))) installs.push({ name, jdk: join(root, name, "jdk") });
  installs.sort((a, b) => (a.name < b.name ? 1 : -1));
  const year = /GradleRIO["']\s+version\s+["'](20\d\d)/.exec(buildGradle(src))?.[1];
  return (installs.find((i) => year && i.name.startsWith(year)) ?? installs[0])?.jdk;
}

const PROBE_PATH = "src/test/cpp/MayhemReviewProbe.cpp";

/**
 * Copies `paths` (relative to `from`) into `to`, rewriting only files whose content changed so
 * Gradle stays incremental, and deletes files an earlier sync copied that are gone now (`manifest`
 * lists them). Returns whether anything changed; without a manifest, always true.
 */
export async function syncFiles(from, paths, to, manifest) {
  const before = await readFile(manifest, "utf8").catch(() => null);
  let changed = before === null;
  const synced = [];
  for (const path of paths) {
    if (path === PROBE_PATH) continue; // written separately
    const text = await readFile(join(from, path)).catch(() => null);
    if (!text) continue;
    synced.push(path);
    const dest = join(to, path);
    if ((await readFile(dest).catch(() => null))?.equals(text)) continue;
    changed = true;
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, text);
    await stat(join(from, path)).then((s) => chmod(dest, s.mode), () => {});
  }
  const kept = new Set(synced);
  for (const gone of (before ?? "").split("\0").filter((p) => p && !kept.has(p))) {
    if (await unlink(join(to, gone)).then(() => true, () => false)) changed = true;
  }
  await mkdir(to, { recursive: true });
  await writeFile(manifest, synced.join("\0"));
  return changed;
}

async function writeProbe(src, probe) {
  const path = join(src, PROBE_PATH);
  if ((await readFile(path, "utf8").catch(() => null)) === probe) return;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, probe);
}

/** Copies a commit's files into `dest`. */
async function exportRevision(root, rev, dest) {
  await mkdir(dest, { recursive: true });
  await new Promise((done, fail) => {
    const archive = spawn("git", ["-C", root, "archive", "--format=tar", rev]);
    // `-f -`: without it tar may read a tape device instead of the pipe.
    const tar = spawn("tar", ["-x", "-f", "-", "-C", dest]);
    archive.stdout.pipe(tar.stdin);
    tar.on("close", (code) => (code ? fail(new Error(`Could not export ${rev}`)) : done()));
    archive.on("error", fail);
    tar.on("error", fail);
    tar.stdin.on("error", () => {}); // tar gave up; its exit code says so
  });
}

/**
 * Holds `<dir>/lock` while building in a folder the app and the CLI share (creating a folder is
 * atomic); returns the release. A lock older than any build is left over from a crash.
 */
async function lockDir(dir) {
  const STALE = 20 * 60 * 1000, lock = join(dir, "lock"), start = Date.now();
  await mkdir(dir, { recursive: true });
  for (;;) {
    try {
      await mkdir(lock);
      return () => rmdir(lock).catch(() => {});
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const age = await stat(lock).then((s) => Date.now() - s.mtimeMs, () => 0);
      if (age > STALE) await rmdir(lock).catch(() => {});
      else if (Date.now() - start > STALE) throw new Error(`Another sim proof has been building in ${dir} for too long.`);
      else await new Promise((r) => setTimeout(r, 500));
    }
  }
}

/**
 * Compilers to run at once. Each robot-code compile takes about 0.5–1 GB, so one per core can run a
 * 16-core, 12 GB computer out of memory; keep 1.5 GB of RAM per compiler.
 */
// Free memory, not total: a busy laptop sized from total RAM swaps itself to a standstill.
export const buildWorkers = (memory = freemem(), cores = availableParallelism()) => Math.max(1, Math.min(cores, Math.floor(memory / 1.5e9)));

async function gradleBuild(src, sha) {
  const java = await javaHome(src);
  const env = { ...process.env, MAYHEM_BUILD_SHA: sha, MAYHEM_BUILD_BRANCH: "sim proof", ...(java ? { JAVA_HOME: java } : {}) };
  const gradlew = process.platform === "win32" ? "gradlew.bat" : "./gradlew";
  if (!existsSync(join(src, gradlew))) throw new Error(`No Gradle wrapper (${gradlew}) at the top of the robot repository: the sim proof builds from ${src}.`);
  const task = installTask(src);
  let log = "";
  for (const offline of [true, false]) {
    try {
      const args = [task, "-q", `--max-workers=${buildWorkers()}`, ...(offline ? ["--offline"] : [])];
      // Windows runs a .bat only through cmd.exe (Node refuses to spawn one directly), by its full path.
      const [file, argv] = process.platform === "win32" ? ["cmd.exe", ["/d", "/c", join(src, gradlew), ...args]] : [gradlew, args];
      const out = await run(file, argv, { cwd: src, env, maxBuffer: 64 << 20 });
      log = out.stdout + out.stderr;
      if (existsSync(exePath(src))) return;
    } catch (e) {
      log = `${e.stdout ?? ""}${e.stderr ?? e.message}`;
    }
  }
  throw new Error(`The robot code did not build:\n${log.split("\n").slice(-40).join("\n")}`);
}

/** Marks a sim folder as in use now, so a prune elsewhere leaves it alone. */
async function touch(dir) {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "used"), "");
}

/**
 * Keeps the sim cache small (same rules as the desktop app): marks `dir` used, keeps the 4 most
 * recently used commit builds, deletes anything unused for 10 days. Folders used in the last two
 * hours are never deleted: another proof (the app or another CLI run) may be building in them.
 */
async function prune(dir) {
  const KEEP = 4, MAX_AGE = 10 * 24 * 3600 * 1000, BUSY = 2 * 3600 * 1000;
  await touch(dir);
  const root = dirname(dir);
  const entries = [];
  for (const name of await readdir(root).catch(() => [])) {
    const path = join(root, name);
    if (path === dir) continue;
    if (!(await stat(path).then((s) => s.isDirectory(), () => false))) continue;
    // A folder without the mark is still being set up: its own age counts.
    const used = await stat(join(path, "used")).catch(() => stat(path)).then((s) => s.mtimeMs, () => 0);
    // One per repo, not per commit: kept until unused for MAX_AGE.
    entries.push({ path, used, worktree: name.startsWith("worktree-") || name.startsWith("build-") });
  }
  entries.sort((a, b) => b.used - a.used);
  let kept = 1;
  for (const e of entries) {
    const age = Date.now() - e.used;
    if (age < BUSY) {
      if (!e.worktree) kept++;
    } else if (age > MAX_AGE || (!e.worktree && kept >= KEEP)) await rm(e.path, { recursive: true, force: true });
    else if (!e.worktree) kept++;
  }
}

/** A SimRunner (core/review/simproof.ts) for a robot repo on this computer. */
export async function nodeRunner(repo) {
  const root = (await git(repo, ["rev-parse", "--show-toplevel"])).trim();
  const probe = await readFile(PROBE, "utf8");
  return {
    async prepare(rev) {
      const sha = rev === WORKTREE ? WORKTREE : (await git(root, ["rev-parse", "--verify", `${rev}^{commit}`])).trim();
      const dir = join(homedir(), ".mayhem/review-sim", rev === WORKTREE ? `worktree-${hash(root)}` : sha);
      const src = join(dir, "src"), stamp = join(dir, "probe.sha");
      const ready = async () => existsSync(exePath(src)) && (await readFile(stamp, "utf8").catch(() => "")) === hash(probe);
      await touch(dir);
      if (rev === WORKTREE) {
        // Built in place, incrementally. Same files as last time: keep the build and its runs.
        const paths = (await git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])).split("\0").filter(Boolean);
        const changed = await syncFiles(root, paths, src, join(dir, "files"));
        if (!changed && (await ready())) {
          await prune(dir);
          return { dir, cached: true };
        }
        await rm(stamp, { force: true });
        // Earlier runs of the working tree came from other code.
        await rm(join(dir, "runs"), { recursive: true, force: true });
        await writeProbe(src, probe);
        await gradleBuild(src, sha);
        await writeFile(stamp, hash(probe));
        await prune(dir);
        return { dir, cached: false };
      }
      if (await ready()) {
        await prune(dir);
        return { dir, cached: true };
      }
      await rm(stamp, { force: true });
      await exportRevision(root, sha, src);
      // Compile in the repo's one commit build folder, where only the files that differ from the
      // last commit built are recompiled (Gradle's C++ builds track absolute paths, so a fresh
      // folder is a full build), then copy the program next to this commit's files.
      const shared = join(homedir(), ".mayhem/review-sim", `build-${hash(root)}`), sharedSrc = join(shared, "src");
      const release = await lockDir(shared);
      try {
        await touch(shared);
        const paths = (await git(root, ["ls-tree", "-r", "-z", "--name-only", sha])).split("\0").filter(Boolean);
        await syncFiles(src, paths, sharedSrc, join(shared, "files"));
        await writeProbe(sharedSrc, probe);
        await gradleBuild(sharedSrc, sha);
        await rm(installDir(src), { recursive: true, force: true });
        await cp(installDir(sharedSrc), installDir(src), { recursive: true, mode: constants.COPYFILE_FICLONE });
        // The build stamp the robot logs at boot (written by the build, not committed).
        const buildJson = "src/main/deploy/mayhem-build.json";
        if (existsSync(join(sharedSrc, buildJson))) await copyFile(join(sharedSrc, buildJson), join(src, buildJson)).catch(() => {});
      } finally {
        await release();
      }
      await writeProbe(src, probe);
      await writeFile(stamp, hash(probe));
      await prune(dir);
      return { dir, cached: false };
    },
    async run(dir, id, scenario) {
      const src = join(dir, "src"), out = join(dir, "runs", id), input = join(out, "scenario.json");
      if (!existsSync(exePath(src))) throw new Error(`The sim build in ${dir} is gone (cleaned up by another proof?). Run the sim proof again.`);
      await touch(dir);
      const find = async () => (await readdir(out).catch(() => [])).find((f) => f.endsWith(".wpilog"));
      if ((await readFile(input, "utf8").catch(() => null)) === scenario && existsSync(join(out, "done"))) {
        const log = await find();
        return { log: log && join(out, log), result: await readFile(join(out, "result.json"), "utf8").catch(() => null), ok: true, output: "" };
      }
      await rm(out, { recursive: true, force: true });
      await mkdir(out, { recursive: true });
      await writeFile(input, scenario);
      let output = "", ok = true;
      try {
        const r = await run(exePath(src), [probeFilter(src)], {
          cwd: src,
          maxBuffer: 64 << 20,
          env: { ...process.env, ROBOT_DEPLOY_DIR: join(src, "src/main/deploy"), ROBOT_LOG_DIR: out, MAYHEM_SCENARIO: input, MAYHEM_RESULT: join(out, "result.json") },
        });
        output = r.stdout + r.stderr;
        await writeFile(join(out, "done"), "");
      } catch (e) {
        ok = false;
        output = `${e.stdout ?? ""}${e.stderr ?? e.message}`;
      }
      const log = await find();
      return { log: log && join(out, log), result: await readFile(join(out, "result.json"), "utf8").catch(() => null), ok, output: output.split("\n").slice(-30).join("\n") };
    },
    async readLog(path) {
      const buffer = await readFile(path);
      // Agents read whole logs; Node has room for far more samples than the app window.
      return parseWPILog(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength), path.split("/").pop(), { maxSamples: 10_000_000 });
    },
  };
}

/**
 * A live sim session: the robot program built with the probe, kept running on stepped time, driven
 * one request at a time over stdin (probe.cpp, MAYHEM_SESSION). Each request is
 * `{ steps: [probe steps], read?, topics?, devices? }`; the reply is the robot's state after them.
 */
export async function simSession(repo, { rev = WORKTREE, ...options } = {}) {
  const runner = await nodeRunner(repo);
  const { dir, cached } = await runner.prepare(rev);
  return Object.assign(await openSession(dir, options), { cached });
}

/** Starts a live session on a sim folder `prepare` built (the desktop app's sim_session_start). */
export async function openSession(dir, { alliance = "blue", field = true, steps = [] } = {}) {
  const src = join(dir, "src"), id = `session-${Date.now().toString(36)}-${process.pid}`, out = join(dir, "sessions", id), input = join(out, "scenario.json");
  await mkdir(out, { recursive: true });
  await writeFile(input, JSON.stringify({ alliance, field, steps }));
  const child = spawn(exePath(src), [probeFilter(src)], {
    cwd: src,
    env: { ...process.env, ROBOT_DEPLOY_DIR: join(src, "src/main/deploy"), ROBOT_LOG_DIR: out, MAYHEM_SCENARIO: input, MAYHEM_RESULT: join(out, "result.json"), MAYHEM_SESSION: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let tail = "", buffer = "", exited = null;
  const waiting = [];
  const note = (text) => (tail = (tail + text).split("\n").slice(-40).join("\n"));
  // A program that ended or closed its input: "close" below answers whoever is waiting.
  child.stdin.on("error", () => {});
  child.stderr.setEncoding("utf8").on("data", note);
  child.stdout.setEncoding("utf8").on("data", (d) => {
    buffer += d;
    let i;
    while ((i = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      if (line.startsWith("@@mayhem ")) waiting.shift()?.resolve(JSON.parse(line.slice(9)));
      else note(line + "\n");
    }
  });
  // A program that can't start (not built, or not executable) fails the start instead of the process.
  child.on("error", (e) => {
    note(`${e.message}\n`);
    if (exited === null) exited = -1;
    for (const w of waiting.splice(0)) w.reject(new Error(`The simulation could not start: ${e.message}`));
  });
  const closed = new Promise((done) => child.on("close", (code) => {
    exited = code;
    for (const w of waiting.splice(0)) w.reject(new Error(`The simulation exited (code ${code}).\n${tail}`));
    done(code);
  }));
  const next = (timeoutMs) =>
    new Promise((resolve, reject) => {
      if (exited !== null) return reject(new Error(`The simulation has exited (code ${exited}).\n${tail}`));
      const timer = setTimeout(() => reject(new Error(`The simulation did not answer within ${timeoutMs / 1000} s.\n${tail}`)), timeoutMs);
      waiting.push({ resolve: (v) => (clearTimeout(timer), resolve(v)), reject: (e) => (clearTimeout(timer), reject(e)) });
    });
  const findLog = async () => (await readdir(out).catch(() => [])).filter((f) => f.endsWith(".wpilog")).map((f) => join(out, f))[0];
  const first = await next(180_000).catch((e) => {
    child.kill("SIGKILL"); // nobody holds the session yet, so nothing else could end it
    throw e;
  });
  let queue = Promise.resolve();
  return {
    id,
    dir: out,
    first,
    /** Runs one request; requests run in order. */
    request(req, timeoutMs = 300_000) {
      const run = queue.then(() => {
        const reply = next(timeoutMs);
        child.stdin.write(JSON.stringify(req) + "\n");
        return reply;
      });
      queue = run.catch(() => {});
      return run;
    },
    /** Ends the program (it disables the robot and closes its log); returns the log and the probe's result. */
    async stop() {
      if (exited === null) {
        child.stdin.write(JSON.stringify({ quit: true }) + "\n");
        child.stdin.end();
        const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
        await closed;
        clearTimeout(timer);
      }
      return { log: await findLog(), result: JSON.parse(await readFile(join(out, "result.json"), "utf8").catch(() => "null")), exitCode: exited };
    },
    get running() {
      return exited === null;
    },
    logPath: findLog,
  };
}
