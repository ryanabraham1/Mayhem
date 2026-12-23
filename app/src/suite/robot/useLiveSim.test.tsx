import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("../native", () => ({ desktop: false, invoke: vi.fn(async () => null), nativeRead: vi.fn() }));
const { useLiveSim } = await import("./useLiveSim");

it("says in the activity list when a control's value can't be sent, instead of doing nothing", () => {
  const { result } = renderHook(() => useLiveSim("/robot"));
  // A device value with a space in it, typed in Sensors.
  act(() => result.current.steps(['set "Gyro" "mode" two words'], "Gyro mode = two words"));
  expect(result.current.events.map((e) => e.tone)).toEqual(["bad"]);
  expect(result.current.events[0].text).toContain('set "Gyro" "mode" two words');
});
