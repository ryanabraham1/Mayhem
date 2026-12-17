import { gzipSync } from "node:zlib";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";
import { writeBundledFields } from "../../scripts/desktop-bridge.mjs";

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
let fields = "";
let server: Server;
let origin = "";
/** Every request for the field models that ship with Studio (ascope/…). */
const fieldRequests: string[] = [];

/** The built web Studio, served twice: plain at /plain/, and as the team site serves it at /studio/ with a fake
 * robot-log API (signed in when the `team` cookie is set). */
test.beforeAll(async () => {
  test.setTimeout(120_000);
  dist = mkdtempSync(join(tmpdir(), "studio-web-"));
  // The build ships the real season fields; the test serves a small fake in their place.
  fields = writeBundledFields(mkdtempSync(join(tmpdir(), "studio-web-fields-")));
  execFileSync(process.execPath, [join("node_modules", "vite", "bin", "vite.js"), "build", "--config", "vite.studio.config.ts", "--outDir", dist, "--logLevel", "error"], { stdio: "inherit" });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const signedIn = /(?:^|;\s*)team=1/.test(req.headers.cookie ?? "");
    const json = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (url.pathname === "/api/robot-logs") {
      if (!signedIn) return json(401, { error: "Team sign-in or a device token is required" });
      // qual-12 is filed in Week 2/Quals, which holds an older log too: the folder's own page (?folder=) has it.
      const folders = [{ name: "Week 2/Quals", count: 2 }];
      if (url.searchParams.get("folder") === "Week 2/Quals")
        return json(200, { logs: [{ sha256: "e".repeat(64), name: "qual-3.wpilog", size: 12, created_at: "2026-03-13T18:00:00Z", folder: "Week 2/Quals" }], next: null, folders });
      return json(200, { logs: [{ sha256: SHA, name: "qual-12.wpilog", size: LOG.length, created_at: "2026-03-14T18:00:00Z", device: { name: "Robot" }, folder: "Week 2/Quals" }], next: null, folders });
    }
    if (url.pathname === `/api/robot-logs/${SHA}/file`) return signedIn ? json(200, { url: `/blob/${SHA}`, name: "qual-12.wpilog" }) : json(401, { error: "Sign in" });
    if (url.pathname === `/blob/${SHA}`) return res.writeHead(200, { "content-type": "application/octet-stream" }).end(gzipSync(LOG));
    if (url.pathname === "/files/match.wpilog") return res.writeHead(200, { "content-type": "application/octet-stream", "content-length": LOG.length }).end(LOG);
    const shipped = url.pathname.match(/^\/(?:studio|plain)\/ascope\/(.+)$/);
    if (shipped) {
      fieldRequests.push(url.pathname);
      const file = normalize(decodeURIComponent(shipped[1]));
      if (file.startsWith("..") || !existsSync(join(fields, file))) return res.writeHead(404).end();
      const body = readFileSync(join(fields, file));
      return res.writeHead(200, { "content-type": file.endsWith(".json") ? "application/json" : "application/gzip", "content-length": body.length }).end(body);
    }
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
  if (fields) rmSync(fields, { recursive: true, force: true });
});

test("web Studio opens logs by URL and from the team site's library, copies a team link to the open log, without the agent bridge", async ({ page, context }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const sockets: string[] = [];
  page.on("websocket", (ws) => sockets.push(ws.url()));

  // Plain build: a log by URL, downloaded and opened; no team library.
  await page.goto(`${origin}/plain/index.html?url=${encodeURIComponent("/files/match.wpilog")}`);
  await expect(page.getByRole("complementary", { name: "Signals" }).getByRole("status").filter({ hasText: "match.wpilog" })).toBeVisible();
  await expect(page.getByText("This dashboard is empty")).toBeVisible();
  // No team library, so the library panel starts closed.
  await expect(page.getByRole("region", { name: "Team logs" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Show library" })).toBeVisible();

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
  // Grouped by the site's folders; a folder's older logs load on request.
  await expect(team.getByRole("button", { name: "Week 2, 2 logs" })).toBeVisible();
  await expect(team.getByRole("button", { name: "Week 2/Quals, 2 logs" })).toHaveAttribute("aria-expanded", "true");
  await team.getByRole("button", { name: "Show 1 older in this folder" }).click();
  await expect(team.getByRole("button", { name: /qual-3\.wpilog/ })).toBeVisible();
  await team.getByRole("button", { name: "Week 2, 2 logs" }).click();
  await expect(team.getByRole("button", { name: /qual-12\.wpilog/ })).toHaveCount(0);
  await team.getByRole("button", { name: "Week 2, 2 logs" }).click();
  await team.getByRole("button", { name: /qual-12\.wpilog/ }).click();
  await expect(page.getByLabel("Library").getByText("qual-12.wpilog").first()).toBeVisible();
  await expect(page.getByText("This dashboard is empty")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`\\?log=${SHA}$`));
  await expect(team.getByRole("button", { name: /qual-12\.wpilog/ })).toHaveAttribute("aria-current", "true");

  // The site's "Open in Studio" link: ?log=<sha256> opens that log straight away.
  await page.goto(`${origin}/studio/index.html?log=${SHA}`);
  await page.getByRole("button", { name: "Build from this log" }).click();
  await expect(page.getByRole("region", { name: "Line graph", exact: true })).toContainText("SystemStats/BatteryVoltage");

  // "Copy link to this view": the team site's page, which signs in first and then opens this log here. With no
  // dashboard cloud on this site (signed-out dashboards API), the link has the log only and says so.
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await page.getByRole("region", { name: "Current log" }).getByRole("button", { name: "Copy link to this view" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(`${origin}/logs/studio?log=${SHA}`);
  await expect(page.getByRole("status").filter({ hasText: "Link copied" })).toBeVisible();
  // A log opened by URL isn't a team log: no link, and Studio says why.
  await page.goto(`${origin}/studio/index.html?url=${encodeURIComponent("/files/match.wpilog")}`);
  await expect(page.getByLabel("Library").getByText("match.wpilog").first()).toBeVisible();
  await page.getByRole("region", { name: "Current log" }).getByRole("button", { name: "Copy link to this view" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Only a log from Team logs has a link" })).toBeVisible();

  expect(sockets.filter((u) => u.includes(":47820"))).toEqual([]);
  expect(errors).toEqual([]);
});

/** Strongly blue and red pixels in a picture of `canvas`: how many, and their mean x (0-1). */
async function fieldColours(page: Page, canvas: Locator) {
  // Only the field: the view's own controls (accent-coloured) would count as blue.
  const png = (await canvas.screenshot({ style: ".st-three-bar, .st-three-note { visibility: hidden; }" })).toString("base64");
  return page.evaluate(async (png) => {
    const img = new Image();
    img.src = `data:image/png;base64,${png}`;
    await img.decode();
    const c = document.createElement("canvas");
    [c.width, c.height] = [img.width, img.height];
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const out = { blue: { n: 0, x: 0 }, red: { n: 0, x: 0 } };
    for (let i = 0; i < d.length; i += 4) {
      const [r, g, b] = [d[i], d[i + 1], d[i + 2]];
      const hit = b > r + 70 && b > g + 40 ? out.blue : r > g + 80 && r > b + 80 && g < 110 ? out.red : undefined;
      if (hit) {
        hit.n++;
        hit.x += ((i / 4) % c.width) / c.width;
      }
    }
    for (const v of Object.values(out)) v.x = v.n ? v.x / v.n : 0;
    return out;
  }, png);
}

test("the web Studio ships the season fields, and downloads one only when a 3D view is added", async ({ page }) => {
  test.setTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  fieldRequests.length = 0;

  // The build carries the season fields (scripts/fetch-field-models.mjs) and AdvantageScope's licence for them.
  const index = JSON.parse(readFileSync(join(dist, "ascope/index.json"), "utf8")) as { assets: { name: string; models: string[] }[] };
  expect(index.assets.map((a) => a.name)).toContain("Field3d_2026FRCFieldV2");
  for (const a of index.assets) for (const m of a.models) expect(existsSync(join(dist, "ascope", a.name, `${m}.gz`))).toBe(true);
  expect(readFileSync(join(dist, "ascope/LICENSE.txt"), "utf8")).toContain("Littleton Robotics");

  // On the site: opening a log (graphs, 2D field) downloads no model.
  await page.goto(`${origin}/studio/index.html?url=${encodeURIComponent("/files/match.wpilog")}`);
  await page.getByRole("button", { name: "Build from this log" }).click();
  await expect(page.getByRole("region", { name: "Line graph", exact: true })).toContainText("SystemStats/BatteryVoltage");
  await expect(page.getByRole("region", { name: "2D field", exact: true })).toBeVisible();
  expect(fieldRequests).toEqual([]);

  // Adding a 3D view fetches the list and the season's field (gzipped), and shows it with no note.
  await page.getByLabel("Search signals").fill("Odometry/Robot");
  await page.getByRole("treeitem", { name: /Robot/ }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "New 3d field" }).click();
  await page.getByLabel("Search signals").fill("");
  const pane = page.getByRole("region", { name: "3D field", exact: true });
  const view = pane.getByLabel(/^3D field view/);
  await expect(view).toBeVisible();
  await expect.poll(async () => (await fieldColours(page, view)).red.n).toBeGreaterThan(300);
  const field = await fieldColours(page, view);
  expect(field.red.x).toBeGreaterThan(0.6);
  expect(field.blue.x).toBeLessThan(0.4);
  await expect(pane.getByText("Simple field.")).toHaveCount(0);
  // The field's game piece models (model_N.glb) wait for a game piece source to show.
  expect([...new Set(fieldRequests)].sort()).toEqual(["/studio/ascope/Field3d_2026FRCFieldV2/model.glb.gz", "/studio/ascope/index.json"]);
  await page.screenshot({ path: test.info().outputPath("site-field.png") });
  expect(errors).toEqual([]);
});

test("dragging a dashboard tab into the Cloud section syncs it and shares it with the team, keeps edits in sync, can make it private, and keeps a conflict local", async ({ page, context }) => {
  await context.addCookies([{ name: "team", value: "1", url: origin }]);
  let revision = 0;
  let shared = false;
  let layout: Record<string, unknown> = {};
  await page.route("**/api/robot-logs/dashboards", async (route) => {
    const body = route.request().postDataJSON();
    const row = () => ({ id: "stored", name: "Main", revision, shared, mine: true });
    if (!body) return route.fulfill({ json: { dashboards: revision ? [row()] : [] } });
    if (body.action === "open") return route.fulfill({ json: { ...row(), layout } });
    if (body.action !== "create" && body.revision !== revision) return route.fulfill({ status: 409, json: { error: "The cloud copy changed." } });
    if (body.action === "share") shared = body.shared;
    else layout = body.layout;
    revision++;
    return route.fulfill({ json: row() });
  });
  await page.goto(`${origin}/studio/index.html?log=${SHA}`);
  await page.getByRole("button", { name: "Build from this log" }).click();
  const cloud = page.getByRole("group", { name: "Cloud" });
  const status = cloud.getByRole("status");
  await expect(cloud).toContainText("Drag a tab here to sync");
  // No button or dialog: drag the tab into the Cloud section.
  const tab = page.getByRole("tablist", { name: "Dashboards", exact: true }).getByRole("tab", { selected: true });
  const name = (await tab.textContent())!.trim();
  await tab.dragTo(cloud);
  const synced = page.getByRole("tablist", { name: "Cloud dashboards" }).getByRole("tab", { name: new RegExp(`^${name}`) });
  await expect(synced).toBeVisible();
  // Dropped in the Cloud section, it is shared with the team at once: that is what the section is for.
  await expect(synced).toHaveAttribute("title", /synced, shared with team/);
  await expect(status).toHaveAccessibleName("Cloud: Synced with 3256 Tools");
  expect(revision).toBe(2);
  expect(shared).toBe(true);
  // "Make private" in the tab's menu takes it back.
  await synced.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Make private" }).click();
  await expect(synced).toHaveAttribute("title", /synced, private/);
  expect(shared).toBe(false);
  // Edits sync on their own.
  await page.getByRole("button", { name: "Add view" }).click();
  await page.getByRole("menuitem", { name: "Table" }).click();
  await expect.poll(() => revision).toBe(4);
  expect(JSON.stringify(layout)).toContain('"kind":"table"');
  // Another device saved first: this edit stays here, and the conflict shows.
  revision++;
  await page.getByRole("button", { name: "Add view" }).click();
  await page.getByRole("menuitem", { name: "Console" }).click();
  await expect(status).toHaveAccessibleName("Cloud: The cloud copy changed.");
  await expect(page.getByRole("region", { name: "Console", exact: true })).toBeVisible();
  expect(JSON.stringify(layout)).not.toContain('"kind":"console"');
});

test("a tab dragged out of the Cloud section stops syncing, and cloud dashboards not on this device open from there", async ({ page, context }) => {
  await context.addCookies([{ name: "team", value: "1", url: origin }]);
  type Row = { id: string; name: string; revision: number; shared: boolean; mine: boolean; layout: unknown };
  const team: Row = { id: "team", name: "Pit dashboard", revision: 3, shared: true, mine: false, layout: { id: "x", name: "Pit dashboard", root: null, panes: {} } };
  const rows: Row[] = [team];
  const deleted: string[] = [];
  await page.route("**/api/robot-logs/dashboards", async (route) => {
    const body = route.request().postDataJSON();
    if (!body) return route.fulfill({ json: { dashboards: rows.map(({ layout, ...r }) => r) } });
    if (body.action === "create") {
      const row = { id: `d${rows.length}`, name: body.layout.name, revision: 1, shared: false, mine: true, layout: body.layout };
      rows.push(row);
      return route.fulfill({ json: row });
    }
    const row = rows.find((r) => r.id === body.id)!;
    if (body.action === "open") return route.fulfill({ json: row });
    if (body.action === "share") Object.assign(row, { shared: body.shared, revision: row.revision + 1 });
    if (body.action === "delete") {
      deleted.push(row.id);
      rows.splice(rows.indexOf(row), 1);
    }
    return route.fulfill({ json: row });
  });
  await page.goto(`${origin}/studio/index.html?log=${SHA}`);
  await page.getByRole("button", { name: "Build from this log" }).click();
  const cloud = page.getByRole("group", { name: "Cloud" });
  const cloudTabs = page.getByRole("tablist", { name: "Cloud dashboards" });
  const localTabs = page.getByRole("tablist", { name: "Dashboards", exact: true });
  // A teammate's shared dashboard is listed in the Cloud section; clicking it opens a local copy.
  const pit = cloudTabs.getByRole("tab", { name: "Pit dashboard" });
  await expect(pit).toHaveAttribute("title", /shared by your team/);
  await pit.click();
  await expect(localTabs.getByRole("tab", { name: /^Pit dashboard/ })).toHaveAttribute("aria-selected", "true");
  // Sync one, then drag it back out: the team can see it, so that asks first; its cloud copy goes and the tab stays here.
  const tab = localTabs.getByRole("tab", { name: /^Pit dashboard/ });
  await tab.dragTo(cloud);
  const synced = cloudTabs.getByRole("tab", { name: /^Pit dashboard.*options$/ });
  await expect(synced).toHaveAttribute("title", /synced, shared with team/);
  const asked: string[] = [];
  page.once("dialog", (dialog) => (asked.push(dialog.message()), dialog.accept()));
  await synced.dragTo(localTabs);
  await expect.poll(() => asked).toEqual([expect.stringContaining("Your team can see this dashboard")]);
  await expect(localTabs.getByRole("tab", { name: /^Pit dashboard/ })).toBeVisible();
  await expect.poll(() => deleted).toEqual(["d1"]);
  await expect(synced).toHaveCount(0);
  await expect(cloudTabs.getByRole("tab", { name: "Pit dashboard", exact: true })).toHaveAttribute("title", /shared by your team/);
});

test("Copy link to this view asks to share the dashboard, then links the log and the dashboard; the link opens both", async ({ page, context, browser }) => {
  await context.addCookies([{ name: "team", value: "1", url: origin }]);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  type Row = { id: string; name: string; revision: number; shared: boolean; mine: boolean; layout: unknown };
  const rows: Row[] = [];
  const ROW = "0b3c2a51-8f1e-4c1a-9d2b-1e2f3a4b5c6d";
  await page.route("**/api/robot-logs/dashboards", async (route) => {
    const body = route.request().postDataJSON();
    if (!body) return route.fulfill({ json: { dashboards: rows.map(({ layout, ...r }) => r) } });
    if (body.action === "create") {
      const row = { id: ROW, name: body.layout.name, revision: 1, shared: false, mine: true, layout: body.layout };
      rows.push(row);
      return route.fulfill({ json: row });
    }
    const row = rows.find((r) => r.id === body.id)!;
    if (body.action === "share") Object.assign(row, { shared: body.shared, revision: row.revision + 1 });
    if (body.action === "save") Object.assign(row, { layout: body.layout, revision: row.revision + 1 });
    return route.fulfill({ json: row });
  });
  await page.goto(`${origin}/studio/index.html?log=${SHA}`);
  await page.getByRole("button", { name: "Build from this log" }).click();
  const name = (await page.getByRole("tablist", { name: "Dashboards", exact: true }).getByRole("tab", { selected: true }).textContent())!.trim();

  // Declined: nothing is shared, nothing copied.
  const asked: string[] = [];
  page.once("dialog", (d) => (asked.push(d.message()), d.dismiss()));
  await page.getByRole("region", { name: "Current log" }).getByRole("button", { name: "Copy link to this view" }).click();
  await expect.poll(() => asked).toEqual([expect.stringContaining(`sync the dashboard “${name}” to the cloud and share it with the team`)]);
  expect(rows).toEqual([]);

  // Agreed: the dashboard is synced and shared, and the link names the log and the dashboard.
  page.once("dialog", (d) => d.accept());
  await page.getByRole("region", { name: "Current log" }).getByRole("button", { name: "Copy link to this view" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(`${origin}/logs/studio?log=${SHA}&dashboard=${ROW}`);
  expect(rows[0].shared).toBe(true);
  await expect(page.getByRole("tablist", { name: "Cloud dashboards" }).getByRole("tab", { name: new RegExp(`^${name}`) })).toHaveAttribute("title", /shared with team/);
  await expect(page.getByRole("status").filter({ hasText: "opens this log in this dashboard" })).toBeVisible();

  // Already shared: no question the second time.
  let askedAgain = false;
  page.once("dialog", (d) => ((askedAgain = true), d.dismiss()));
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await page.getByRole("region", { name: "Current log" }).getByRole("button", { name: "Copy link to this view" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(`${origin}/logs/studio?log=${SHA}&dashboard=${ROW}`);
  expect(askedAgain).toBe(false);

  // A teammate opens the link (the site forwards it to /studio/index.html): the log, in a copy of that dashboard.
  // A teammate: another browser, with its own saved dashboards.
  const other = await browser.newContext();
  await other.addCookies([{ name: "team", value: "1", url: origin }]);
  const mate = await other.newPage();
  await mate.route("**/api/robot-logs/dashboards", async (route) => {
    const body = route.request().postDataJSON();
    const theirs = rows.map((r) => ({ ...r, mine: false }));
    if (!body) return route.fulfill({ json: { dashboards: theirs.map(({ layout, ...r }) => r) } });
    return route.fulfill({ json: theirs.find((r) => r.id === body.id) });
  });
  await mate.goto(`${origin}/studio/index.html?log=${SHA}&dashboard=${ROW}`);
  await expect(mate.getByRole("tablist", { name: "Dashboards", exact: true }).getByRole("tab", { selected: true })).toContainText(name);
  await expect(mate.getByLabel("Library").getByText("qual-12.wpilog").first()).toBeVisible();
  await other.close();
});
