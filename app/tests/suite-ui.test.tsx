import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import SuiteApp, { preloadPages } from "../src/suite/SuiteApp";
import { PROJECT_KEY } from "../src/suite/storage";
import { sampleProject } from "../src/suite/core/sample";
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
// Pages are separate chunks; load them all so a page shows on the first render.
beforeAll(() => preloadPages());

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
it("keeps autonomous controls inside Autos and preserves the routine when switching tools", () => {
  render(<SuiteApp />);
  expect(screen.getByRole("complementary",{name:"Autonomous routines"})).toBeTruthy();
  for(const name of ["State machines", "Logs", "Robot", "Changes", "Overview"]){
    fireEvent.click(screen.getByRole("button",{name,exact:true}));
    expect(screen.queryByRole("complementary",{name:"Autonomous routines"})).toBeNull();
    expect(screen.queryByRole("button",{name:"Export project",exact:true})).toBeNull();
    expect(screen.queryByRole("button",{name:"Preview",exact:true})).toBeNull();
  }
  fireEvent.click(screen.getByRole("button",{name:"Autonomous",exact:true}));
  expect(screen.getByRole("button",{name:"Collect & score",exact:true})).toBeTruthy();
  fireEvent.click(screen.getByRole("button",{name:"Robot",exact:true}));
  expect(screen.queryByRole("complementary",{name:"Autonomous routines"})).toBeNull();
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
  expect(screen.getByRole("button", { name: "Switch project" }).textContent).toContain("Practice robot");
  expect(screen.queryByRole("button", { name: "Collect & score", exact: true })).toBeNull();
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
    fireEvent.click(screen.getByRole("button", { name: "With actions", exact: true }));
    expect(screen.getByText(/Set simulated callback results/)).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Piece detected" })).toBeTruthy();
  } finally { vi.useRealTimers(); }
});

it("opens on the overview by default with a card per routine that leads into the editor", () => {
  localStorage.removeItem("mayhem.page.v1");
  render(<SuiteApp />);
  expect(screen.getByRole("heading", { name: "Competition robot", level: 1 })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open editor for Collect & score" }));
  expect(screen.getByRole("complementary", { name: "Autonomous routines" })).toBeTruthy();
  expect(localStorage.getItem("mayhem.page.v1")).toBe("autos");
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
  expect(screen.getByRole("heading", { name: "Robot", level: 1 })).toBeTruthy();
  expect(screen.getByRole("switch", { name: /Collect logs whenever the robot is plugged in/ })).toBeTruthy();
});
it("derives the robot address from the team number", () => {
  localStorage.setItem("mayhem.page.v1", "robot");
  render(<SuiteApp />);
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
/** Opens another page from the sidebar. */
const openPage = (name: string) =>
  fireEvent.click(within(screen.getByRole("navigation", { name: "Suite tools" })).getByRole("button", { name: new RegExp(`^${name}`) }));
it("shows on State machines the routine now open in Autos, not the one open before", () => {
  render(<SuiteApp />);
  openPage("State machines");
  const listed = () => document.querySelector(".mx-machine-list button.is-active span")?.textContent;
  expect(listed()).toBe("Collect & score");
  openPage("Autonomous");
  fireEvent.click(screen.getByRole("button", { name: "Create routine" }));
  const created = JSON.parse(localStorage.getItem(PROJECT_KEY)!).routines.at(-1).name;
  openPage("State machines");
  expect(listed()).toBe(created);
  expect(document.querySelectorAll(".mx-state")).toHaveLength(1);
});
it("can replay a log or generate constraints again after leaving the page while one was being worked on", async () => {
  render(<SuiteApp />);
  // The workers here never answer; leaving the page ends them.
  fireEvent.click(screen.getByRole("button", { name: "Whole path", exact: true }));
  const generate = () => screen.getByRole("button", { name: "Generate", exact: true }) as HTMLButtonElement;
  fireEvent.click(generate());
  expect(generate().disabled).toBe(true);
  openPage("State machines");
  openPage("Autonomous");
  expect(generate().disabled).toBe(false);

  openPage("State machines");
  fireEvent.click(screen.getByRole("button", { name: /Intake state machine/ }));
  const file = new File(["log"], "match.wpilog");
  Object.assign(file, { arrayBuffer: async () => new ArrayBuffer(3) });
  const input = document.querySelector<HTMLInputElement>('input[accept=".wpilog,.json"]')!;
  await act(async () => void fireEvent.change(input, { target: { files: [file] } }));
  expect(screen.getByText("Reading…")).toBeTruthy();
  openPage("Autonomous");
  openPage("State machines");
  expect(screen.queryByText("Reading…")).toBeNull();
});
it("goes back to the saved number when a typed one can't be used", () => {
  render(<SuiteApp />);
  const field = screen.getByLabelText("Autonomous field editor");
  fireEvent.click(screen.getByRole("button", { name: "Create routine" }));
  fireEvent.pointerDown(field, { clientX: 5, clientY: 4, button: 0 });
  const x = screen.getByRole("spinbutton", { name: "X position", exact: true }) as HTMLInputElement;
  const saved = x.value;
  fireEvent.change(x, { target: { value: "900" } });
  fireEvent.blur(x);
  expect(screen.getByText(/^Change not applied/)).toBeTruthy();
  expect(x.value).toBe(saved);
});
it("doesn't change the routine from keys pressed in a dialog over the editor", () => {
  render(<SuiteApp />);
  const steps = () => (JSON.parse(localStorage.getItem(PROJECT_KEY) ?? "null")?.routines[0].nodes.length);
  fireEvent.click(screen.getByRole("button", { name: "Create routine" }));
  const field = screen.getByLabelText("Autonomous field editor");
  fireEvent.pointerDown(field, { clientX: 5, clientY: 4, button: 0 });
  expect(steps()).toBeDefined();
  fireEvent.keyDown(document.body, { key: "?" });
  const close = screen.getByRole("dialog", { hidden: true }).querySelector("button")!;
  const saved = localStorage.getItem(PROJECT_KEY);
  fireEvent.keyDown(close, { key: "Delete" });
  fireEvent.keyDown(close, { key: "z", metaKey: true });
  expect(localStorage.getItem(PROJECT_KEY)).toBe(saved);
});
it("uses the team number it shows, also when more is typed than a team number has", () => {
  localStorage.setItem("mayhem.page.v1", "robot");
  render(<SuiteApp />);
  fireEvent.click(screen.getByRole("button", { name: "Connection", exact: true }));
  const team = screen.getByLabelText("Team number") as HTMLInputElement;
  fireEvent.change(team, { target: { value: "123456" } });
  expect(team.value).toBe("12345");
  expect(JSON.parse(localStorage.getItem("mayhem.robot.v1")!).team).toBe(12345);
});
it("keeps what was typed for a new input when it can't be added", () => {
  localStorage.setItem("mayhem.page.v1", "robot");
  render(<SuiteApp />);
  fireEvent.click(screen.getByRole("button", { name: "Specs & limits", exact: true }));
  const key = screen.getByLabelText("New signal key") as HTMLInputElement;
  const name = screen.getByLabelText("New signal name") as HTMLInputElement;
  fireEvent.change(key, { target: { value: "pieceDetected" } });
  fireEvent.change(name, { target: { value: "Second beam break" } });
  fireEvent.click(screen.getByRole("button", { name: "Add input" }));
  expect(screen.getByText(/^Change not applied/)).toBeTruthy();
  expect([key.value, name.value]).toEqual(["pieceDetected", "Second beam break"]);
  fireEvent.change(key, { target: { value: "secondBeam" } });
  fireEvent.click(screen.getByRole("button", { name: "Add input" }));
  expect([key.value, name.value]).toEqual(["", ""]);
});
it("doesn't say range limits were updated when they were refused", () => {
  render(<SuiteApp />);
  fireEvent.click(screen.getByRole("button", { name: "Whole path", exact: true }));
  fireEvent.click(screen.getByRole("button", { name: "Range", exact: true }));
  const speed = screen.getByRole("spinbutton", { name: "Max speed", exact: true });
  fireEvent.change(speed, { target: { value: "3" } });
  fireEvent.blur(speed);
  // Another window saves the project meanwhile, so this window's change is refused.
  const other = { ...JSON.parse(localStorage.getItem(PROJECT_KEY) ?? JSON.stringify(sampleProject)), revision: 40 };
  localStorage.setItem(PROJECT_KEY, JSON.stringify(other));
  fireEvent.click(screen.getByRole("button", { name: "Apply range limits" }));
  expect(screen.getByText(/^Change not applied/)).toBeTruthy();
});
it("keeps the focused leg, and the zoom of the field and the state graph, while another page is open", () => {
  render(<SuiteApp />);
  const leg = () => document.querySelector('.mx-legs [aria-pressed="true"]')?.textContent;
  const all = leg();
  fireEvent.keyDown(document.body, { key: "]" });
  const focused = leg();
  expect(focused).not.toBe(all);
  openPage("State machines");
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  const fit = () => document.querySelector('.mx-graph-zoom [title="Fit the whole graph"]')?.getAttribute("aria-pressed");
  expect(fit()).toBe("false");
  openPage("Autonomous");
  expect(leg()).toBe(focused);
  const field = () => screen.getByLabelText("Autonomous field editor").getAttribute("viewBox");
  const framed = field();
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  const zoomed = field();
  expect(zoomed).not.toBe(framed);
  openPage("State machines");
  expect(fit()).toBe("false");
  openPage("Autonomous");
  expect(field()).toBe(zoomed);
});
