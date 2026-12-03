import { useState } from "react";
import { ArrowDownToLine, CircleCheck, CircleX, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { pullMessage, type PullMessage, type PullResult } from "../core/review/pull.ts";
import { invoke } from "../native";
import { Button } from "../ui";

/**
 * Pull the robot repo's current branch from its upstream (fast-forward only; pull.rs), then
 * `refresh` whatever reads the repo. `message` is the last pull's answer, until dismissed.
 */
export function usePull(repo: string, refresh: () => Promise<unknown>) {
  const [pulling, setPulling] = useState(false);
  const [message, setMessage] = useState<PullMessage>();
  const pull = async () => {
    setPulling(true);
    setMessage(undefined);
    let answer: PullMessage;
    try {
      answer = pullMessage(await invoke<PullResult>("review_pull", { repo }));
    } catch (e) {
      answer = { tone: "bad", text: `Nothing was pulled: ${String(e)}`, next: "Run git pull --ff-only in a terminal to see what git needs." };
    }
    // Even with nothing pulled, the fetch may have brought new branches. The answer shows with
    // the refreshed pages, not before them.
    await refresh();
    setMessage(answer);
    setPulling(false);
  };
  return { pulling, message, pull, dismiss: () => setMessage(undefined) };
}

export function PullButton({ branch, pull }: { branch?: string; pull: ReturnType<typeof usePull> }) {
  return (
    <Button
      icon={pull.pulling ? undefined : ArrowDownToLine}
      disabled={pull.pulling}
      aria-busy={pull.pulling}
      title="Fetch and fast-forward this branch from its upstream. Never merges and never touches uncommitted changes."
      onClick={() => void pull.pull()}
    >
      {pull.pulling && <LoaderCircle size={16} className="mx-spin" aria-hidden="true" />}
      {pull.pulling ? "Pulling…" : branch ? `Pull ${branch}` : "Pull"}
    </Button>
  );
}

const ICONS = { good: CircleCheck, warn: TriangleAlert, bad: CircleX };

export function PullNotice({ pull }: { pull: ReturnType<typeof usePull> }) {
  const m = pull.message;
  if (!m) return null;
  const Icon = ICONS[m.tone];
  return (
    <div className={`mx-callout is-${m.tone} mx-pull-notice`} role={m.tone === "bad" ? "alert" : "status"} aria-label="Pull result">
      <Icon size={16} />
      <div>
        <p>{m.text}</p>
        {m.next && <p>{m.next}</p>}
      </div>
      <button type="button" className="mx-icon-btn" aria-label="Dismiss pull result" onClick={pull.dismiss}>
        <X size={14} />
      </button>
    </div>
  );
}
