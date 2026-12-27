import { Activity } from "react";
import { act, render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestCompare } from "../robotRepo";

// Snapshots answer when the test says so, in any order.
const waiting: { rev: string; answer: () => void }[] = [];
vi.mock("../native", () => ({
  desktop: true,
  invoke: vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "review_repo") return { root: "/robot", branch: "main", head: "aaa", dirty: ["x"], revisions: [] };
    if (name === "review_snapshot") {
      const rev = String(args.rev);
      await new Promise<void>((resolve) => waiting.push({ rev, answer: resolve }));
      return { rev, label: rev, files: {} };
    }
    return null;
  }),
}));
const { useReview } = await import("./useReview");

let review: ReturnType<typeof useReview>;
function Changes() {
  review = useReview();
  return null;
}
/** The Changes page as SuiteApp keeps it: paused, not unmounted, while another page is open. */
const page = (open: boolean) => <Activity mode={open ? "visible" : "hidden"}><Changes /></Activity>;
/** Answers the requests waiting now for these revisions. */
const answer = (...revs: string[]) =>
  act(async () => {
    for (const w of waiting.splice(0)) if (revs.includes(w.rev)) w.answer(); else waiting.push(w);
  });

beforeEach(() => {
  waiting.length = 0;
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem("mayhem.review.repo", "/robot");
});

describe("the versions Changes shows", () => {
  it("are the ones picked last, even when an earlier comparison answers later", async () => {
    render(page(true));
    act(() => {
      review.setBefore("slow-before");
      review.setAfter("slow-after");
    });
    act(() => {
      review.setBefore("main");
      review.setAfter("agent/fix");
    });
    await answer("main", "agent/fix");
    expect(review.snapshots?.after.rev).toBe("agent/fix");
    await answer("slow-before", "slow-after", "HEAD", "WORKTREE");
    expect(review.snapshots?.before.rev).toBe("main");
    expect(review.snapshots?.after.rev).toBe("agent/fix");
    expect(review.loading).toBe(false);
  });

  it("are a branch opened from another page, each time one is opened", async () => {
    requestCompare("main", "agent/one");
    const view = render(page(true));
    await answer("main", "agent/one");
    expect(review.snapshots?.after.rev).toBe("agent/one");
    view.rerender(page(false));
    requestCompare("main", "agent/two");
    view.rerender(page(true));
    await waitFor(() => expect(review.after).toBe("agent/two"));
    await answer("main", "agent/one", "agent/two");
    expect(review.snapshots?.after.rev).toBe("agent/two");
  });
});
