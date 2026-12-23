import { Activity } from "react";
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

it("keeps the time and an unsaved signal mapping while another page is open", () => {
  const page = (open: boolean) => <Activity mode={open ? "visible" : "hidden"}><LogsPage notify={() => {}} openRobot={() => {}} /></Activity>;
  const view = render(page(true));
  act(() => void fireEvent.keyDown(screen.getByRole("slider", { name: "Recording time" }), { key: "ArrowRight" }));
  const time = () => screen.getByRole("slider", { name: "Recording time" }).getAttribute("aria-valuenow");
  expect(Number(time())).toBeGreaterThan(0);
  const at = time();
  fireEvent.click(screen.getByText("Power"));
  const mapping = () => screen.getByLabelText("Signal mapping JSON") as HTMLTextAreaElement;
  fireEvent.change(mapping(), { target: { value: '{ "voltage": "half typed' } });
  view.rerender(page(false));
  view.rerender(page(true));
  expect(mapping().value).toBe('{ "voltage": "half typed');
  expect(time()).toBe(at);
});
