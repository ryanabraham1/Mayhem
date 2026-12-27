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

test("reads a WPILib 2027 log: auto and teleop from its packed control word", async ({ page }) => {
  await openStudio(page);
  await page.getByLabel("Open log file").setInputFiles(file("robot-2027.wpilog", readFileSync(new URL("../tests/fixtures/wpilib-2027-beta1.wpilog", import.meta.url))));
  await expect(page.getByRole("complementary", { name: "Signals" }).getByRole("status").filter({ hasText: "robot-2027.wpilog" })).toBeVisible();
  // The robot's enabled time is known (the timeline can zoom to it), and its flag goes on the first graph.
  await page.getByRole("button", { name: "Build from this log" }).click();
  await expect(page.getByText(/ControlWord.*enabled/).first()).toBeVisible();
  await page.getByRole("button", { name: "Zoom", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Robot enabled" })).toBeEnabled();
  await page.getByRole("menuitem", { name: "Robot enabled" }).click();
  await page.screenshot({ path: test.info().outputPath("wpilib-2027.png") });
});

test("offers a 2027 SystemCore's addresses and log folder on the Robot page", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Robot", exact: true }).click();
  await page.getByRole("button", { name: "Connection", exact: true }).click();
  await page.getByLabel("Team number").fill("3256");
  const options = (label: string) => page.getByLabel(label, { exact: true }).evaluate((input) => [...(input as HTMLInputElement).list!.options].map((o) => o.value));
  expect(await options("Robot address")).toEqual(expect.arrayContaining(["roborio-3256-frc.local", "10.32.56.2", "robot.local", "172.30.0.1", "172.26.0.1", "172.27.0.1", "localhost"]));
  await page.getByRole("button", { name: "Log collection", exact: true }).click();
  expect(await options("Log folder")).toEqual(expect.arrayContaining(["/home/lvuser/wpilogs", "/home/systemcore/logs", "/u/logs"]));
});
