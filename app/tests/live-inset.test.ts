import { beforeEach, describe, expect, it } from "vitest";
import { clampInset, INSET_FLOOR, INSET_ZOOM, presetInset, savedInset } from "../src/suite/robot/Live3D";

const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe("the robot close-up's camera", () => {
  beforeEach(() => localStorage.clear());

  it("never goes inside the robot, under the carpet, or off to look at nothing", () => {
    const inside = clampInset({ ...presetInset("quarter"), eye: [0.1, 0, 0.35] });
    expect(dist(inside.eye, inside.target)).toBeCloseTo(INSET_ZOOM.min, 5);
    const far = clampInset({ ...presetInset("quarter"), eye: [40, 0, 5] });
    expect(dist(far.eye, far.target)).toBeCloseTo(INSET_ZOOM.max, 5);
    expect(clampInset({ ...presetInset("side"), eye: [0, 2, -1] }).eye[2]).toBe(INSET_FLOOR);
    const panned = clampInset({ ...presetInset("quarter"), target: [8, 0, -2] });
    expect(Math.hypot(panned.target[0], panned.target[1])).toBeCloseTo(1.5, 5);
    expect(panned.target[2]).toBe(0);
    // Panned off to one side and zoomed in, the eye still stays out of the robot.
    const intoRobot = clampInset({ ...presetInset("quarter"), target: [1, 0, 0.3], eye: [0.3, 0, 0.3] });
    expect(dist(intoRobot.eye, [0, 0, 0.3])).toBeGreaterThanOrEqual(INSET_ZOOM.min - 1e-9);
  });

  it("starts at the 3/4 preset, and comes back as it was left for each project's robot code", () => {
    expect(savedInset("/robots/a")).toEqual(presetInset("quarter"));
    const moved = { view: "side" as const, eye: [1, -1.2, 0.8] as [number, number, number], target: [0.1, 0, 0.3] as [number, number, number], frame: "field" as const };
    localStorage.setItem("mayhem.live-inset./robots/a", JSON.stringify(moved));
    expect(savedInset("/robots/a")).toEqual(moved);
    expect(savedInset("/robots/b")).toEqual(presetInset("quarter"));
    localStorage.setItem("mayhem.live-inset./robots/b", "{not json");
    expect(savedInset("/robots/b")).toEqual(presetInset("quarter"));
    localStorage.setItem("mayhem.live-inset./robots/b", JSON.stringify({ ...moved, eye: [1, "x", 0] }));
    expect(savedInset("/robots/b")).toEqual(presetInset("quarter"));
  });
});
