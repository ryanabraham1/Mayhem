// @vitest-environment node
import { describe, expect, it } from "vitest";
import { LiveLog } from "../src/studio/core/live.ts";
import { NT4Recorder } from "../src/studio/core/nt4.ts";
// @ts-expect-error: a plain .mjs test helper
import { startFakeNT4 } from "../../scripts/fake-nt4.mjs";

const until = async (test: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe("recording a robot live", () => {
  it("keeps one timeline when the robot's program restarts and its clock starts over", async () => {
    let robot = await startFakeNT4({ port: 0 });
    const port = robot.port;
    const log = new LiveLog("Live");
    const states: string[] = [];
    const recorder = new NT4Recorder({ address: `127.0.0.1:${port}`, log, onState: (s) => states.push(s) });
    try {
      await until(() => log.latestTime > 6);
      const series = () => log.snapshot().numbers(log.snapshot().entries.find((e) => /BatteryVoltage$/.test(e.name))!.key)!;
      const before = series();
      const lastBefore = before.t[before.t.length - 1];

      // The robot program restarts: same address, its clock begins again at 5 s.
      await robot.close();
      await until(() => states.at(-1) === "disconnected");
      const gapStart = performance.now();
      robot = await startFakeNT4({ port });
      await until(() => states.at(-1) === "connected", 10000);
      const afterCount = before.t.length;
      await until(() => series().t.length > afterCount + 20);

      const after = series();
      // Time never runs backwards, and the new values come after the old ones by about the real time between them.
      for (let i = 1; i < after.t.length; i++) expect(after.t[i]).toBeGreaterThanOrEqual(after.t[i - 1]);
      const firstNew = after.t[afterCount];
      expect(firstNew).toBeGreaterThan(lastBefore);
      expect(firstNew - lastBefore).toBeLessThan((performance.now() - gapStart) / 1000 + 1);
      expect(recorder.serverNow()!).toBeGreaterThan(lastBefore);
    } finally {
      recorder.close();
      await robot.close();
    }
  }, 30000);
});
