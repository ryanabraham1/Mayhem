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

it("scrubs a recording without redrawing the Logs page on every move", () => {
  render(<LogsPage notify={() => {}} openRobot={() => {}} />);
  // Playback is gone (Studio replays a log); the time strip still moves the shared cursor.
  expect(screen.queryByRole("button", { name: /log playback/ })).toBeNull();
  const slider = screen.getByRole("slider", { name: "Recording time" });
  const drawn = vi.mocked(useLogLibrary).mock.calls.length;
  act(() => {
    for (let i = 0; i < 3; i++) fireEvent.keyDown(slider, { key: "ArrowRight" });
  });
  expect(Number(slider.getAttribute("aria-valuenow"))).toBeGreaterThan(0);
  expect(screen.getByLabelText("Time in the recording").textContent).not.toBe("0.0s");
  expect(vi.mocked(useLogLibrary).mock.calls.length).toBe(drawn);
});
