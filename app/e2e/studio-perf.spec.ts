import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

/** An AdvantageKit-style WPILOG of about `mb` MB: 900 signals (doubles, booleans, int64s, arrays, Pose2d and
 * SwerveModuleState[] structs, strings) logged every 20 ms with the compact record headers WPILib's DataLog writes.
 * Dense with records (about 41,000 per MB), so it is a harder log to open than a typical match log of its size. */
function bigLog(mb: number): Buffer {
  const target = mb * 1e6;
  const buf = Buffer.alloc(target + 4096);
  buf.write("WPILOG", 0);
  buf.writeUInt16LE(0x0100, 6);
  let at = 12;
  const width = (v: number) => (v < 0x100 ? 1 : v < 0x10000 ? 2 : v < 0x1000000 ? 3 : 4);
  const record = (id: number, t: number, payload: Buffer) => {
    const il = width(id),
      sl = width(payload.length),
      tl = width(t);
    buf[at++] = (il - 1) | ((sl - 1) << 2) | ((tl - 1) << 4);
    buf.writeUIntLE(id, at, il);
    at += il;
    buf.writeUIntLE(payload.length, at, sl);
    at += sl;
    buf.writeUIntLE(t, at, tl);
    at += tl;
    payload.copy(buf, at);
    at += payload.length;
  };
  const text = (s: string) => {
    const b = Buffer.from(s);
    const n = Buffer.alloc(4);
    n.writeUInt32LE(b.length);
    return Buffer.concat([n, b]);
  };
  const kinds = ["double", "double", "double", "double", "boolean", "int64", "double[]", "struct:Pose2d", "string", "struct:SwerveModuleState[]"];
  const SIGNALS = 900;
  for (let i = 1; i <= SIGNALS; i++) {
    const id = Buffer.alloc(4);
    id.writeUInt32LE(i);
    record(0, 0, Buffer.concat([Buffer.from([0]), id, text(`/RealOutputs/Subsystem${i % 30}/Signal${i}`), text(kinds[i % kinds.length]), text("")]));
  }
  const d8 = Buffer.alloc(8);
  for (let t = 20_000; at < target; t += 20_000)
    for (let i = 1; i <= SIGNALS && at < target; i++) {
      const s = t / 1e6;
      let p: Buffer;
      switch (kinds[i % kinds.length]) {
        case "double":
          d8.writeDoubleLE(Math.sin(s + i) * i);
          p = d8;
          break;
        case "boolean":
          p = Buffer.from([(s + i) % 2 > 1 ? 1 : 0]);
          break;
        case "int64":
          d8.writeBigInt64LE(BigInt(t + i));
          p = d8;
          break;
        case "double[]":
          p = Buffer.alloc(32);
          for (let k = 0; k < 4; k++) p.writeDoubleLE(Math.cos(s * k), k * 8);
          break;
        case "struct:Pose2d":
          p = Buffer.alloc(24);
          p.writeDoubleLE(1 + s / 20, 0);
          p.writeDoubleLE(4, 8);
          p.writeDoubleLE(s / 10, 16);
          break;
        case "string":
          p = Buffer.from(i % 3 ? "IDLE" : "SCORING");
          break;
        default:
          p = Buffer.alloc(64);
          for (let k = 0; k < 8; k++) p.writeDoubleLE(Math.sin(s * k), k * 8);
      }
      record(i, t + i, p);
    }
  return buf.subarray(0, at);
}

async function openStudio(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Open a robot log" })).toBeVisible();
}

let dir = "";
test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "studio-perf-"));
});
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

// DogLog Studio v2026.2.0 opens a 100 MB WPILOG in 0.10 s and a 50 MB one in 0.08 s (chiefdelphi.com/t/527008/12).
// The budget here is loose so a slow CI machine passes; the times are printed to compare against those.
test("opens a 100 MB WPILOG quickly and lists its signals", async ({ page }) => {
  test.setTimeout(120_000);
  const path = join(dir, "big.wpilog");
  writeFileSync(path, bigLog(100));
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await openStudio(page);

  const started = Date.now();
  await page.getByLabel("Open log file").setInputFiles(path);
  const status = page.getByRole("complementary", { name: "Signals" }).getByRole("status").filter({ hasText: "big.wpilog" });
  await expect(status).toBeVisible({ timeout: 30_000 });
  const opened = Date.now() - started;
  // The log's own time to read and index, as Studio measured it (the agent status's openedInMs).
  const indexed = await status.getAttribute("data-load-ms");
  console.log(`100 MB WPILOG: indexed in ${indexed} ms; ${opened} ms from picking the file to its signals listed`);
  expect(Number(indexed)).toBeGreaterThan(0);
  expect(Number(indexed)).toBeLessThan(2_000);

  const search = page.getByRole("searchbox", { name: "Search signals" }).or(page.getByLabel("Search signals"));
  await search.fill("Subsystem1/Signal31");
  await expect(page.getByRole("treeitem", { name: /Signal31\b/ })).toBeVisible();
  expect(errors).toEqual([]);
});
