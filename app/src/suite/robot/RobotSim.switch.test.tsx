import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MACHINES_FILE, WORKTREE } from "../core/review/report.ts";

// Two robots: the last project's (a shooter) and the one opened now (an arm). The Simulation page
// must drop the first robot's code, states and running program when the open project switches.
const ROBOTS: Record<string, { id: string; states: Record<string, string> }> = {
  "/robots/shooter": { id: "Shooter", states: { OFF: "Off", FIRING: "Firing" } },
  "/robots/arm": { id: "Arm", states: { STOWED: "Stowed", SCORING: "Scoring" } },
};
const machinesOf = (repo: string) =>
  JSON.stringify({ machines: [{ id: ROBOTS[repo].id, inputs: {}, states: ROBOTS[repo].states, transitions: [] }] });

const calls: { name: string; args: Record<string, unknown> }[] = [];
let sessions = 0;
vi.mock("../native", () => ({
  desktop: true,
  nativeRead: vi.fn(),
  invoke: vi.fn(async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "review_snapshot") return { rev: WORKTREE, label: "This computer", files: { [MACHINES_FILE]: machinesOf(String(args.repo)) } };
    if (name === "review_sim_prepare") return { dir: `/build${String(args.repo)}`, cached: true };
    if (name === "sim_session_start") {
      const id = `session-${++sessions}`;
      const robot = ROBOTS[String(args.dir).replace("/build", "")];
      return { id, folder: `/sessions/${id}`, state: JSON.stringify({ time: 0, mode: "disabled", states: { [robot.id]: Object.keys(robot.states)[0] } }) };
    }
    if (name === "sim_session_send") return JSON.stringify({ time: 0.02, mode: "disabled", states: {} });
    if (name === "sim_session_stop") return { log: null };
    return undefined;
  }),
}));
// jsdom has no scrolling (the activity list keeps its newest line in view).
Element.prototype.scrollTo = () => {};
const { RobotSim } = await import("./RobotSim");

/** The open project switching to another robot's code (SuiteApp: useRepoFollowsProject). */
const openRobot = (repo: string) =>
  act(() => {
    localStorage.setItem("mayhem.review.repo", repo);
    window.dispatchEvent(new CustomEvent("mayhem-robot-repo"));
  });

beforeEach(() => {
  calls.length = 0;
  sessions = 0;
  localStorage.clear();
  localStorage.setItem("mayhem.review.repo", "/robots/shooter");
});

describe("Simulation follows the open project's robot code", () => {
  it("shows the new robot's states and restarts the program on its code, ending the last robot's", async () => {
    render(<RobotSim />);
    fireEvent.click(await screen.findByRole("button", { name: "Start" }));
    expect(await screen.findByRole("button", { name: "Go to Shooter Off" })).toBeTruthy();

    // As SuiteApp switches: no robot code while the arm's repository is looked up, then the arm's.
    openRobot("");
    openRobot("/robots/arm");

    // The arm's states, never the shooter's.
    expect(await screen.findByRole("button", { name: "Go to Arm Stowed" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Go to Shooter/ })).toBeNull();
    // The shooter's program ended; the arm's code was built and started in its place.
    expect(calls).toContainEqual({ name: "sim_session_stop", args: { id: "session-1" } });
    expect(calls.filter((c) => c.name === "review_sim_prepare").map((c) => c.args.repo)).toEqual(["/robots/shooter", "/robots/arm"]);
    expect(calls.filter((c) => c.name === "sim_session_start").map((c) => c.args.dir)).toEqual(["/build/robots/shooter", "/build/robots/arm"]);
    expect(await screen.findByText(/Restarted on arm/)).toBeTruthy();
  });

  it("after a switch, Start builds and shows only the open robot's code", async () => {
    render(<RobotSim />);
    await screen.findByRole("button", { name: "Start" });
    openRobot("/robots/arm");
    fireEvent.click(await screen.findByRole("button", { name: "Start" }));
    expect(await screen.findByRole("button", { name: "Go to Arm Stowed" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Go to Shooter/ })).toBeNull();
    await waitFor(() => expect(calls.filter((c) => c.name === "review_sim_prepare").map((c) => c.args.repo)).toEqual(["/robots/arm"]));
  });
});
