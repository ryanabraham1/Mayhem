import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { desktop, fixtureRepo } from "./reviewBridge";

// The fixture repo has no Gradle wrapper, so the bridge plays the steps on its stand-in sim
// (scripts/fake-sim.mjs): a shooter that shoots while A is held on any controller.
test("runs a team scenario with operator, wait-until, match time and logged-value checks", async ({ page }) => {
  const repo = fixtureRepo();
  writeFileSync(
    join(repo, "tools/mayhem/scenarios.json"),
    JSON.stringify({
      scenarios: [
        {
          name: "Operator A spins the shooter up",
          steps: ["teleop", "match time 30", "wait 0.5", "operator down A", "wait until Shooter is SHOOTING within 2 s", "wait 1", "operator up A", "wait 0.5"],
          expect: ["value Shooter/reqVelocity above 50 by 1 s", "robot within 0.5 m of 2, 4", "Shooter is OFF at 2.5 s", "value Shooter/reqVelocity never above 100"],
        },
        { name: "Driver A never comes true for the operator", steps: ["teleop", "down A", "wait 0.1", "wait until Shooter is OFF within 0.5 s"], expect: [] },
      ],
    }),
  );
  execFileSync("git", ["-C", repo, "add", "."]);
  execFileSync("git", ["-C", repo, "commit", "-qm", "Scenarios"]);
  await desktop(page, repo);
  await page.goto("/");
  await page.getByRole("button", { name: "Simulation", exact: true }).click();
  await page.getByRole("button", { name: "Choose robot code folder" }).first().click();
  await page.getByRole("button", { name: "Scenarios", exact: true }).click();
  await page.getByRole("button", { name: "Run simulation" }).click();
  await expect(page.getByRole("button", { name: "Run again" })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: /^Team scenarios/ }).click();

  await page.getByRole("button", { name: /^Operator A spins the shooter up/ }).click();
  const steps = page.getByRole("list", { name: "What the scenario does" });
  await expect(steps.getByRole("listitem")).toHaveText([/0\.0 s\s*Teleop/, /0\.0 s\s*Match time 30/, /0\.5 s\s*Operator: Press and keep holding A/, /0\.5 s\s*Wait until Shooter is SHOOTING within 2 s/, /1\.5 s\s*Operator: Let go of A/]);
  for (const text of ["Came true at 0.52 s", "/RealOutputs/Shooter/reqVelocity above 50 at 0.50 s", "Within 0.5 m at 0.00 s", "/RealOutputs/Shooter/reqVelocity never above 100"])
    await expect(page.getByText(text)).toBeVisible();
  await expect(page.getByText("Passes every check")).toBeVisible();

  // A wait that never comes true fails the scenario and says what the robot was doing instead.
  await page.getByRole("button", { name: /^Driver A never comes true/ }).click();
  await expect(page.getByText("Fails: wait until Shooter is OFF within 0.5 s")).toBeVisible();
  await expect(page.getByText("Never came true (/Mayhem/States/Shooter/state was SHOOTING at the end)")).toBeVisible();
});
