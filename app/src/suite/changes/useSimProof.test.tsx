import { Activity } from "react";
import { act, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { SimProof } from "../core/review/simproof.ts";

// Builds never finish here: a proof stays running until the versions change.
vi.mock("../native", () => ({ desktop: true, invoke: vi.fn(() => new Promise(() => {})), nativeRead: vi.fn() }));
const { useSimProof } = await import("./useSimProof");

let sim: ReturnType<typeof useSimProof>;
function Changes({ versions }: { versions: string }) {
  sim = useSimProof("/robot", versions);
  return <p>{sim.proof ? "proof shown" : sim.progress ? "running" : "no proof"}</p>;
}
/** The Changes page as SuiteApp keeps it: paused, not unmounted, while another page is open. */
const page = (open: boolean, versions = "main\nagent/fix") => <Activity mode={open ? "visible" : "hidden"}><Changes versions={versions} /></Activity>;

it("keeps a proof, and one still running, while another page is open; other versions drop it", () => {
  const view = render(page(true));
  act(() => void sim.start({ rev: "agent/fix", label: "", files: {} }, { before: "main", after: "agent/fix" }));
  expect(screen.getByText("running")).toBeTruthy();
  view.rerender(page(false));
  view.rerender(page(true));
  expect(screen.getByText("running")).toBeTruthy();

  act(() => sim.set({ results: [] } as unknown as SimProof));
  view.rerender(page(false));
  view.rerender(page(true));
  expect(screen.getByText("proof shown")).toBeTruthy();
  view.rerender(page(true, "main\nagent/other"));
  expect(screen.getByText("no proof")).toBeTruthy();
});
