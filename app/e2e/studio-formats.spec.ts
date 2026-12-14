import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { expect, test, type Page } from "@playwright/test";

/** A real 2022 Driver Station log pair (tests/fixtures/dslog). */
const fixture = (name: string) => gunzipSync(readFileSync(new URL(`../tests/fixtures/dslog/${name}`, import.meta.url)));

async function openStudio(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Open a robot log" })).toBeVisible();
}

const file = (name: string, buffer: Buffer) => ({ name, mimeType: "application/octet-stream", buffer });
const search = (page: Page) => page.getByRole("searchbox", { name: "Search signals" }).or(page.getByLabel("Search signals"));

test("opens Driver Station logs (merged .dslog + .dsevents), CSV logs, and explains formats it can't read", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await openStudio(page);

  // Both halves of a Driver Station log picked together open as one log.
  await page.getByLabel("Open log file").setInputFiles([file("2022_02_27 15_17_59 Sun.dslog", fixture("2022_02_27_151759.dslog.gz")), file("2022_02_27 15_17_59 Sun.dsevents", fixture("2022_02_27_151759.dsevents.gz"))]);
  await expect(page.getByRole("complementary", { name: "Signals" }).getByRole("status").filter({ hasText: "2022_02_27 15_17_59 Sun.dslog" })).toBeVisible();
  await search(page).fill("BatteryVoltage");
  await expect(page.getByRole("treeitem", { name: /BatteryVoltage/ })).toBeVisible();
  await search(page).fill("DSEvents");
  await expect(page.getByRole("treeitem", { name: /DSEvents/ })).toBeVisible();
  await search(page).fill("");
  await page.screenshot({ path: test.info().outputPath("dslog.png") });

  // An AdvantageScope CSV export.
  const csv = ["Timestamp,/Shooter/RPM,/Shooter/Ready", "0,1000,false", "0.5,2500,true", "1,3000,true"].join("\n");
  await page.getByLabel("Open log file").setInputFiles(file("shooter.csv", Buffer.from(csv)));
  await expect(page.getByRole("complementary", { name: "Signals" }).getByRole("status").filter({ hasText: "shooter.csv" })).toBeVisible();
  await search(page).fill("RPM");
  await expect(page.getByRole("treeitem", { name: /RPM/ })).toBeVisible();

  // A CTRE Hoot log needs CTRE's converter: Studio says so instead of failing silently.
  await page.getByLabel("Open log file").setInputFiles(file("rio.hoot", Buffer.alloc(128)));
  await expect(page.getByText(/rio\.hoot is a CTRE Hoot log/)).toBeVisible();
  expect(errors).toEqual([]);
});
