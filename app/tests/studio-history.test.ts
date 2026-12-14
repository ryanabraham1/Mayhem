import { afterEach, describe, expect, it } from "vitest";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";
import { activeDashboard, emptyWorkspace } from "../src/studio/core/layout.ts";
import { useStudio } from "../src/studio/store.ts";
import { runCommand } from "../src/control/registry.ts";
import { doglogCommands } from "../src/studio/doglogCommands.ts";
import { registerCommands } from "../src/control/registry.ts";

const us = (s: number) => Math.round(s * 1e6);

function log30() {
  const log = new LiveLog("t.wpilog");
  const speed = log.entry("/Drive/Speed", "double", JSON.stringify({ unit: "meters per second" }));
  const errors = log.entry("/SmartDashboard/Alerts/errors", "string[]");
  for (let i = 0; i <= 300; i++) {
    log.append(speed, us(i / 10), encodeValue("double", i / 10)!);
    if (i % 10 === 0) log.append(errors, us(i / 10), encodeValue("string[]", i >= 50 && i < 90 ? ["Gyro lost"] : [])!);
  }
  return log.snapshot();
}

const st = () => useStudio.getState();

afterEach(() => {
  useStudio.setState({ log: null, workspace: emptyWorkspace(), closed: [], rangeLocked: false, selection: null });
});

describe("dashboard history", () => {
  it("undoes and redoes edits per dashboard, merging a quick run of the same edit", () => {
    useStudio.setState({ workspace: emptyWorkspace(), closed: [] });
    const first = activeDashboard(st().workspace).id;
    const pane = st().addPane("graph");
    st().addPane("table");
    expect(Object.keys(activeDashboard(st().workspace).panes)).toHaveLength(2);
    // Dragging an axis: many quick updates of one pane are one step.
    for (let i = 0; i < 5; i++) st().updatePane(pane.id, (p) => ({ ...p, options: { ...p.options, leftMin: i } }));
    expect(st().undo()).toBe(true);
    expect(activeDashboard(st().workspace).panes[pane.id].options?.leftMin).toBeUndefined();
    expect(st().undo()).toBe(true);
    expect(Object.keys(activeDashboard(st().workspace).panes)).toEqual([pane.id]);
    expect(st().redo()).toBe(true);
    expect(Object.keys(activeDashboard(st().workspace).panes)).toHaveLength(2);
    // Another dashboard has its own history.
    st().newDashboard("Other");
    expect(st().canUndo()).toBe(false);
    expect(st().undo()).toBe(false);
    st().selectDashboard(first);
    expect(st().canUndo()).toBe(true);
    // Locking isn't a step, and a locked dashboard refuses.
    st().setWorkspace({ ...st().workspace, dashboards: st().workspace.dashboards.map((d) => (d.id === first ? { ...d, locked: true } : d)) });
    expect(st().undo()).toBe("locked");
  });

  it("keeps deleted dashboards to reopen where they were; Undo right after deleting reopens", () => {
    useStudio.setState({ workspace: emptyWorkspace(), closed: [] });
    const a = st().newDashboard("A");
    st().newDashboard("B");
    st().deleteDashboard(a.id);
    expect(st().workspace.dashboards.map((d) => d.name)).toEqual(["Main", "B"]);
    // The neighbor takes its place.
    expect(activeDashboard(st().workspace).name).toBe("B");
    expect(JSON.parse(localStorage.getItem("mayhem.studio.closedDashboards.v1")!)[0].dashboard.name).toBe("A");
    expect(st().undo()).toBe(true);
    expect(st().workspace.dashboards.map((d) => d.name)).toEqual(["Main", "A", "B"]);
    expect(activeDashboard(st().workspace).name).toBe("A");
    st().deleteDashboard(a.id);
    expect(st().reopenDashboard()?.name).toBe("A");
    expect(st().reopenDashboard()).toBeNull();
  });

  it("gives the log the active dashboard's computed entries", () => {
    useStudio.setState({ workspace: emptyWorkspace(), closed: [] });
    useStudio.setState({ log: log30(), status: "ready" });
    st().changeDashboard((d) => ({ ...d, computed: [{ name: "/Drive/SpeedFt", formula: "Drive.Speed", unit: "ft/s" }] }));
    expect(st().log!.valueAt("/Drive/SpeedFt", 10)).toBeCloseTo(10 / 0.3048);
    st().newDashboard("Other");
    expect(st().log!.entry("/Drive/SpeedFt")).toBeUndefined();
    expect(st().undo()).toBe(false);
  });
});

describe("graphs follow the cursor", () => {
  it("pans the range to center the cursor when seeking outside it, unless the range is locked", () => {
    const log = log30();
    useStudio.setState({ log, status: "ready", time: log.start, range: [10, 14] });
    st().seek(12);
    expect(st().range).toEqual([10, 14]);
    st().seek(20);
    expect(st().range[0]).toBeCloseTo(18);
    expect(st().range[1]).toBeCloseTo(22);
    st().setRangeLocked(true);
    st().seek(2);
    expect(st().range[0]).toBeCloseTo(18);
    expect(st().time).toBe(2);
  });
});

describe("agent commands", () => {
  it("define and list computed entries, list timeline alerts, lock the range, undo and reopen", async () => {
    useStudio.setState({ workspace: emptyWorkspace(), closed: [] });
    const log = log30();
    useStudio.setState({ log, status: "ready", time: log.start + 10, range: [log.start, log.end] });
    const off = registerCommands(doglogCommands({ need: () => st().log! }));
    try {
      expect(await runCommand("studio.computed", { action: "check", formula: "Drive.Speed *" })).toMatchObject({ ok: false, problem: "The formula ends too early." });
      await expect(runCommand("studio.computed", { action: "define", name: "/X", formula: "Nope.Here" })).resolves.toBeTruthy();
      const list = (await runCommand("studio.computed", { action: "define", name: "/Drive/Double", formula: "2 * Drive.Speed" })) as { name: string; problem?: string; valueAtCursor?: number }[];
      expect(list.find((c) => c.name === "/X")?.problem).toBe("`/Nope/Here` isn't in this log.");
      expect(list.find((c) => c.name === "/Drive/Double")?.valueAtCursor).toBeCloseTo(20);
      expect(await runCommand("studio.timeline_alerts")).toEqual([{ time: 5, level: "error", text: "Gyro lost", cleared: 9 }]);
      expect(await runCommand("studio.range_lock", { lock: true })).toEqual({ locked: true });
      expect(await runCommand("studio.entry_values", { signals: ["/Drive/Speed"] })).toEqual({ "/Drive/Speed": "10 m/s" });
      expect(await runCommand("studio.undo")).toMatchObject({ undone: true });
      expect(st().log!.entry("/Drive/Double")).toBeUndefined();
      await runCommand("studio.computed", { action: "remove", name: "/X" });
      st().deleteDashboard(activeDashboard(st().workspace).id);
      expect(await runCommand("studio.reopen_dashboard")).toMatchObject({ name: "Main" });
    } finally {
      off();
    }
  });
});
