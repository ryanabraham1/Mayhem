import { describe, expect, it } from "vitest";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";
import { formatValue } from "../src/studio/core/source.ts";
import { autoDashboard, emptyWorkspace, fitWorkspace, migrateStarter, type Workspace } from "../src/studio/core/layout.ts";
import { robotAddress } from "../src/studio/core/nt4.ts";

const us = (s: number) => Math.round(s * 1e6);

describe("live recording", () => {
  it("decodes only new records on each refresh and matches a fresh decode", () => {
    const log = new LiveLog("Live");
    const speed = log.entry("/Drive/Speed", "double");
    const state = log.entry("/Robot/State", "string");
    const still = log.entry("/Battery", "double");
    log.append(still, us(0), encodeValue("double", 12.4)!);
    for (let i = 0; i < 50; i++) {
      log.append(speed, us(i * 0.02), encodeValue("double", i)!);
      if (i % 10 === 0) log.append(state, us(i * 0.02), encodeValue("string", `s${i}`)!);
    }
    let prev = log.snapshot();
    const first = prev.numbers("/Drive/Speed")!;
    expect(first.v.length).toBe(50);
    prev.texts("/Robot/State");
    const battery = prev.numbers("/Battery")!;
    for (let round = 1; round <= 3; round++) {
      for (let i = 50 * round; i < 50 * (round + 1); i++) {
        log.append(speed, us(i * 0.02), encodeValue("double", i)!);
        if (i % 10 === 0) log.append(state, us(i * 0.02), encodeValue("string", `s${i}`)!);
      }
      const next = log.snapshot();
      next.adoptCaches(prev);
      const grown = next.numbers("/Drive/Speed")!;
      const fresh = log.snapshot().numbers("/Drive/Speed")!;
      expect(Array.from(grown.v)).toEqual(Array.from(fresh.v));
      expect(Array.from(grown.t)).toEqual(Array.from(fresh.t));
      expect(next.texts("/Robot/State")!.v).toEqual(log.snapshot().texts("/Robot/State")!.v);
      // An entry with nothing new keeps the very same arrays.
      expect(next.numbers("/Battery")).toBe(battery);
      prev = next;
    }
    expect(prev.numbers("/Drive/Speed")!.v.length).toBe(200);
    expect(prev.valueAt("/Robot/State", 3.9)).toBe("s190");
  });

  it("stops recording at its size limit, keeping what it has", () => {
    const log = new LiveLog("Live", "Mayhem Studio live", 4096);
    const speed = log.entry("/Speed", "double");
    for (let i = 0; i < 1000; i++) log.append(speed, us(i * 0.02), encodeValue("double", i)!);
    expect(log.full).toBe(true);
    expect(log.sizeBytes).toBeLessThanOrEqual(4096);
    const late = log.entry("/Late", "double");
    log.append(late, us(30), encodeValue("double", 1)!);
    const data = log.snapshot();
    const kept = data.numbers("/Speed")!;
    expect(kept.v.length).toBeGreaterThan(50);
    expect(Array.from(kept.v.slice(0, 3))).toEqual([0, 1, 2]);
    expect(data.signal("/Late")).toBeUndefined();
  });

  it("skips an integer value it can't write instead of throwing (the rest of the robot's message would be lost)", () => {
    // decodeNT4 gives undefined for an integer beyond 2^53.
    expect(encodeValue("int64[]", [1, undefined])).toBeNull();
    expect(encodeValue("int64", NaN)).toBeNull();
    expect(encodeValue("int64[]", [1, 2])?.length).toBe(16);
  });

  it("names robots the way people type them", () => {
    expect(robotAddress("3256")).toEqual({ host: "10.32.56.2", port: 5810 });
    expect(robotAddress("sim")).toEqual({ host: "127.0.0.1", port: 5810 });
    expect(robotAddress("localhost:5830")).toEqual({ host: "127.0.0.1", port: 5830 });
    expect(robotAddress("roborio-3256-frc.local")).toEqual({ host: "roborio-3256-frc.local", port: 5810 });
  });
});

describe("fitting dashboards to a log", () => {
  const entries = [
    { id: "/Odometry/Robot", name: "/Odometry/Robot", type: "struct:Pose2d" },
    { id: "/SystemStats/BatteryVoltage", name: "/SystemStats/BatteryVoltage", type: "double" },
  ];
  const has = (id: string) => entries.some((e) => e.id === id);
  const other = () => autoDashboard([{ id: "/Other/BatteryVoltage", name: "/Other/BatteryVoltage", type: "double" }], "Other robot");
  const ws = (...dashboards: ReturnType<typeof other>[]): Workspace => ({ version: 1, dashboards, active: dashboards[0].id });

  it("keeps a new dashboard empty even when the log has recognizable signals", () => {
    const w = emptyWorkspace();
    expect(fitWorkspace(w, has)).toBe(w);
  });

  it("keeps the old four-pane Main available behind a blank dashboard", () => {
    const main = autoDashboard([...entries,
      { id: "modules", name: "ModuleStates", type: "double[]" },
      { id: "messages", name: "messages", type: "string" },
    ], "Main");
    const next = migrateStarter(ws(main));
    expect(next.dashboards[1]).toBe(main);
    expect(next.dashboards[0].root).toBeNull();
    expect(next.active).toBe(next.dashboards[0].id);
    expect(migrateStarter(next)).toBe(next);
  });

  it("leaves a dashboard alone when it shows some of the log", () => {
    const mine = autoDashboard(entries, "Mine");
    const w = ws(mine, other());
    expect(fitWorkspace(w, has)).toBe(w);
  });

  it("switches to the dashboard that shows the log when the open one shows none of it", () => {
    const mine = autoDashboard(entries, "Mine");
    const w = ws(other(), mine);
    expect(fitWorkspace(w, has).active).toBe(mine.id);
  });

  it("does not generate panes when no dashboard matches", () => {
    const w = ws(other());
    expect(fitWorkspace(w, has)).toBe(w);
  });
});

describe("the dashboard built from a log", () => {
  const signals = (entries: { id: string; name: string; type: string }[]) =>
    Object.values(autoDashboard(entries).panes).flatMap((p) => p.signals.map((s) => s.id));
  it("graphs the robot's enabled flag, never a subsystem's or LiveWindow's", () => {
    const base = [{ id: "/SystemStats/BatteryVoltage", name: "/SystemStats/BatteryVoltage", type: "double" }];
    const lw = { id: "/LiveWindow/.status/LW Enabled", name: "/LiveWindow/.status/LW Enabled", type: "boolean" };
    const shooter = { id: "/Shooter/Enabled", name: "/Shooter/Enabled", type: "boolean" };
    expect(signals([...base, lw, shooter])).not.toContain(lw.id);
    expect(signals([...base, lw, shooter])).not.toContain(shooter.id);
    const ds = { id: "/AdvantageKit/DriverStation/Enabled", name: "/AdvantageKit/DriverStation/Enabled", type: "boolean" };
    expect(signals([...base, lw, ds])).toContain(ds.id);
    expect(signals([...base, { id: "DS:enabled", name: "DS:enabled", type: "boolean" }])).toContain("DS:enabled");
  });
});

it("formats a value that rounds to zero as 0, not -0", () => {
  expect(formatValue(-0.00001, 3)).toBe("0");
  expect(formatValue(-0.5, 3)).toBe("-0.5");
  expect(formatValue(12.3456, 2)).toBe("12.35");
});

describe("one signal under the names live and logged sources give it", () => {
  it("finds AdvantageKit's NetworkTables topics by their log names and the reverse", () => {
    const live = new LiveLog("Live");
    live.append(live.entry("/AdvantageKit/RealOutputs/Odometry/Robot", "double[]"), 0, encodeValue("double[]", [1, 2, 0])!);
    const a = live.snapshot();
    expect(a.signal("/RealOutputs/Odometry/Robot")?.type).toBe("double[]");
    expect(a.valueAt("/RealOutputs/Odometry/Robot", 0)).toEqual([1, 2, 0]);
    expect(a.signal("NT:/AdvantageKit/RealOutputs/Odometry/Robot")).toBeDefined();

    const file = new LiveLog("match.wpilog");
    file.append(file.entry("/RealOutputs/Odometry/Robot", "double[]"), 0, encodeValue("double[]", [3, 4, 0])!);
    expect(file.snapshot().valueAt("/AdvantageKit/RealOutputs/Odometry/Robot", 0)).toEqual([3, 4, 0]);
  });

  it("finds a WPILib DataLog's NT: entries by their NetworkTables names, real names first", () => {
    const log = new LiveLog("FRC.wpilog");
    log.append(log.entry("NT:/DriveState/Pose", "double[]"), 0, encodeValue("double[]", [5, 6, 0])!);
    log.append(log.entry("/Battery", "double"), 0, encodeValue("double", 12)!);
    log.append(log.entry("NT:/Battery", "double"), 0, encodeValue("double", 11)!);
    const data = log.snapshot();
    expect(data.valueAt("/DriveState/Pose", 0)).toEqual([5, 6, 0]);
    expect(data.valueAt("/Battery", 0)).toBe(12);
    expect(data.valueAt("NT:/Battery", 0)).toBe(11);
    // The signal list still shows each signal once.
    expect(data.entries.map((e) => e.key)).toEqual(["NT:/DriveState/Pose", "/Battery", "NT:/Battery"]);
  });
});
