import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("../native", () => ({ desktop: true, invoke: vi.fn(async () => []), nativeRead: vi.fn() }));
const { Replay3D } = await import("./Replay3D");

// jsdom has no WebGL, like a computer whose graphics driver is off.
it("says 3D can't be drawn on this computer instead of stopping the app", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  render(<Replay3D logs={{ after: "/run.wpilog" }} time={0} view="overlay" />);
  expect(screen.getByText(/can't draw 3D/)).toBeTruthy();
});
