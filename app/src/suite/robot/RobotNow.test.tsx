import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const stamp = { sha: "abcdef1234", branch: "main", dirty: [], builtAt: "2026-11-13T10:00:00-08:00", builtBy: "maya" };
let build: () => Promise<string>;
vi.mock("../native", () => ({
  desktop: true,
  invoke: vi.fn(async (name: string) => {
    if (name === "robot_build_info") return build();
    if (name === "review_repo") return { revisions: [] };
    return [];
  }),
}));
vi.mock("../logLibrary", () => ({ useLogLibrary: () => ({ logs: [] }) }));
vi.mock("../robot", () => ({ useRobot: () => ({ host: "10.32.56.2", config: { team: 3256 } }), useLiveStatus: () => "disconnected" }));
const { RobotNow } = await import("./RobotNow");

beforeEach(() => localStorage.clear());

describe("On the robot now", () => {
  it("says when the robot can't be read, also while an earlier answer is shown", async () => {
    build = async () => JSON.stringify(stamp);
    render(<RobotNow openChanges={() => {}} />);
    const check = () => act(async () => void fireEvent.click(screen.getByRole("button", { name: "Check robot" })));
    await check();
    expect(screen.getByText("abcdef1")).toBeTruthy();
    build = async () => Promise.reject("No answer from 10.32.56.2");
    await check();
    expect(screen.getByText(/No answer from 10.32.56.2/)).toBeTruthy();
    expect(screen.getByText("abcdef1")).toBeTruthy();
  });
});
