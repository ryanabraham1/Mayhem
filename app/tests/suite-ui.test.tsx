import { beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import SuiteApp from "../src/suite/SuiteApp";
import { PROJECT_KEY } from "../src/suite/storage";
import { IDBFactory } from "fake-indexeddb";
class FakeWorker {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  postMessage() {}
  terminate() {}
}
vi.stubGlobal("Worker", FakeWorker);
class Point {
  constructor(
    public x = 0,
    public y = 0,
  ) {}
  matrixTransform() {
    return this;
  }
}
Object.assign(globalThis, { DOMPoint: Point });
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("indexedDB", new IDBFactory());
  // Most tests exercise the autonomous editor; the app remembers the last page.
  localStorage.setItem("mayhem.page.v1", "autos");
});
const pressed = (name: string) =>
  screen.getByRole("button", { name, exact: true }).getAttribute("aria-pressed");
it("creates an empty routine, places a goal by clicking the field, then supports undo/redo", () => {
  render(<SuiteApp />);
  fireEvent.click(screen.getByRole("button", { name: "Create routine" }));
  const field = screen.getByLabelText("Autonomous field editor");
  fireEvent.pointerDown(field, { clientX: 5, clientY: 4, button: 0 });
  expect(screen.getByRole("button", { name: '1 Pose 1',exact:true })).toBeTruthy();
  fireEvent.keyDown(document.body, { key: "z", metaKey: true });
  expect(screen.queryByRole("button", { name: '1 Pose 1',exact:true })).toBeNull();
  fireEvent.keyDown(document.body, { key: "z", metaKey: true, shiftKey: true });
  expect(screen.getByRole("button", { name: '1 Pose 1',exact:true })).toBeTruthy();
});
it("switches the full workspace theme and restores the choice after reopening", () => {
  const view = render(<SuiteApp />);
  fireEvent.click(screen.getByRole("button", { name: "Switch to dark mode" }));
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(localStorage.getItem("mayhem.theme")).toBe("dark");
  view.unmount();
  render(<SuiteApp />);
  expect(
    screen.getByRole("button", { name: "Switch to light mode" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Switch to light mode" }));
  expect(document.documentElement.dataset.theme).toBe("light");
});
it("changes placement tools with shortcuts without changing them while typing", () => {
  render(<SuiteApp />);
  fireEvent.keyDown(document.body, { key: "t" });
  expect(pressed("Any heading")).toBe("true");
  fireEvent.keyDown(screen.getByLabelText("State name"), { key: "w" });
  expect(pressed("Any heading")).toBe("true");
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(pressed("Select")).toBe("true");
  for (const name of ["Pose", "Any heading", "Pass through", "Draw"]) {
    fireEvent.click(screen.getByRole("button", { name, exact: true }));
    expect(pressed(name)).toBe("true");
  }
});
it("does not reset the preview just by selecting an existing goal", () => {
  render(<SuiteApp />);
  const savedBefore = localStorage.getItem(PROJECT_KEY);
  const goal = screen.getByLabelText("Select goal Approach pickup");
  fireEvent.pointerDown(goal, {
    clientX: 5.8,
    clientY: 5.6,
    button: 0,
    pointerId: 1,
  });
  fireEvent.pointerUp(goal, {
    clientX: 5.8,
    clientY: 5.6,
    button: 0,
    pointerId: 1,
  });
  expect(localStorage.getItem(PROJECT_KEY)).toBe(savedBefore);
});
it("edits the routine start without changing the robot default and inserts a first goal from Start", () => {
  render(<SuiteApp />);
  fireEvent.click(
    screen.getByRole("button", { name: "Starting pose", exact: true }),
  );
  const input = screen.getByRole("spinbutton", {
    name: "Starting X",
    exact: true,
  });
  fireEvent.change(input, { target: { value: "1.8" } });
  fireEvent.blur(input);
  let saved = JSON.parse(localStorage.getItem(PROJECT_KEY)!);
  expect(saved.routines[0].start.x).toBe(1.8);
  expect(saved.robot.start.x).toBe(1.4);
  fireEvent.click(screen.getByRole("button", { name: "Close inspector" }));
  fireEvent.keyDown(document.body, { key: "w" });
  fireEvent.pointerDown(screen.getByLabelText("Autonomous field editor"), {
    clientX: 2.4,
    clientY: 3,
    button: 0,
  });
  saved = JSON.parse(localStorage.getItem(PROJECT_KEY)!);
  const r = saved.routines[0];
  expect(r.nodes[0].goal.x).toBe(2.4);
  expect(r.initial).toBe(r.nodes[0].id);
  expect(
    r.transitions.find((t: { from: string }) => t.from === r.initial).to,
  ).toBe("pickup");
});
it("keeps autonomous controls inside Autos and preserves the routine when switching tabs", () => {
  render(<SuiteApp />);
  expect(screen.getByRole("list", { name: "Steps" })).toBeTruthy();
  for (const name of ["Review", "Robot", "Logs", "Settings"]) {
    fireEvent.click(screen.getByRole("button", { name, exact: true }));
    expect(screen.queryByRole("list", { name: "Steps" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Play simulation", exact: true })).toBeNull();
  }
  fireEvent.click(screen.getByRole("button", { name: "Autos", exact: true }));
  expect(screen.getByRole("button", { name: "Collect & score", exact: true })).toBeTruthy();
});
it("keeps every page in the top bar, and opens pages of older versions where their contents moved", () => {
  const view = render(<SuiteApp />);
  const tabs = within(screen.getByRole("navigation", { name: "Suite tools" })).getAllByRole("button");
  expect(tabs.map((b) => b.getAttribute("aria-label"))).toEqual(["Review", "Autos", "Robot", "Logs", "Settings"]);
  view.unmount();
  for (const [old, section] of [["states", "State machines"], ["sim", "Simulate"]]) {
    localStorage.setItem("mayhem.page.v1", old);
    const moved = render(<SuiteApp />);
    expect(pressed(section)).toBe("true");
    moved.unmount();
  }
  localStorage.setItem("mayhem.page.v1", "overview");
  render(<SuiteApp />);
  expect(screen.getByRole("button", { name: "Review" }).getAttribute("aria-current")).toBe("page");
});
it("shows the open auto as a state machine and comes back", () => {
  render(<SuiteApp />);
  fireEvent.click(screen.getByRole("button", { name: "More auto actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Show as state machine" }));
  expect(screen.getByLabelText("State graph")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back to the field" }));
  expect(screen.getByLabelText("Autonomous field editor")).toBeTruthy();
});

it("replays recorded frames after scrubbing instead of jumping to the live end", async () => {
  vi.useFakeTimers();
  try {
    render(<SuiteApp />);
    fireEvent.click(screen.getByRole("button", {name:"Play simulation"}));
    for(let i=0;i<8;i++) await act(()=>vi.advanceTimersByTimeAsync(45));
    fireEvent.click(screen.getByRole("button", {name:"Pause simulation"}));
    const slider=screen.getByRole("slider",{name:"Preview time"}) as HTMLInputElement;
    const end=Number(slider.max);
    expect(end).toBeGreaterThan(4);
    fireEvent.change(slider,{target:{value:"0"}});
    fireEvent.click(screen.getByRole("button", {name:"Play simulation"}));
    await act(()=>vi.advanceTimersByTimeAsync(45));
    expect(Number(slider.value)).toBeGreaterThan(0);
    expect(Number(slider.value)).toBeLessThan(end);
  } finally {vi.useRealTimers();}
});

it("creates, renames, and switches projects while preserving the previous workspace", async () => {
  render(<SuiteApp />);
  fireEvent.click(screen.getByRole("button", { name: "Switch project" }));
  fireEvent.change(screen.getByLabelText("New project name"), { target: { value: "Practice robot" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create project", exact: true })));
  expect(screen.queryByRole("button", { name: "Collect & score", exact: true })).toBeNull();
  expect(screen.getByRole("button", { name: "Switch project" }).textContent).toContain("Practice robot");
  fireEvent.click(screen.getByRole("button", { name: "Switch project" }));
  fireEvent.change(screen.getByLabelText("Project name"), { target: { value: "Practice v2" } });
  fireEvent.click(screen.getByRole("button", { name: "Rename", exact: true }));
  fireEvent.click(screen.getByRole("button", { name: "Switch project" }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /Competition robot.*1 routines/ })));
  expect(screen.getByRole("button", { name: "Collect & score", exact: true })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Switch project" }));
  expect(screen.getByRole("button", { name: /Practice v2/ })).toBeTruthy();
});
it("completes the sample path in the default preview and exposes full-routine inputs", async () => {
  vi.useFakeTimers();
  try {
    render(<SuiteApp />);
    fireEvent.click(screen.getByRole("button", { name: "Play simulation" }));
    for (let i = 0; i < 450; i++) await act(() => vi.advanceTimersByTimeAsync(40));
    expect(screen.getByText("Preview completed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Inputs & events" }));
    fireEvent.click(screen.getByRole("button", { name: "With actions", exact: true }));
    expect(screen.getByText(/Set simulated callback results/)).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Piece detected" })).toBeTruthy();
  } finally { vi.useRealTimers(); }
});

it("opens on Review by default, and Autos always lists every routine with its path", () => {
  localStorage.removeItem("mayhem.page.v1");
  render(<SuiteApp />);
  expect(screen.getByRole("heading", { name: "Review", level: 1 })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Autos", exact: true }));
  expect(localStorage.getItem("mayhem.page.v1")).toBe("autos");
  expect(screen.getByRole("complementary", { name: "Autonomous routines" }).querySelectorAll(".mx-mini-field").length).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Collect & score", exact: true }));
  expect(screen.getByRole("heading", { name: "Collect & score", level: 1 })).toBeTruthy();
});
it("steps a robot state machine when its simulated inputs change", () => {
  localStorage.setItem("mayhem.page.v1", "states");
  localStorage.setItem("mayhem.states.details", "open"); // the inputs live in the details panel
  render(<SuiteApp />);
  fireEvent.click(screen.getByRole("button", { name: /Intake state machine/ }));
  const active = () => document.querySelector(".mx-state.is-active")?.textContent ?? "";
  expect(active()).toContain("Idle");
  fireEvent.click(screen.getByRole("switch", { name: "Intake requested" }));
  expect(active()).toContain("Acquiring");
  fireEvent.click(screen.getByRole("button", { name: "Reset", exact: true }));
  expect(active()).toContain("Idle");
});
it("shows an inviting empty log library and links to robot collection", () => {
  localStorage.setItem("mayhem.page.v1", "logs");
  render(<SuiteApp />);
  expect(screen.getByRole("heading", { name: "Bring in your first log" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Set up robot collection" }));
  expect(screen.getByRole("heading", { name: "Settings", level: 1 })).toBeTruthy();
  expect(screen.getByRole("switch", { name: /Collect logs whenever the robot is plugged in/ })).toBeTruthy();
});
it("derives the robot address from the team number", () => {
  localStorage.setItem("mayhem.page.v1", "robot");
  render(<SuiteApp />);
  fireEvent.click(screen.getByRole("button", { name: "Settings", exact: true }));
  fireEvent.click(screen.getByRole("button", { name: "Connection", exact: true }));
  fireEvent.change(screen.getByLabelText("Team number"), { target: { value: "254" } });
  expect(screen.getByText(/roborio-254-frc\.local/)).toBeTruthy();
  expect(JSON.parse(localStorage.getItem("mayhem.robot.v1")!).team).toBe(254);
});

it("opens the shortcut sheet with ? and closes it", () => {
  render(<SuiteApp />);
  fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
  expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
  expect(screen.getByText("Snap heading to 15°")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close shortcuts" }));
  expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull();
});
it("edits a step of a step group: parameter values for that use, everything else for every use", async () => {
  const { sampleProject } = await import("../src/suite/core/sample.ts");
  const { DEFAULT_GOAL, parseProject } = await import("../src/suite/core/model.ts");
  const goal = (x: number, y: number) => ({ ...DEFAULT_GOAL, x, y });
  const always = { kind: "always" };
  const project = {
    ...structuredClone(sampleProject),
    signals: [],
    groups: [
      {
        id: "cycle", name: "Cycle", params: [{ name: "pickup" }, { name: "next" }],
        nodes: [
          { id: "pickup", name: "Pickup", kind: "pose", timeout: 15, goal: "$pickup" },
          { id: "arm", name: "Arm", kind: "action", timeout: 3, action: "arm.up" },
        ],
        transitions: [
          { id: "got", from: "pickup", to: "arm", condition: always },
          { id: "up", from: "arm", to: "$next", condition: always },
        ],
      },
    ],
    routines: [
      {
        id: "two", name: "Two cycles", initial: "c1.pickup",
        nodes: [{ id: "done", name: "Done", kind: "finish", timeout: 1 }],
        transitions: [],
        uses: [
          { id: "c1", group: "cycle", name: "Cycle 1", args: { pickup: goal(3, 1), next: "c2.pickup" } },
          { id: "c2", group: "cycle", name: "Cycle 2", args: { pickup: goal(5, 1), next: "done" } },
        ],
      },
    ],
  };
  localStorage.setItem(PROJECT_KEY, JSON.stringify(parseProject(JSON.stringify(project))));
  render(<SuiteApp />);
  const saved = () => JSON.parse(localStorage.getItem(PROJECT_KEY)!);
  const node = (id: string) => saved().routines[0].nodes.find((n: { id: string }) => n.id === id);
  // The pose is a parameter: moving cycle 2's pickup changes only cycle 2.
  fireEvent.click(screen.getByRole("button", { name: "4 Pickup (Cycle 2)", exact: true }));
  expect(screen.getByRole("note").textContent).toContain("one of 2 uses of the step group Cycle");
  expect(screen.getByRole("note").textContent).toContain("Changes to goal apply to this use only");
  const x = screen.getByRole("spinbutton", { name: "X position", exact: true });
  fireEvent.change(x, { target: { value: "5.5" } });
  fireEvent.blur(x);
  expect(saved().routines[0].uses[1].args.pickup.x).toBe(5.5);
  expect([node("c1.pickup").goal.x, node("c2.pickup").goal.x]).toEqual([3, 5.5]);
  expect(saved().groups[0].nodes[0].goal).toBe("$pickup");
  // The watchdog is in the template: changing it on one arm step changes both.
  fireEvent.click(screen.getByRole("button", { name: "3 Arm (Cycle 1)", exact: true }));
  const watchdog = screen.getByRole("spinbutton", { name: "Failure watchdog", exact: true });
  fireEvent.change(watchdog, { target: { value: "4" } });
  fireEvent.blur(watchdog);
  expect([node("c1.arm").timeout, node("c2.arm").timeout, saved().groups[0].nodes[1].timeout]).toEqual([4, 4, 4]);
  // A step of a group is not deleted on its own.
  fireEvent.click(screen.getByRole("button", { name: "Delete selected state" }));
  expect(node("c1.arm")).toBeTruthy();
});
