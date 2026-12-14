import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";

/** A 10 s log: a robot pose, battery voltage and enabled. */
function matchLog() {
  const log = new LiveLog("match.wpilog");
  const pose = log.entry("/RealOutputs/Odometry/Robot", "struct:Pose2d");
  const voltage = log.entry("/SystemStats/BatteryVoltage", "double");
  const enabled = log.entry("DS:enabled", "boolean");
  for (let i = 0; i <= 500; i++) {
    const t = i * 20_000;
    const s = t / 1e6;
    log.append(pose, t, encodeValue("double[]", [2 + s * 0.5, 4, 0])!);
    log.append(voltage, t, encodeValue("double", 12.5 - s * 0.05)!);
    if (i % 50 === 0) log.append(enabled, t, encodeValue("boolean", s >= 1 && s < 9)!);
  }
  return Buffer.from(log.bytes());
}

const LOG = matchLog();
const SHA = createHash("sha256").update(LOG).digest("hex");
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".webp": "image/webp", ".woff2": "font/woff2" };
/** What the team site's vendor script writes into the web Studio's index.html. */
const SITE_META = '<meta name="mayhem-studio:cloud" content="/api/robot-logs"><meta name="mayhem-studio:back" content="/logs|Robot logs"><meta name="mayhem-studio:login" content="/login">';

let dist = "";
let server: Server;
let origin = "";

/** The built web Studio, served twice: plain at /plain/, and as the team site serves it at /studio/ with a fake
 * robot-log API (signed in when the `team` cookie is set). */
test.beforeAll(async () => {
  test.setTimeout(120_000);
  dist = mkdtempSync(join(tmpdir(), "studio-web-"));
  execFileSync("npx", ["vite", "build", "--config", "vite.studio.config.ts", "--outDir", dist, "--logLevel", "error"], { stdio: "inherit" });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const signedIn = /(?:^|;\s*)team=1/.test(req.headers.cookie ?? "");
    const json = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (url.pathname === "/api/robot-logs") {
      if (!signedIn) return json(401, { error: "Team sign-in or a device token is required" });
      return json(200, { logs: [{ sha256: SHA, name: "qual-12.wpilog", size: LOG.length, created_at: "2026-03-14T18:00:00Z", device: { name: "Robot" } }], next: null });
    }
    if (url.pathname === `/api/robot-logs/${SHA}/file`) return signedIn ? json(200, { url: `/blob/${SHA}`, name: "qual-12.wpilog" }) : json(401, { error: "Sign in" });
    if (url.pathname === `/blob/${SHA}` || url.pathname === "/files/match.wpilog") return res.writeHead(200, { "content-type": "application/octet-stream", "content-length": LOG.length }).end(LOG);
    const site = url.pathname.startsWith("/studio/");
    if (!site && !url.pathname.startsWith("/plain/")) return res.writeHead(404).end();
    const file = normalize(url.pathname.replace(/^\/(studio|plain)\//, "") || "index.html");
    if (file.startsWith("..")) return res.writeHead(400).end();
    try {
      let body: Buffer | string = readFileSync(join(dist, file));
      if (file === "index.html" && site) body = body.toString().replace("<!-- mayhem-studio:host -->", SITE_META);
      res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

test.afterAll(() => {
  server?.close();
  if (dist) rmSync(dist, { recursive: true, force: true });
});

test("web Studio opens logs by URL and from the team site's library, without the agent bridge", async ({ page, context }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const sockets: string[] = [];
  page.on("websocket", (ws) => sockets.push(ws.url()));

  // Plain build: a log by URL, downloaded and opened; no team library.
  await page.goto(`${origin}/plain/index.html?url=${encodeURIComponent("/files/match.wpilog")}`);
  await expect(page.getByLabel("Library").getByText("match.wpilog")).toBeVisible();
  await expect(page.getByRole("region", { name: "Line graph", exact: true })).toContainText("SystemStats/BatteryVoltage");
  await expect(page.getByRole("region", { name: "Team logs" })).toHaveCount(0);

  // Light/dark toggle, remembered for the next visit.
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  expect(await theme()).toBe("dark");
  await page.reload();
  expect(await theme()).toBe("dark");
  await page.getByRole("button", { name: "Switch to light mode" }).click();
  expect(await theme()).toBe("light");

  // On the team site, signed out: the library asks to sign in, coming back to this page.
  await page.goto(`${origin}/studio/index.html`);
  const team = page.getByRole("region", { name: "Team logs" });
  await expect(team).toContainText("Team sign-in or a device token is required");
  await expect(team.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login?next=%2Fstudio%2Findex.html");
  await expect(page.getByRole("link", { name: "Robot logs" })).toHaveAttribute("href", "/logs");

  // Signed in: the team's logs list, and one opens with its id in the address bar.
  await context.addCookies([{ name: "team", value: "1", url: origin }]);
  await team.getByRole("button", { name: "Refresh team logs" }).click();
  await team.getByRole("button", { name: /qual-12\.wpilog/ }).click();
  await expect(page.getByLabel("Library").getByText("qual-12.wpilog").first()).toBeVisible();
  await expect(page.getByRole("region", { name: "2D field", exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`\\?log=${SHA}$`));
  await expect(team.getByRole("button", { name: /qual-12\.wpilog/ })).toHaveAttribute("aria-current", "true");

  // The site's "Open in Studio" link: ?log=<sha256> opens that log straight away.
  await page.goto(`${origin}/studio/index.html?log=${SHA}`);
  await expect(page.getByRole("region", { name: "Line graph", exact: true })).toContainText("SystemStats/BatteryVoltage");

  expect(sockets.filter((u) => u.includes(":47820"))).toEqual([]);
  expect(errors).toEqual([]);
});
