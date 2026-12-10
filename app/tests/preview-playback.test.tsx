import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePreview } from "../src/suite/previewStore";
import { useSuiteProject } from "../src/suite/useSuiteProject";

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance", "setTimeout", "setInterval"] });
});
afterEach(() => vi.useRealTimers());

it("moves the preview on every frame without redrawing the app", () => {
  let renders = 0;
  const app = renderHook(() => {
    renders++;
    return useSuiteProject();
  });
  const clock = renderHook(() => usePreview(app.result.current.preview, (p) => p.frame.time));
  act(() => app.result.current.setPlaying(true));
  const started = renders;
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  expect(clock.result.current).toBeGreaterThan(0.9);
  expect(clock.result.current).toBeLessThan(1.1);
  expect(renders).toBe(started);
});

it("redraws a subscriber only when its part of the preview changes", () => {
  const app = renderHook(() => useSuiteProject());
  let renders = 0;
  const node = renderHook(() => {
    renders++;
    return usePreview(app.result.current.preview, (p) => ({ node: p.frame.node, status: p.frame.status }));
  });
  for (const time of [0.5, 0.52, 0.54]) act(() => app.result.current.seek(time));
  expect(app.result.current.preview.getState().frame.time).toBeCloseTo(0.54);
  expect(renders).toBe(1);
  act(() => app.result.current.seek(60));
  expect(node.result.current.status).toBe("completed");
  expect(renders).toBe(2);
});

it("starts over when the project is edited", () => {
  const app = renderHook(() => useSuiteProject());
  act(() => app.result.current.seek(1));
  expect(app.result.current.preview.getState().frames.length).toBeGreaterThan(40);
  act(() => void app.result.current.renameRoutine(app.result.current.routine.id, "Renamed"));
  expect(app.result.current.preview.getState()).toMatchObject({ cursor: 0, frame: { time: 0 } });
  expect(app.result.current.preview.getState().frames).toHaveLength(1);
});
