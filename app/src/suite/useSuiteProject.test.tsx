import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SuiteProject } from "./core/model.ts";
import { sampleProject } from "./core/sample.ts";

// The desktop bridge with one project file "on disk".
const FILE = "/robot/robot.mayhem.json";
let disk: SuiteProject;
vi.mock("./native", () => ({
  desktop: true,
  invoke: vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "suite_project_stamp") return JSON.stringify(disk);
    if (name === "read_suite_project") return structuredClone(disk);
    if (name === "write_suite_project") disk = structuredClone(args.project as SuiteProject);
    if (name === "take_opened_projects") return [];
    return null;
  }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => FILE, save: async () => FILE }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
const { useSuiteProject } = await import("./useSuiteProject");
const { PROJECT_KEY, setProjectLink } = await import("./storage");

const named = (name: string, revision: number): SuiteProject => ({ ...structuredClone(sampleProject), name, revision });
const store = (p: SuiteProject) => localStorage.setItem(PROJECT_KEY, JSON.stringify(p));
const stored = () => JSON.parse(localStorage.getItem(PROJECT_KEY)!) as SuiteProject;

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("the linked project in a second window", () => {
  it("shows an edit made in the other window, and can then edit it", async () => {
    disk = named("Before", 4);
    store(disk);
    setProjectLink(disk.id, FILE);
    const { result } = renderHook(() => useSuiteProject());
    await waitFor(() => expect(result.current.projectPath).toBe(FILE));
    // The other window saves its edit where both windows keep the project, then to the file.
    store(named("Edited in the other window", 5));
    disk = named("Edited in the other window", 5);
    await waitFor(() => expect(result.current.project.name).toBe("Edited in the other window"), { timeout: 4000 });

    act(() => void result.current.commit((p) => void (p.name = "Edited here")));
    expect(result.current.notice).toBe("");
    expect(stored().name).toBe("Edited here");
    await waitFor(() => expect(disk.name).toBe("Edited here"));
  });
});

describe("when the browser can't save", () => {
  it("undo and redo say so and leave the project and its history alone", async () => {
    store(named("First", 0));
    const { result } = renderHook(() => useSuiteProject());
    act(() => void result.current.commit((p) => void (p.name = "Second")));
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    });
    act(() => result.current.undo());
    expect(result.current.project.name).toBe("Second");
    expect(result.current.notice).toMatch(/quota/);
    full.mockRestore();
    act(() => result.current.undo());
    expect(result.current.project.name).toBe("First");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    });
    act(() => result.current.redo());
    expect(result.current.project.name).toBe("First");
    expect(result.current.notice).toMatch(/quota/);
  });
});

describe("Open project file", () => {
  it("asks before replacing newer edits of the same project with an older file", async () => {
    disk = named("In the file", 1);
    store(named("My edits", 6));
    const { result } = renderHook(() => useSuiteProject());
    await act(() => result.current.openNativeProject());
    await waitFor(() => expect(result.current.diskConflict).toBe(true), { timeout: 4000 });
    expect(result.current.project.name).toBe("My edits");
    expect(stored().name).toBe("My edits");
    expect(disk.name).toBe("In the file");
  });
});

describe("Validate and apply (the project as JSON)", () => {
  it("removes step groups that were deleted from the text", () => {
    const group = { id: "cycle", name: "Cycle", params: [], initial: "go", nodes: [{ id: "go", name: "Go", kind: "action", timeout: 3, action: "arm.up" }], transitions: [] };
    store({ ...named("With a group", 1), groups: [group] } as SuiteProject);
    const { result } = renderHook(() => useSuiteProject());
    expect(result.current.project.groups).toHaveLength(1);
    const { groups: _, ...without } = result.current.project;
    let applied = false;
    act(() => void (applied = result.current.applyJson(JSON.stringify(without))));
    expect(applied).toBe(true);
    expect(result.current.project.groups).toBeUndefined();
    expect(stored().groups).toBeUndefined();
  });
});
