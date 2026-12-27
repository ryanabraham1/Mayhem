// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { exePath, installTask, javaHome, probeFilter } from "../../scripts/review-sim.mjs";

const dir = mkdtempSync(join(tmpdir(), "mayhem-sim-paths-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());
/** A robot project with the test suite and GradleRIO version of a WPILib year's template. */
function project(year: string, plugin: string, suite: string, framework: string) {
  const src = join(dir, year);
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, "build.gradle"), `plugins {\n  id "${plugin}.GradleRIO" version "${year}"\n}\n  ${suite}(GoogleTestTestSuiteSpec) {\n    wpi.cpp.deps.${framework}(it)\n`);
  return src;
}
const y2026 = project("2026.2.1", "edu.wpi.first", "frcUserProgramTest", "googleTest");
const y2027 = project("2027.1-1.0-beta", "org.wpilib", "wpilibUserProgramCatch2Test", "catch2");

describe("the sim proof's test program", () => {
  it("is where GradleRIO installs it on each desktop platform", () => {
    const install = (platform: string) => join("src", "build/install/frcUserProgramTest", platform, "release");
    expect(exePath("src", "linux")).toBe(join(install("linuxx86-64"), "frcUserProgramTest"));
    expect(exePath("src", "darwin")).toBe(join(install("osxuniversal"), "frcUserProgramTest"));
    // Windows installs a .bat launcher in release and the program beside its DLLs in release/lib.
    expect(exePath("src", "win32")).toBe(join(install("windowsx86-64"), "lib", "frcUserProgramTest.exe"));
  });

  it("goes by the names in the project's build.gradle, which WPILib 2027 changed", () => {
    expect(installTask(y2026, "linux")).toBe("installFrcUserProgramTestLinuxx86-64ReleaseGoogleTestExe");
    expect(probeFilter(y2026)).toBe("--gtest_filter=MayhemReviewProbe.*");
    expect(installTask(y2027, "win32")).toBe("installWpilibUserProgramCatch2TestWindowsx86-64ReleaseGoogleTestExe");
    expect(exePath(y2027, "win32")).toBe(join(y2027, "build/install/wpilibUserProgramCatch2Test/windowsx86-64/release/lib/wpilibUserProgramCatch2Test.exe"));
    expect(probeFilter(y2027)).toBe("MayhemReviewProbe.Scenario");
  });

  it("builds with the JDK of the project's WPILib year", async () => {
    vi.stubEnv("JAVA_HOME", "");
    const [home, shared] = [join(dir, "home"), join(dir, "public")];
    mkdirSync(join(home, "2026/jdk"), { recursive: true });
    mkdirSync(join(shared, "2027_beta1/jdk"), { recursive: true });
    const roots = [home, join(dir, "none"), shared];
    expect(await javaHome(y2026, roots)).toBe(join(home, "2026/jdk"));
    expect(await javaHome(y2027, roots)).toBe(join(shared, "2027_beta1/jdk"));
    expect(await javaHome(join(dir, "no-project"), roots)).toBe(join(shared, "2027_beta1/jdk"));
    expect(await javaHome(y2026, [])).toBeUndefined();
  });
});
