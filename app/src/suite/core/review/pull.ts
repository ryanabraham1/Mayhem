// Pulling the robot repo's current branch from its upstream (pull.rs `review_pull`): what git's
// answer means for a person, and what to do next when it couldn't pull. Pure: the desktop shell
// runs git, this words it.

export type PullStatus = "upToDate" | "pulled" | "noBranch" | "noUpstream" | "diverged" | "dirty" | "unreachable" | "failed";

/** pull.rs `Pull`. Everything but "pulled" left the checkout as it was. */
export interface PullResult {
  status: PullStatus;
  branch: string;
  /** The branch it pulls from, like origin/main. */
  upstream: string;
  /** Commits pulled, or waiting on the remote when the pull couldn't happen. */
  commits: number;
  /** Local commits the remote doesn't have. */
  ahead: number;
  /** "dirty": the uncommitted files in the way. */
  files: string[];
  /** Git's own message, when it refused. */
  detail: string;
}

export interface PullMessage {
  tone: "good" | "warn" | "bad";
  /** What happened, in one sentence. */
  text: string;
  /** What to do about it, when anything. */
  next?: string;
}

const commits = (n: number) => `${n} commit${n === 1 ? "" : "s"}`;
const list = (files: string[]) => (files.length > 3 ? `${files.slice(0, 3).join(", ")} and ${files.length - 3} more` : files.join(", "));

export function pullMessage(p: PullResult): PullMessage {
  const unpushed = p.ahead ? ` ${commits(p.ahead)} on this computer ${p.ahead === 1 ? "isn't" : "aren't"} pushed yet.` : "";
  switch (p.status) {
    case "upToDate":
      return { tone: "good", text: `Already up to date with ${p.upstream}.${unpushed}` };
    case "pulled":
      return { tone: "good", text: `Pulled ${commits(p.commits)} from ${p.upstream}.` };
    case "noBranch":
      return { tone: "warn", text: "Nothing was pulled: this computer isn't on a branch (a detached HEAD).", next: "Switch to a branch, like main, then pull again." };
    case "noUpstream":
      return {
        tone: "warn",
        text: `Nothing was pulled: ${p.branch} isn't linked to a branch on the remote.`,
        next: `Push it once with git push -u origin ${p.branch}, or link it with git branch --set-upstream-to=origin/${p.branch}.`,
      };
    case "diverged":
      return {
        tone: "warn",
        text: `Nothing was pulled: ${p.branch} and ${p.upstream} have diverged (${commits(p.ahead)} here, ${commits(p.commits)} there).`,
        next: `Mayhem only fast-forwards. Combine them yourself with git pull --rebase (or merge) in a terminal, then pull again.`,
      };
    case "dirty":
      return {
        tone: "warn",
        text: `Nothing was pulled: ${commits(p.commits)} on ${p.upstream} ${p.commits === 1 ? "changes" : "change"} ${list(p.files)}, which ${p.files.length === 1 ? "has" : "have"} uncommitted changes here.`,
        next: "Commit or stash those changes, then pull again. Nothing was overwritten.",
      };
    case "unreachable":
      return {
        tone: "bad",
        text: `Couldn't reach the remote for ${p.upstream}: ${p.detail || "git gave no reason"}`,
        next: "Check the internet connection and that git is signed in to GitHub (gh auth login), then try again.",
      };
    case "failed":
      return { tone: "bad", text: `Nothing was pulled: ${p.detail || "git refused without saying why"}`, next: "Run git pull --ff-only in a terminal to see what git needs." };
  }
}
