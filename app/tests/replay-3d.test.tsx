import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const draws = vi.hoisted(() => ({ count: 0 }));
// jsdom has no WebGL: everything but the drawing itself is real.
vi.mock("three", async (original) => {
  class WebGLRenderer {
    domElement = document.createElement("canvas");
    setPixelRatio() {}
    getPixelRatio() {
      return 1;
    }
    setSize(width: number, height: number) {
      Object.assign(this.domElement, { width, height });
    }
    setScissorTest() {}
    setViewport() {}
    setScissor() {}
    render() {
      draws.count++;
    }
    dispose() {}
    forceContextLoss() {}
  }
  class PMREMGenerator {
    fromScene() {
      return { texture: null };
    }
    dispose() {}
  }
  return { ...(await original<typeof import("three")>()), WebGLRenderer, PMREMGenerator };
});
import { Replay3D, teamRobot, type Asset } from "../src/suite/changes/Replay3D";

beforeEach(() => {
  draws.count = 0;
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
});
afterEach(() => vi.useRealTimers());
/** How many times the picture was drawn during a second of display frames. */
const drawnIn = (change: () => void = () => {}) => {
  const before = draws.count;
  act(change);
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  return draws.count - before;
};

it("draws a 3D replay only when the picture changes", () => {
  const replay = (time: number, estimate = true) => <Replay3D logs={{}} time={time} view="overlay" estimate={estimate} />;
  const { container, rerender } = render(replay(0));
  drawnIn();
  expect(draws.count).toBeGreaterThan(0);
  expect(drawnIn()).toBe(0);
  expect(drawnIn(() => rerender(replay(1.5)))).toBe(1);
  expect(drawnIn(() => rerender(replay(1.5, false)))).toBe(1);
  expect(drawnIn(() => rerender(replay(1.5, false)))).toBe(0);
  const canvas = container.querySelector("canvas")!;
  expect(drawnIn(() => fireEvent.wheel(canvas, { deltaY: 100 }))).toBeGreaterThan(0);
  expect(drawnIn()).toBe(0);
  expect(drawnIn(() => fireEvent(canvas, new Event("webglcontextrestored")))).toBe(1);
});

it("uses the robot repo's own robot model before AdvantageScope's, and never another team's", () => {
  const asset = (name: string, dir: string, team = false): Asset => ({ kind: "robot", name, dir, config: "{}", models: ["model.glb"], team });
  const user = asset("Robot_Mine", "/as/userAssets/Robot_Mine");
  const other = asset("Robot_Kitbot", "/as/autoAssets/Robot_Kitbot");
  const repo = asset("Robot_32562026", "/robot/tools/sim/advantagescope/Robot_32562026", true);
  expect(teamRobot([other, user, repo])).toBe(repo);
  expect(teamRobot([other, user])).toBe(user);
  expect(teamRobot([other])).toBeUndefined();
});
