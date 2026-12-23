import { expect, it, vi } from "vitest";

const answers = new Map<string, (json: string) => void>();
vi.mock("./native", () => ({
  desktop: true,
  invoke: vi.fn((name: string, args: { host: string }) =>
    name === "camera_list" ? Promise.resolve([]) : new Promise<string>((resolve) => answers.set(args.host, resolve))),
}));
const { refreshOrions, setOrionSettings, useOrions } = await import("./cameras");

it("keeps the Orions asked last when an earlier look answers later", async () => {
  const recordings = (id: string) => JSON.stringify([{ id, files: [] }]);
  setOrionSettings({ hosts: "old.local" });
  const old = refreshOrions("");
  setOrionSettings({ hosts: "new.local" });
  const now = refreshOrions("");
  await vi.waitFor(() => expect([...answers.keys()]).toEqual(["old.local", "new.local"]));
  answers.get("new.local")!(recordings("new"));
  await now;
  answers.get("old.local")!(recordings("old"));
  await old;
  expect(useOrions.getState().devices.map((d) => d.host)).toEqual(["new.local"]);
  expect(Object.keys(useOrions.getState().listings)).toEqual(["new.local"]);
  expect(useOrions.getState().loading).toBe(false);
});
