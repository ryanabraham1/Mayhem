// @vitest-environment node
import { execFileSync, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { exePath, openSession } from "../../scripts/review-sim.mjs";

const directory = await mkdtemp(join(tmpdir(), "mayhem-session-"));
afterAll(() => rm(directory, { recursive: true, force: true }));

const executable = async (path: string, text: string) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  await chmod(path, 0o755);
};
/** A sim folder whose robot program is a Node script. */
const simFolder = async (name: string, program: string) => {
  await executable(exePath(join(directory, name, "src")), `#!${process.execPath}\n${program}`);
  return join(directory, name);
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** A robot program that answers every request and ends when its input does. */
const ROBOT = `
require("node:fs").writeFileSync(process.env.MAYHEM_RESULT + ".pid", String(process.pid));
console.log('@@mayhem {"time":0}');
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  if (JSON.parse(line).quit) process.exit(0);
  console.log('@@mayhem {"time":1}');
}).on("close", () => process.exit(0));
`;

// The stand-in programs are scripts, which only Unix starts by their first line.
describe.skipIf(process.platform === "win32")("live sim sessions", () => {
  it("reads replies whose characters arrive in two pieces", async () => {
    const dir = await simFolder(
      "split",
      `const reply = Buffer.from('@@mayhem {"mode":"40°"}\\n'), cut = reply.indexOf(0xc2) + 1;
       process.stdout.write(reply.subarray(0, cut));
       setTimeout(() => process.stdout.write(reply.subarray(cut)), 200);
       process.stdin.on("end", () => process.exit(0)).resume();`,
    );
    const session = await openSession(dir);
    expect(session.first).toEqual({ mode: "40°" });
    await session.stop();
  });

  it("reports a robot program that stops listening instead of taking this process down", async () => {
    const dir = await simFolder("deaf", `console.log('@@mayhem {"time":0}'); require("node:fs").closeSync(0); setTimeout(() => process.exit(3), 500);`);
    const session = await openSession(dir);
    await new Promise((done) => setTimeout(done, 200));
    await expect(session.request({ steps: [] })).rejects.toThrow(/exited \(code 3\)/);
  });

  it("builds a commit whatever tape device is set, and ends its sessions when the agent hangs up", async () => {
    const repo = join(directory, "repo"), home = join(directory, "home");
    const program = exePath(".");
    await executable(join(repo, "gradlew"), `#!/bin/sh\nmkdir -p ${dirname(program)}\ncp robot.js ${program}\nchmod +x ${program}\n`);
    await executable(join(repo, "robot.js"), `#!${process.execPath}\n${ROBOT}`);
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { stdio: "pipe" });
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "robot");
    await mkdir(home, { recursive: true });

    const script = fileURLToPath(new URL("../../scripts/mayhem.mjs", import.meta.url));
    const env = { ...process.env, HOME: home, JAVA_HOME: home, TAPE: join(directory, "no-tape"), MAYHEM_BRIDGE_PORT: "47893" };
    const server = spawn(process.execPath, [script, "mcp"], { env, stdio: ["pipe", "pipe", "inherit"] });
    try {
      const reply = new Promise<string>((done) => server.stdout.setEncoding("utf8").on("data", done));
      server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "sim_start", arguments: { repo, rev: "HEAD" } } }) + "\n");
      const { result } = JSON.parse(await reply);
      expect(result).not.toHaveProperty("isError");
      const { session } = JSON.parse(result.content[0].text);
      const sha = git("rev-parse", "HEAD").toString().trim();
      const pid = Number(await readFile(join(home, ".mayhem/review-sim", sha, "sessions", session, "result.json.pid"), "utf8"));
      expect(alive(pid)).toBe(true);

      const closed = new Promise((done) => server.on("close", done));
      server.stdin.end();
      const ended = await Promise.race([closed.then(() => true), new Promise((done) => setTimeout(() => done(false), 5000))]);
      if (alive(pid)) process.kill(pid, "SIGKILL");
      expect(ended).toBe(true);
    } finally {
      server.kill("SIGKILL");
    }
  }, 30_000);
});
