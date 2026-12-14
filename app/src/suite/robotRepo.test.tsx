import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// review_git_root: project files under /repos/<name>/ are in that git repository; others in none.
const roots = vi.fn(async (path: string) => /^\/repos\/[^/]+/.exec(path)?.[0] ?? null);
vi.mock("./native", () => ({
  desktop: true,
  invoke: vi.fn(async (name: string, args: { path: string }) => (name === "review_git_root" ? roots(args.path) : undefined)),
}));
const { onRepoChosen, useRepoFollowsProject, useRobotRepo } = await import("./robotRepo");

/** The robot repo every page sees while `project` (its id and file) is open. */
function open(project: string, path: string | null) {
  const hook = renderHook(({ project, path }) => (useRepoFollowsProject(project, path), useRobotRepo()), { initialProps: { project, path } });
  return {
    repo: () => hook.result.current[0],
    choose: (folder: string) => act(() => hook.result.current[1](folder)),
    switchTo: (project: string, path: string | null) => hook.rerender({ project, path }),
  };
}
const settle = () => act(async () => {});

beforeEach(() => {
  localStorage.clear();
  roots.mockClear();
});

describe("the robot code folder follows the open project", () => {
  it("is the git repository the project file is in, and switches with the project", async () => {
    localStorage.setItem("mayhem.review.repo", "/repos/shooter");
    const app = open("shooter", "/repos/shooter/robot.mayhem.json");
    await settle();
    expect(app.repo()).toBe("/repos/shooter");

    app.switchTo("arm", "/repos/arm/robot.mayhem.json");
    // At once: no page goes on with the last project's robot while the new repository is looked up.
    expect(app.repo()).toBe("");
    await settle();
    expect(app.repo()).toBe("/repos/arm");
    expect(roots).toHaveBeenLastCalledWith("/repos/arm/robot.mayhem.json");
  });

  it("keeps the folder while the project file is inside it", async () => {
    localStorage.setItem("mayhem.review.repo", "/repos/arm");
    const app = open("arm", "/repos/arm/robot.mayhem.json");
    app.switchTo("arm-practice", "/repos/arm/practice.mayhem.json");
    expect(app.repo()).toBe("/repos/arm");
    await settle();
    expect(app.repo()).toBe("/repos/arm");
  });

  it("remembers a folder chosen by hand only for the project outside any repository it was chosen for", async () => {
    localStorage.setItem("mayhem.review.repoByProject.v1", "{}");
    const app = open("sketch", null);
    await settle();
    expect(app.repo()).toBe("");
    app.choose("/repos/arm");
    expect(app.repo()).toBe("/repos/arm");

    // Another project: the arm's code is not its robot.
    app.switchTo("other-sketch", "/home/someone/other.mayhem.json");
    await settle();
    expect(app.repo()).toBe("");
    app.switchTo("shooter", "/repos/shooter/robot.mayhem.json");
    await settle();
    expect(app.repo()).toBe("/repos/shooter");
    // Back to the first: its own choice again.
    app.switchTo("sketch", null);
    await settle();
    expect(app.repo()).toBe("/repos/arm");
  });

  it("gives a folder chosen by an older Mayhem (one for every project) to the project open then, and no other", async () => {
    localStorage.setItem("mayhem.review.repo", "/repos/shooter");
    const app = open("library-project", null);
    await settle();
    expect(app.repo()).toBe("/repos/shooter");
    app.switchTo("another", null);
    await settle();
    expect(app.repo()).toBe("");
  });

  it("tells the app when a person chooses a folder (to open its own project), not when the project switches it", async () => {
    const chosen: string[] = [];
    const stop = onRepoChosen((path) => chosen.push(path));
    const app = open("sketch", null);
    app.switchTo("arm", "/repos/arm/robot.mayhem.json");
    await settle();
    expect(chosen).toEqual([]);
    app.choose("/repos/shooter");
    expect(chosen).toEqual(["/repos/shooter"]);
    stop();
  });
});
