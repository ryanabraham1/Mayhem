// @vitest-environment node
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { exePath } from "../../scripts/review-sim.mjs";

describe("the sim proof's test program", () => {
  it("is where GradleRIO installs it on each desktop platform", () => {
    const install = (dir: string) => join("src", "build/install/frcUserProgramTest", dir, "release");
    expect(exePath("src", "linux")).toBe(join(install("linuxx86-64"), "frcUserProgramTest"));
    expect(exePath("src", "darwin")).toBe(join(install("osxuniversal"), "frcUserProgramTest"));
    // Windows installs a .bat launcher in release and the program beside its DLLs in release/lib.
    expect(exePath("src", "win32")).toBe(join(install("windowsx86-64"), "lib", "frcUserProgramTest.exe"));
  });
});
