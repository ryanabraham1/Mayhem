import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { sampleProject } from "../core/sample.ts";
import { buildReport, MACHINES_FILE, type Snapshot } from "../core/review/report.ts";
import { AutosView } from "./AutosView";
import { MachinesView } from "./MachinesView";

const machine = (id: string) => ({ id, inputs: {}, states: { IDLE: "Idle", ON: "On" }, transitions: ["IDLE -> ON: always"] });
/** A version of the robot code with these machines and routines. */
const version = (rev: string, machines: string[], routines: string[]): Snapshot => ({
  rev,
  label: rev,
  files: {
    [MACHINES_FILE]: JSON.stringify({ machines: machines.map(machine) }),
    "robot.mayhem.json": JSON.stringify({ ...sampleProject, routines: routines.map((name) => ({ ...sampleProject.routines[0], id: name, name })) }),
  },
});
const old = version("main", ["Shooter"], ["Two piece"]);
const withMore = buildReport(old, version("agent/one", ["Shooter", "Climber"], ["Two piece", "Three piece"]));
const without = buildReport(old, version("agent/two", ["Shooter"], ["Two piece"]));

it("shows a machine and a routine when other versions without the picked ones are compared", () => {
  const machines = render(<MachinesView report={withMore} openScenario={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /Climber/ }));
  machines.rerender(<MachinesView report={without} openScenario={() => {}} />);
  expect(document.querySelector(".mx-rail .is-active")?.textContent).toContain("Shooter");
  expect(document.querySelector(".mx-machine-diff-main")).toBeTruthy();
  machines.unmount();

  const autos = render(<AutosView report={withMore} />);
  fireEvent.click(screen.getByRole("button", { name: /Three piece/ }));
  autos.rerender(<AutosView report={without} />);
  expect(document.querySelector(".mx-rail .is-active")?.textContent).toContain("Two piece");
  expect(document.querySelector(".mx-autos-main")).toBeTruthy();
});

it("says what changed in a machine whose states and transitions are the same", () => {
  const spec = (over: object): Snapshot => ({
    rev: "r",
    label: "r",
    files: { [MACHINES_FILE]: JSON.stringify({ machines: [{ id: "Shooter", states: { IDLE: "Idle", ON: "On" }, transitions: ["IDLE -> ON: fire"], ...over }] }) },
  });
  const report = buildReport(spec({ initial: "IDLE", inputs: { operator: { fire: { name: "Fire" } } } }), spec({ initial: "ON", inputs: { operator: { fire: { name: "Fire", event: true } } } }));
  render(<MachinesView report={report} openScenario={() => {}} />);
  const list = document.querySelector(".mx-change-list")?.textContent;
  expect(list).toContain("Starts in On (was Idle)");
  expect(list).toContain("now counts for one tick per press");
});
