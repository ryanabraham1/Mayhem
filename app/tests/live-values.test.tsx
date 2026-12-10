import { act, render, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
const robot = vi.hoisted(() => ({ send: (_: unknown) => {} }));
vi.mock("../src/suite/core/nt4.ts", () => ({
  NT4Observer: class {
    constructor(_host: string, changed: (snapshot: unknown) => void) {
      robot.send = changed;
    }
    connect() {}
    disconnect() {}
    setExtraTopics() {}
  },
}));
const layouts = vi.hoisted(() => ({ count: 0 }));
vi.mock("@dagrejs/dagre", async (original) => {
  const { default: dagre } = await original<{ default: typeof import("@dagrejs/dagre") }>();
  return { default: { ...dagre, layout: (g: never) => (layouts.count++, dagre.layout(g)) } };
});
import { exampleMachine, machineGraph } from "../src/suite/core/machines";
import { RobotProvider, useLive, useLiveStatus, useRobot } from "../src/suite/robot";
import { StateGraph } from "../src/suite/states/StateGraph";

it("redraws for a live value only what shows that value", () => {
  const drawn = { app: 0, status: 0, value: 0 };
  const { result } = renderHook(
    () => {
      drawn.app++;
      return useRobot();
    },
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <RobotProvider>
          {children}
          <Status />
          <Value />
        </RobotProvider>
      ),
    },
  );
  function Status() {
    drawn.status++;
    return useLiveStatus();
  }
  function Value() {
    drawn.value++;
    return String(useLive((l) => l.topics["/Robot/state"]?.value));
  }
  act(() => result.current.live.connect());
  const at = (value: string) => act(() => robot.send({ status: "connected", topics: { "/Robot/state": { value, timestamp: 0, type: "string" } } }));
  at("Idle");
  expect(drawn).toEqual({ app: 1, status: 2, value: 2 });
  at("Idle");
  at("Holding");
  expect(drawn).toEqual({ app: 1, status: 2, value: 3 });
});

it("lays a state graph out once, not again for every change of state", () => {
  const graph = machineGraph(exampleMachine);
  const shown = (active: string) => <StateGraph graph={graph} machine inputs={exampleMachine.inputs} signals={{}} selected="" active={active} select={() => {}} />;
  const { rerender } = render(shown(exampleMachine.states[0].id));
  const first = layouts.count;
  expect(first).toBeGreaterThan(0);
  for (const { id } of exampleMachine.states) rerender(shown(id));
  expect(layouts.count).toBe(first);
});
