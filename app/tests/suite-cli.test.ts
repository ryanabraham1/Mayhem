// @vitest-environment node
import { execFile, execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, expect, it } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execute } from "../../scripts/mayhem.mjs";
import { sampleProject } from "../src/suite/core/sample";
const directory = await mkdtemp(join(tmpdir(), "mayhem-cli-"));
const path = join(directory, "robot.json");
await writeFile(path, JSON.stringify(sampleProject));
afterAll(() => rm(directory, { recursive: true, force: true }));
it("exposes complete path playback and deliberate full-routine callback results to agents", async () => {
  expect(await execute("simulate_auto", { path, mode: "path" })).toMatchObject({
    status: "completed",
    mode: "path",
  });
  expect(
    await execute("simulate_auto", {
      path,
      signals: { pieceDetected: true, shooterReady: true, shotComplete: true },
    }),
  ).toMatchObject({ status: "failed", mode: "routine" });
  expect(
    await execute("simulate_auto", {
      path,
      signals: { pieceDetected: true, shooterReady: true, shotComplete: true },
      actions: { "intake.acquire": "succeeded", "shooter.fire": "succeeded" },
    }),
  ).toMatchObject({ status: "completed", mode: "routine" });
  await expect(
    execute("simulate_auto", { path, mode: "skip-everything" }),
  ).rejects.toThrow(/mode/);
  await expect(
    execute("simulate_auto", { path, actions: { typo: "succeeded" } }),
  ).rejects.toThrow(/Invalid action/);
});
it("keeps agent writes revision checked and rejects stale saves without changing the file", async () => {
  const first = await execute("save_project", {
    path,
    project: sampleProject,
    expectedRevision: 0,
  });
  expect(first.revision).toBe(1);
  await expect(
    execute("save_project", {
      path,
      project: sampleProject,
      expectedRevision: 0,
    }),
  ).rejects.toThrow(/Revision conflict/);
  expect(await execute("inspect_project", { path })).toMatchObject({
    revision: 1,
  });
});
it("returns a compact analyze_log summary and supports channel/time queries", async () => {
  const log = join(directory, "recording.json");
  const samples = (v: (i: number) => number) =>
    Array.from({ length: 200 }, (_, i) => ({ time: i * 0.1, value: v(i) }));
  await writeFile(
    log,
    JSON.stringify({
      name: "t",
      duration: 20,
      warnings: [],
      channels: [
        { name: "/Robot/Battery", type: "double", samples: samples(() => 12) },
        {
          name: "/Arm/supplyCurrent",
          type: "double",
          samples: samples((i) => i),
        },
      ],
    }),
  );
  const summary: any = await execute("analyze_log", { path: log });
  expect(summary.channels).toBeUndefined();
  expect(summary.channelOverview.total).toBe(2);
  const q: any = await execute("analyze_log", {
    path: log,
    channels: ["arm"],
    from: 5,
    to: 10,
    maxSamples: 4,
  });
  expect(q.query.matched).toBe(1);
  expect(q.query.channels[0]).toMatchObject({ min: 50, max: 100 });
  expect(q.query.channels[0].series.length).toBeLessThanOrEqual(4);
  const full: any = await execute("analyze_log", { path: log, detail: "full" });
  expect(full.channels).toHaveLength(2);
});

it("diagnoses a log and compares it with the run after a fix", async () => {
  const write = async (name: string, hunting: boolean) => {
    const file = join(directory, name);
    const t = Array.from({ length: 500 }, (_, i) => i * 0.02);
    const velocity = (time: number) => (time < 1 ? 0 : 50 + (hunting ? 5 * Math.sin(2 * Math.PI * 3 * time) : 0));
    await writeFile(file, JSON.stringify({
      name, duration: 10, warnings: [],
      channels: [
        { name: "/RealOutputs/Shooter/reqVelocity", type: "double", samples: t.map((time) => ({ time, value: 50 })) },
        { name: "/Shooter/velocity", type: "double", samples: t.map((time) => ({ time, value: velocity(time) })) },
      ],
    }));
    return file;
  };
  const before = await write("before.json", true);
  const after = await write("after.json", false);
  const d: any = await execute("log_diagnose", { path: before });
  expect(d.findings.map((f: any) => f.id)).toContain("tracking-oscillates:/RealOutputs/Shooter/reqVelocity");
  const c: any = await execute("log_compare", { before, after });
  expect(c).toMatchObject({ verdict: "improved", new: [] });
  expect(c.fixed.map((f: any) => f.id)).toContain("tracking-oscillates:/RealOutputs/Shooter/reqVelocity");
});

it("starts the supported MCP entry with native Node, outside Vitest's resolver", () => {
  const script = fileURLToPath(
    new URL("../../scripts/mayhem.mjs", import.meta.url),
  );
  const requests = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
  ];
  const output = execFileSync(process.execPath, [script, "mcp"], {
    encoding: "utf8",
    // Fails instead of hanging the run if the server stays alive after its input ends.
    timeout: 20_000,
    input: requests.map((r) => JSON.stringify(r)).join("\n") + "\n",
  });
  const responses = output
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(responses[0].result.serverInfo.name).toBe("mayhem-suite");
  expect(
    responses[1].result.tools.some(
      (t: { name: string }) => t.name === "simulate_auto",
    ),
  ).toBe(true);
});
it("open_in_app validates the file before handing it to the desktop app", async () => {
  const bad = join(directory, "bad.mayhem.json");
  await writeFile(bad, JSON.stringify({ ...sampleProject, routines: "nope" }));
  await expect(execute("open_in_app", { path: bad })).rejects.toThrow(/Not opened; the project is invalid/);
  // A missing app fails loudly (never opens the user's real app from a test).
  if (process.platform === "darwin")
    await expect(execute("open_in_app", { path, app: "No Such Mayhem App 3256" })).rejects.toThrow(/No Such Mayhem App|Unable to find/);
});
it("drives the window --app names, whichever app command it follows", async () => {
  const port = 47894, tokenFile = join(directory, "bridge.json");
  const env = { ...process.env, MAYHEM_BRIDGE_PORT: String(port), MAYHEM_BRIDGE_TOKEN_FILE: tokenFile };
  const url = new URL("../../scripts/", import.meta.url);
  // The hub another agent's MCP server runs, in its own process: the token file is chosen when it loads.
  const hub = spawn(process.execPath, ["-e", `import(${JSON.stringify(new URL("agent-bridge.mjs", url).href)}).then(async ({ AgentBridge }) => { await new AgentBridge().ensure(); console.log("ready"); setInterval(() => {}, 1000); })`], { env });
  const windows: WebSocket[] = [];
  try {
    await new Promise((done) => hub.stdout.once("data", done));
    for (const app of ["older", "newer"]) {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/app`);
      windows.push(socket);
      socket.onmessage = (event) => {
        const call = JSON.parse(String(event.data));
        socket.send(JSON.stringify({ type: "result", id: call.id, result: call.method === "commands" ? [{ name: `${app}.go` }] : { app } }));
      };
      await new Promise((done) => (socket.onopen = done));
      socket.send(JSON.stringify({ type: "hello", app }));
      await new Promise((done) => setTimeout(done, 100));
    }
    const app = async (...args: string[]) => JSON.parse((await promisify(execFile)(process.execPath, [fileURLToPath(new URL("mayhem.mjs", url)), "app", ...args], { env })).stdout);
    expect(await app("snapshot")).toEqual({ app: "newer" });
    expect(await app("snapshot", "--app", "1")).toEqual({ app: "older" });
    expect(await app("commands", "--app", "1")).toEqual([{ name: "older.go" }]);
    expect(await app("do", "x", "{}", "--app", "1")).toEqual({ app: "older" });
    // A window that isn't there is an error, not the newest window.
    await expect(app("snapshot", "--app", "7")).rejects.toThrow(/No open window 7/);
    await expect(app("snapshot", "--app", "older")).rejects.toThrow(/--app needs a window's index/);
    await expect(app("snapshot", "--app")).rejects.toThrow(/--app needs a window's index/);
  } finally {
    for (const socket of windows) socket.close();
    hub.kill();
  }
}, 30_000);
