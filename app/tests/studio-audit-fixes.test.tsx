import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { addPane, duplicateDashboard, editDashboard, emptyDashboard, paneOrder, type Dashboard, type Workspace } from "../src/studio/core/layout.ts";
import { LOCKED_NOTICE, useStudio } from "../src/studio/store.ts";
import { refusalsThrow, studioCommands, type StudioHost } from "../src/studio/commands.ts";
import { addLibraryLog } from "../src/studio/LogTools.tsx";
import { robotSizeFor } from "../src/studio/views/robotSize.ts";
import { moduleStates } from "../src/studio/core/geometry.ts";
import { consoleLines } from "../src/studio/views/ConsoleView.tsx";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";
import { unitForMetadata, unitForName } from "../src/studio/core/units.ts";
import { PaneErrorBoundary } from "../src/studio/PaneErrorBoundary.tsx";
import { PROJECT_KEY } from "../src/suite/storage.ts";

function lockedWorkspace(): { w: Workspace; d: Dashboard; graph: string; video: string; field: string } {
  let d = emptyDashboard("Match");
  const g = addPane(d, "graph", { signals: [{ id: "/Battery" }] });
  const v = addPane(g.dashboard, "video");
  const f = addPane(v.dashboard, "field3d");
  d = { ...f.dashboard, locked: true };
  return { w: { version: 1, dashboards: [d], active: d.id }, d, graph: g.pane.id, video: v.pane.id, field: f.pane.id };
}

describe("locked dashboards", () => {
  beforeEach(() => useStudio.setState({ notice: null }));

  it("unlock, recolor, rename and move to a folder still work", () => {
    const { w, d } = lockedWorkspace();
    for (const f of [(x: Dashboard) => ({ ...x, locked: false }), (x: Dashboard) => ({ ...x, color: "#e5534b" }), (x: Dashboard) => ({ ...x, folder: "Comp" }), (x: Dashboard) => ({ ...x, name: "Q12" })]) {
      const r = editDashboard(w, d.id, f);
      expect(r.refused).toBe(false);
      expect(r.workspace.dashboards[0]).toEqual(f(d));
    }
  });

  it("refuses changes to panes and layout", () => {
    const { w, d, graph } = lockedWorkspace();
    const edits: ((x: Dashboard) => Dashboard)[] = [
      (x) => addPane(x, "table").dashboard,
      (x) => ({ ...x, panes: { ...x.panes, [graph]: { ...x.panes[graph], title: "Volts" } } }),
      (x) => ({ ...x, panes: { ...x.panes, [graph]: { ...x.panes[graph], signals: [] } } }),
      (x) => ({ ...x, panes: { ...x.panes, [graph]: { ...x.panes[graph], options: { leftUnit: "millivolts" } } } }),
      (x) => ({ ...x, root: paneOrder(x.root).length ? { type: "pane", pane: graph } : x.root }),
    ];
    for (const f of edits) expect(editDashboard(w, d.id, f)).toEqual({ workspace: w, refused: true });
  });

  it("still takes view changes: hidden signals, graph y zoom, video sync, field camera", () => {
    const { w, d, graph, video, field } = lockedWorkspace();
    const views: ((x: Dashboard) => Dashboard)[] = [
      (x) => ({ ...x, panes: { ...x.panes, [graph]: { ...x.panes[graph], signals: x.panes[graph].signals.map((s) => ({ ...s, hidden: true })) } } }),
      (x) => ({ ...x, panes: { ...x.panes, [graph]: { ...x.panes[graph], options: { leftMin: 9, leftMax: 13 } } } }),
      (x) => ({ ...x, panes: { ...x.panes, [video]: { ...x.panes[video], options: { video: "q12.mp4", offset: 3.2, locked: true } } } }),
      (x) => ({ ...x, panes: { ...x.panes, [field]: { ...x.panes[field], options: { camera: "ds", station: 2, fov: 60 } } } }),
    ];
    for (const f of views) {
      const r = editDashboard(w, d.id, f);
      expect(r.refused).toBe(false);
      expect(r.workspace.dashboards[0]).toEqual(f(d));
    }
  });

  it("the store says why when it refuses, and agents' commands fail with the reason", () => {
    const { w, d, graph } = lockedWorkspace();
    useStudio.setState({ workspace: w });
    expect(useStudio.getState().changeDashboard((x) => ({ ...x, locked: false }), d.id)).toBe(true);
    expect(useStudio.getState().notice).toBeNull();
    useStudio.setState({ workspace: w });
    useStudio.getState().removePane(graph);
    expect(useStudio.getState().workspace).toBe(w);
    expect(useStudio.getState().notice?.text).toBe(LOCKED_NOTICE);
    useStudio.setState({ notice: null });
    useStudio.getState().addPane("table");
    expect(Object.keys(useStudio.getState().workspace.dashboards[0].panes)).toHaveLength(3);
    expect(useStudio.getState().notice?.text).toBe(LOCKED_NOTICE);
    const remove = refusalsThrow({ name: "studio.remove_pane", description: "", run: () => useStudio.getState().removePane(graph) });
    expect(() => remove.run({})).toThrow(/locked.*studio\.dashboard action unlock/);
    const hide = refusalsThrow({ name: "hide", description: "", run: () => useStudio.getState().updatePane(graph, (p) => ({ ...p, signals: p.signals.map((s) => ({ ...s, hidden: true })) })) });
    expect(() => hide.run({})).not.toThrow();
  });
});

describe("agent commands", () => {
  it("say when a pane isn't there", () => {
    const { w, graph } = lockedWorkspace();
    useStudio.setState({ workspace: { ...w, dashboards: [{ ...w.dashboards[0], locked: false }] } });
    const run = (name: string, args: object) => studioCommands({} as StudioHost).find((c) => c.name === name)!.run(args as Record<string, unknown>);
    expect(() => run("studio.remove_pane", { pane: "nope" })).toThrow("No pane nope");
    expect(() => run("studio.configure_pane", { pane: "nope", title: "x" })).toThrow("No pane nope");
    run("studio.remove_pane", { pane: graph });
    expect(useStudio.getState().workspace.dashboards[0].panes[graph]).toBeUndefined();
  });
});

describe("adding a library log", () => {
  it("shows why a log that can't be read wasn't added", async () => {
    useStudio.setState({ error: undefined });
    const host = { readLibraryLog: () => Promise.reject(new Error("The file is gone.")) } as unknown as StudioHost;
    await expect(addLibraryLog(host, "x")).rejects.toThrow("The file is gone.");
    expect(useStudio.getState().error).toBe("The file is gone.");
    useStudio.setState({ error: undefined });
  });
});

describe("duplicating a dashboard", () => {
  it("gives the copy its own dashboard and pane ids, with the tiling pointing at them", () => {
    const { d } = lockedWorkspace();
    const copy = duplicateDashboard(d);
    expect(copy.id).not.toBe(d.id);
    expect(copy.name).toBe("Match copy");
    expect(copy.locked).toBe(false);
    const before = paneOrder(d.root),
      after = paneOrder(copy.root);
    expect(after).toHaveLength(before.length);
    for (const id of after) {
      expect(before).not.toContain(id);
      expect(copy.panes[id].id).toBe(id);
    }
    expect(after.map((id) => copy.panes[id].kind)).toEqual(before.map((id) => d.panes[id].kind));
    expect(Object.keys(copy.panes).sort()).toEqual([...after].sort());
    // The original is untouched.
    expect(paneOrder(d.root)).toEqual(before);
  });
});

describe("robot size on the 2D and 3D fields", () => {
  afterEach(() => localStorage.removeItem(PROJECT_KEY));
  it("reads one meaning for every saved value", () => {
    const inch = 0.0254;
    expect(robotSizeFor({ robotSize: "30" }).size).toEqual([30 * inch, 30 * inch]);
    expect(robotSizeFor({ robotSize: "24" }).size).toEqual([24 * inch, 24 * inch]);
    expect(robotSizeFor({ robotSize: 0.9 }).size).toEqual([0.9, 0.9]);
    expect(robotSizeFor(undefined).id).toBe("30");
    expect(robotSizeFor({ robotSize: "nonsense" }).id).toBe("30");
    // The project's robot when there is no project: the default, never NaN.
    expect(robotSizeFor({ robotSize: "project" }).size.every(Number.isFinite)).toBe(true);
    localStorage.setItem(PROJECT_KEY, JSON.stringify({ robot: { length: 0.8, width: 0.7 } }));
    expect(robotSizeFor({ robotSize: "project" }).size).toEqual([0.8, 0.7]);
  });
});

describe("swerve module positions", () => {
  it("are angles only; states keep their speeds", () => {
    const rot = (r: number) => ({ value: r });
    expect(moduleStates([{ distance: 12.5, angle: rot(0.5) }])).toEqual([{ speed: 0, angle: 0.5, angleOnly: true }]);
    expect(moduleStates([{ speed: 3, angle: rot(0.5) }])).toEqual([{ speed: 3, angle: 0.5 }]);
    expect(moduleStates([{ velocity: -2, angle: rot(1) }])).toEqual([{ speed: -2, angle: 1 }]);
  });
});

describe("console", () => {
  it("keeps a message logged twice in a row", () => {
    const log = new LiveLog("t.wpilog");
    const msgs = log.entry("messages", "string");
    for (const [t, text] of [
      [1, "Retrying CAN"],
      [2, "Retrying CAN"],
      [2, "Retrying CAN"], // the same record written twice
      [3, "ok"],
    ] as const)
      log.append(msgs, t * 1e6, encodeValue("string", text)!);
    expect(consoleLines(log.snapshot(), ["messages"]).map((l) => [l.t, l.text])).toEqual([
      [1, "Retrying CAN"],
      [2, "Retrying CAN"],
      [3, "ok"],
    ]);
  });
});

describe("unit guessing", () => {
  it.each([
    // Feedforward and PID gains are not units.
    ["/Arm/kA", null],
    ["/Arm/kS", null],
    ["/Arm/kV", null],
    ["/Elevator/kG", null],
    ["Drive_kV", null],
    // Words that are also units need a separator.
    ["/Elevator/HeightMin", null],
    ["/Elevator/HeightMax", null],
    ["/Intake/RollerIn", null],
    ["/Wrist/AngleCal", null],
    ["/Arm/Pot", null],
    ["/Arm/ArmPot", null],
    ["/Drive/Messages", null],
    ["/Loop/time_s", "seconds"],
    ["/Climber/travel_in", "inches"],
    ["/Match/elapsed_min", "minutes"],
    ["/Drive/Current_A", "amps"],
    ["/Battery voltage v", "volts"],
    // Known unit tokens after a capital still work.
    ["/Drive/VelocityRadPerSec", "radiansPerSecond"],
    ["/Arm/PositionMeters", "meters"],
    ["/Shooter/SpeedRPM", "rotationsPerMinute"],
    ["/Motor/SupplyCurrentAmps", "amps"],
    ["/Loop/TimeMs", "milliseconds"],
    ["/Arm/AngleDeg", "degrees"],
    ["/Climber/TravelInches", "inches"],
    ["/Match/ElapsedMinutes", "minutes"],
    // New units.
    ["/Drive/AccelMetersPerSecondSquared", "metersPerSecondSquared"],
    ["/Arm/TorqueNewtonMeters", "newtonMeters"],
    ["/Arm/torque_nm", "newtonMeters"],
    ["/Robot/MassKg", "kilograms"],
    ["/Robot/mass_kg", "kilograms"],
    ["/Robot/WeightLbs", "pounds"],
    ["/Arm/MoiKgM2", "kilogramSquareMeters"],
  ])("%s → %s", (name, unit) => {
    expect(unitForName(name)).toBe(unit);
  });

  it.each([
    ["m/s^2", "metersPerSecondSquared"],
    ["m/s²", "metersPerSecondSquared"],
    ["rad/s^2", "radiansPerSecondSquared"],
    ["N*m", "newtonMeters"],
    ["N·m", "newtonMeters"],
    ["kg", "kilograms"],
    ["kg*m^2", "kilogramSquareMeters"],
    ["N", "newtons"],
    ["lbs", "pounds"],
  ])("metadata unit %s → %s", (text, unit) => {
    expect(unitForMetadata(JSON.stringify({ unit: text }))).toBe(unit);
  });
});

describe("a pane whose view crashes", () => {
  it("shows the error in that pane with a Retry, and Retry mounts the view again", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let broken = true;
    function View() {
      if (broken) throw new Error("bad signal value");
      return <p>graph drawn</p>;
    }
    function Page() {
      const [n] = useState(0);
      return (
        <div>
          <section aria-label="Graph">
            <PaneErrorBoundary>
              <View key={n} />
            </PaneErrorBoundary>
          </section>
          <section aria-label="Table">
            <PaneErrorBoundary>
              <p>table drawn</p>
            </PaneErrorBoundary>
          </section>
        </div>
      );
    }
    render(<Page />);
    expect(screen.getByRole("alert").textContent).toContain("bad signal value");
    expect(screen.getByText("table drawn")).toBeTruthy();
    broken = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("graph drawn")).toBeTruthy();
    quiet.mockRestore();
  });
});
