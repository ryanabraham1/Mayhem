import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("../src/suite/logLibrary", () => ({ useLogLibrary: vi.fn() }));
import { analyze, type Recording } from "../src/suite/core/analysis";
import { useLogLibrary } from "../src/suite/logLibrary";
import { LogsPage } from "../src/suite/logs/LogsPage";

const recording: Recording = {
  name: "practice.wpilog", duration: 5, warnings: [],
  channels: [{ name: "Robot/BatteryVoltage", type: "double", samples: [{ time: 0, value: 12 }, { time: 5, value: 11 }] }],
};
const library = {
  logs: [], current: { id: "a", recording, analysis: analyze(recording) }, busy: false,
  sync: { config: { autoPull: false }, cloud: { loaded: false, loading: false, logs: [] }, token: "", saving: [] },
};

beforeEach(() => {
  vi.mocked(useLogLibrary).mockReturnValue(library as never);
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
});
afterEach(() => vi.useRealTimers());

it("plays a recording without redrawing the Logs page on every frame", () => {
  render(<LogsPage notify={() => {}} openRobot={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Play log playback" }));
  const drawn = vi.mocked(useLogLibrary).mock.calls.length;
  act(() => {
    vi.advanceTimersByTime(2000);
  });
  const time = Number(screen.getByRole("slider", { name: "Recording time" }).getAttribute("aria-valuenow"));
  expect(time).toBeGreaterThan(1.8);
  expect(time).toBeLessThan(2.2);
  expect(vi.mocked(useLogLibrary).mock.calls.length).toBe(drawn);
});
