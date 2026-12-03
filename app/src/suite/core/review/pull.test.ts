import { describe, expect, it } from "vitest";
import { pullMessage, type PullResult } from "./pull.ts";

const result = (over: Partial<PullResult>): PullResult => ({ status: "upToDate", branch: "main", upstream: "origin/main", commits: 0, ahead: 0, files: [], detail: "", ...over });

describe("pullMessage", () => {
  it("says what was pulled", () => {
    expect(pullMessage(result({}))).toEqual({ tone: "good", text: "Already up to date with origin/main." });
    expect(pullMessage(result({ ahead: 2 })).text).toBe("Already up to date with origin/main. 2 commits on this computer aren't pushed yet.");
    expect(pullMessage(result({ status: "pulled", commits: 1 })).text).toBe("Pulled 1 commit from origin/main.");
    expect(pullMessage(result({ status: "pulled", commits: 4 })).text).toBe("Pulled 4 commits from origin/main.");
  });

  it("says what to do when it couldn't pull", () => {
    expect(pullMessage(result({ status: "noUpstream", branch: "agent/x", upstream: "" })).next).toBe("Push it once with git push -u origin agent/x, or link it with git branch --set-upstream-to=origin/agent/x.");
    const diverged = pullMessage(result({ status: "diverged", ahead: 1, commits: 3 }));
    expect(diverged.text).toBe("Nothing was pulled: main and origin/main have diverged (1 commit here, 3 commits there).");
    expect(diverged.next).toMatch(/git pull --rebase/);
    const dirty = pullMessage(result({ status: "dirty", commits: 1, files: ["robot.mayhem.json"] }));
    expect(dirty.text).toBe("Nothing was pulled: 1 commit on origin/main changes robot.mayhem.json, which has uncommitted changes here.");
    expect(dirty.next).toMatch(/Commit or stash/);
    expect(pullMessage(result({ status: "dirty", commits: 2, files: ["a", "b", "c", "d", "e"] })).text).toMatch(/change a, b, c and 2 more, which have/);
    const offline = pullMessage(result({ status: "unreachable", detail: "fatal: Could not read from remote repository." }));
    expect(offline).toMatchObject({ tone: "bad", text: "Couldn't reach the remote for origin/main: fatal: Could not read from remote repository." });
    expect(offline.next).toMatch(/gh auth login/);
    expect(pullMessage(result({ status: "noBranch" })).next).toMatch(/Switch to a branch/);
  });
});
