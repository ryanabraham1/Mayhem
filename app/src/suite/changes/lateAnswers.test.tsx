import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewReport } from "../core/review/report.ts";
import type { BranchReview } from "./reviewList";
import type { Review } from "./useReview";

// The desktop shell answers when the test says so: the answer to an older question can come last.
const waiting: { name: string; args: Record<string, unknown>; resolve: (value: unknown) => void }[] = [];
vi.mock("../native", () => ({
  desktop: true,
  invoke: vi.fn((name: string, args: Record<string, unknown>) => new Promise((resolve) => waiting.push({ name, args, resolve }))),
}));
vi.mock("../logLibrary", () => ({ useLogLibrary: () => ({ logs: [] }) }));
const { ReviewProvider, useReviews } = await import("./reviewList");
const { PullRequestPanel } = await import("./PullRequestPanel");
const { CommitsPanel } = await import("./CommitsPanel");
const { RobotValues } = await import("../robot/RobotValues");

/** Answers the oldest waiting `name` call whose arguments have these values. */
const answer = (name: string, args: Record<string, unknown>, value: unknown) =>
  act(async () => {
    const i = waiting.findIndex((w) => w.name === name && Object.entries(args).every(([k, v]) => w.args[k] === v));
    if (i < 0) throw new Error(`no ${name} ${JSON.stringify(args)} is waiting`);
    waiting.splice(i, 1)[0].resolve(value);
  });
const openRobot = (repo: string) =>
  act(() => {
    localStorage.setItem("mayhem.review.repo", repo);
    window.dispatchEvent(new CustomEvent("mayhem-robot-repo"));
  });

beforeEach(() => {
  waiting.length = 0;
  localStorage.clear();
  localStorage.setItem("mayhem.review.repo", "/robots/old");
});

describe("an answer that arrives after another robot, branch or version was opened", () => {
  it("doesn't empty the new robot's branch list", async () => {
    const List = () => <p>{useReviews().main?.sha ?? "no main"}</p>;
    render(<ReviewProvider><List /></ReviewProvider>);
    openRobot("/robots/new");
    await answer("review_branches", { repo: "/robots/new" }, { main: { rev: "main", sha: "new-main" }, branches: [] });
    await answer("review_proofs", { repo: "/robots/new" }, []);
    expect(screen.getByText("new-main")).toBeTruthy();
    await answer("review_branches", { repo: "/robots/old" }, { main: { rev: "main", sha: "old-main" }, branches: [] });
    if (waiting.some((w) => w.name === "review_proofs")) await answer("review_proofs", { repo: "/robots/old" }, []);
    expect(screen.getByText("new-main")).toBeTruthy();
  });

  it("doesn't show the old robot's values as the new robot's", async () => {
    const snapshot = (amps: number) => ({ rev: "WORKTREE", label: "", files: { "src/main/include/Constants.h": `namespace Limits {\nconstexpr int kAmps = ${amps};\n}\n` } });
    render(<RobotValues />);
    await answer("review_snapshot", { repo: "/robots/old" }, snapshot(41));
    expect(document.body.textContent).toContain("The robot code in old");
    openRobot("/robots/new");
    // Nothing of the old robot's under the new one's name while its code is being read.
    expect(document.body.textContent).not.toContain("The robot code in new");
    expect(document.body.textContent).toContain("Reading the robot code");
    openRobot("/robots/other");
    await answer("review_snapshot", { repo: "/robots/other" }, snapshot(42));
    await answer("review_snapshot", { repo: "/robots/new" }, snapshot(43));
    expect(document.body.innerHTML).toContain("42");
    expect(document.body.innerHTML).not.toContain("43");
  });

  it("doesn't leave the open branch looking for its pull request forever", async () => {
    const branch = (name: string) => ({ name, sha: `${name}-sha`, base: "base", rev: name, ahead: 1, subject: "", author: "", date: "", merged: false, hidden: false, recent: true, logs: 0 }) as BranchReview;
    const panel = (name: string) => <PullRequestPanel repo="/robot" branch={branch(name)} report={{ findings: [] } as unknown as ReviewReport} checkout="main" merged={() => {}} />;
    const failed = (message: string) => ({ kind: "error", missing: false, message });
    const view = render(<ReviewProvider>{panel("one")}</ReviewProvider>);
    view.rerender(<ReviewProvider>{panel("two")}</ReviewProvider>);
    await answer("review_pr", { branch: "two" }, failed("answer for two"));
    expect(document.body.textContent).toContain("answer for two");
    await answer("review_pr", { branch: "one" }, failed("answer for one"));
    expect(document.body.textContent).toContain("answer for two");
  });

  it("doesn't list another comparison's commits", async () => {
    const review = (after: string) => ({ repo: "/robot", snapshots: { before: { rev: "main" }, after: { rev: after } } }) as unknown as Review;
    const view = render(<CommitsPanel review={review("one")} />);
    view.rerender(<CommitsPanel review={review("two")} />);
    await answer("review_commits", { after: "two" }, [{ sha: "2222222", subject: "Second branch's commit", body: "" }]);
    await answer("review_commits", { after: "one" }, [{ sha: "1111111", subject: "First branch's commit", body: "" }]);
    expect(screen.getByText("Second branch's commit")).toBeTruthy();
  });
});
