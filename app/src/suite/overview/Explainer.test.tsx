import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EXPLAINER_FILE } from "../core/review/report.ts";

// One CAN device each in two parts of the robot, as team code writes them.
const constants = (part: string, id: number) => `namespace ${part.toLowerCase()} {\nconstexpr int kMotorID = ${id};\n}\n`;
const FILES: Record<string, Record<string, string>> = {
  "/robots/old": {
    "src/main/include/subsystems/shooter/ShooterConstants.h": constants("Shooter", 44),
    "src/main/include/subsystems/intake/IntakeConstants.h": constants("Intake", 21),
  },
};
const writes: { repo: string; path: string; text: string }[] = [];
let refuse = false;
vi.mock("../native", () => ({
  desktop: true,
  invoke: vi.fn(async (name: string, args: Record<string, string>) => {
    if (name === "review_snapshot") {
      if (!FILES[args.repo]) return new Promise(() => {});
      return { rev: "WORKTREE", label: "", files: FILES[args.repo] };
    }
    if (name === "review_write_file") {
      if (refuse) throw "explainer.json changed on disk";
      writes.push({ repo: args.repo, path: args.path, text: args.text });
    }
    return [];
  }),
}));
vi.mock("../robot", () => ({ useRobot: () => ({ live: { setTopics: () => {} } }), useLive: (pick: (l: { topics: object }) => unknown) => pick({ topics: {} }) }));
// The robot map as a list of its parts.
vi.mock("../changes/HardwareView", () => ({
  RobotDiagram: ({ devices, select }: { devices: { subsystem: string }[]; select: (part: string) => void }) => (
    <>{[...new Set(devices.map((d) => d.subsystem))].map((p) => <button key={p} onClick={() => select(p)}>{`map ${p}`}</button>)}</>
  ),
}));
const { Explainer } = await import("./Explainer");

beforeEach(() => {
  writes.length = 0;
  refuse = false;
  localStorage.clear();
  localStorage.setItem("mayhem.review.repo", "/robots/old");
});
const describePart = (part: string, text: string) => {
  fireEvent.click(screen.getByRole("button", { name: /Describe it/ }));
  fireEvent.change(screen.getByLabelText(`What ${part} does`), { target: { value: text } });
};

describe("describing the robot's parts", () => {
  it("saves a description to the part it was written for, whichever is picked meanwhile", async () => {
    render(<Explainer />);
    fireEvent.click(await screen.findByRole("button", { name: "map Shooter" }));
    describePart("Shooter", "Launches fuel");
    fireEvent.click(screen.getByRole("button", { name: "map Intake" }));
    expect(screen.queryByLabelText("What Intake does")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "map Shooter" }));
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Save" })));
    expect(writes.map((w) => [w.path, JSON.parse(w.text)])).toEqual([[EXPLAINER_FILE, { parts: { Shooter: "Launches fuel" } }]]);
  });

  it("says why a description couldn't be saved, and keeps it", async () => {
    render(<Explainer />);
    fireEvent.click(await screen.findByRole("button", { name: "map Shooter" }));
    describePart("Shooter", "Launches fuel");
    refuse = true;
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Save" })));
    expect(screen.getByText(/explainer.json changed on disk/)).toBeTruthy();
    expect((screen.getByLabelText("What Shooter does") as HTMLTextAreaElement).value).toBe("Launches fuel");
  });

  it("shows nothing of the last robot while another one's code is read", async () => {
    render(<Explainer />);
    await screen.findByRole("button", { name: "map Shooter" });
    act(() => {
      localStorage.setItem("mayhem.review.repo", "/robots/new");
      window.dispatchEvent(new CustomEvent("mayhem-robot-repo"));
    });
    expect(screen.queryByRole("button", { name: "map Shooter" })).toBeNull();
    expect(screen.getByText("Reading the robot code…")).toBeTruthy();
  });
});
