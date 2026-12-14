import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { innerLog, roadRunnerLog, showcaseLog } from "../tests/decoderFixtures.ts";

const file = (name: string, data: ArrayBuffer | Uint8Array) => ({ name, mimeType: "application/octet-stream", buffer: Buffer.from(data instanceof Uint8Array ? data : new Uint8Array(data)) });
const tree = (page: Page) => page.getByRole("tree", { name: "Signal list" });
const row = (page: Page, name: string | RegExp) => tree(page).getByRole("treeitem", { name, exact: typeof name === "string" });

async function openStudio(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Open a robot log" })).toBeVisible();
}

test("decodes protobuf, PhotonVision, MessagePack, JSON, URCL and embedded logs into signals, and flags conflicting types", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await openStudio(page);
  await page.getByLabel("Open log file").setInputFiles(file("decoders.wpilog", showcaseLog()));
  await expect(row(page, "Robot")).toBeVisible();

  // A WPILib Pose2d logged as protobuf: labelled Pose2d, opens into the same fields a struct has.
  await row(page, "Robot").click();
  await expect(row(page, "Pose")).toContainText("Pose2d");
  await row(page, "Pose").click();
  await expect(row(page, "translation/x")).toBeVisible();
  await expect(row(page, "rotation/value")).toBeVisible();
  // Double-clicking it puts it on a 2D field, as a struct Pose2d does.
  await row(page, "Pose").dblclick();
  await expect(page.getByRole("region", { name: "2D field", exact: true })).toBeVisible();

  // PhotonVision's pipeline result: targets, corners and the multi-tag pose as fields.
  await row(page, "photonvision").click();
  await row(page, "cam").click();
  await expect(row(page, "rawBytes")).toContainText("PhotonPipelineResult");
  await row(page, "rawBytes").click();
  await expect(row(page, "targets/0/yaw")).toBeVisible();
  await expect(row(page, "multitagResult/estimatedPose/translation/x")).toBeVisible();
  await row(page, "rawBytes").click();

  // MessagePack and JSON expand into their fields.
  await row(page, "AdvantageKit").click();
  await expect(row(page, "Thing")).toContainText("MessagePack");
  await row(page, "Thing").click();
  await expect(row(page, "nested/deep")).toBeVisible();
  await expect(row(page, "Config")).toContainText("JSON");
  await row(page, "Config").click();
  await expect(row(page, "gains/kI")).toBeVisible();

  // URCL frames become SPARK signals.
  await row(page, "URCL").click();
  await expect(row(page, "Shooter")).toBeVisible();
  await expect(row(page, "Spark-4")).toBeVisible();

  // A name logged as a number and as text carries AdvantageScope's type-conflict warning.
  const warning = row(page, "Mixed").getByRole("img", { name: "Type warning" });
  await expect(warning).toBeVisible();
  await expect(warning).toHaveAttribute("title", /conflicting types/);
  await expect(row(page, "Config").getByRole("img", { name: "Type warning" })).toHaveCount(0);

  // The embedded WPILOG opens under its entry; right-click saves the original file back out.
  await row(page, "Vendor").click();
  await expect(row(page, "Log")).toContainText(".wpilog");
  await row(page, "Log").click();
  await row(page, "Motor").click();
  await expect(row(page, "Velocity")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("decoded-signals.png") });
  await row(page, "Log").click({ button: "right" });
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Export original log…" }).click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe("Log.wpilog");
  expect(new Uint8Array(readFileSync(await saved.path()))).toEqual(innerLog());
  // Only embedded logs offer it.
  await row(page, "Config").click({ button: "right" });
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Export original log…" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  expect(errors).toEqual([]);
});

test("opens xz-compressed WPILOGs and Road Runner logs", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await openStudio(page);

  await page.getByLabel("Open log file").setInputFiles(file("match.wpilogxz", readFileSync(new URL("../tests/fixtures/xz/sample.wpilogxz", import.meta.url))));
  await expect(page.getByRole("complementary", { name: "Signals" }).getByRole("status").filter({ hasText: "match.wpilogxz" })).toBeVisible();
  await expect(row(page, "Status")).toBeVisible();
  await row(page, "Drive").click();
  await expect(row(page, "Speed")).toBeVisible();

  await page.getByLabel("Open log file").setInputFiles(file("run.log", roadRunnerLog(1)));
  await expect(page.getByRole("complementary", { name: "Signals" }).getByRole("status").filter({ hasText: "run.log" })).toBeVisible();
  await expect(row(page, "POSE")).toContainText("Pose2d");
  await expect(row(page, "RUNNING")).toBeVisible();
  await row(page, "STATE").click();
  await expect(row(page, "mode")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("road-runner.png") });
  expect(errors).toEqual([]);
});
