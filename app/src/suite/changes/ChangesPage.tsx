import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeftRight,
  ChevronRight,
  Cpu,
  FileSearch,
  FlaskConical,
  FolderGit2,
  Gamepad2,
  GitBranch,
  GitCompare,
  Laptop,
  LayoutList,
  MoreHorizontal,
  Navigation,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import { openMenuBelow } from "../ContextMenu";
import { LEVEL_TEXT, WORKTREE, type Area, type ReviewReport } from "../core/review/report.ts";
import { desktop } from "../native";
import { chooseRepo as pickRepo, useAuthor } from "../robotRepo";
import { setRobotTab } from "../robot/RobotPage";
import { summarizeProof } from "../core/review/simproof.ts";
import { Badge, Button, EmptyState, IconButton, PageHeader, Segmented } from "../ui";
import { AutosView } from "./AutosView";
import { ControlsView, controlsChanged } from "./ControlsView";
import { EditSetting, type EditTarget } from "./EditSetting";
import { HardwareChanges } from "./HardwareChanges";
import { HardwareView, newDuplicates } from "./HardwareView";
import { changedMachines, MachinesView } from "./MachinesView";
import { SettingsView } from "./SettingsView";
import { SimProofView } from "./SimProofView";
import { CommitsPanel } from "./CommitsPanel";
import { PullRequestPanel } from "./PullRequestPanel";
import { BranchRow, DeliveryLane, ProofLine } from "./ReviewParts";
import { useCommitProof, useReviews } from "./reviewList";
import { RevisionPicker } from "./RevisionPicker";
import { useReview } from "./useReview";
import "./changes.css";

type Tab = "summary" | Exclude<Area, "generated" | "code"> | "sim";
const TABS: { value: Tab; label: string; icon: typeof Cpu }[] = [
  { value: "summary", label: "Summary", icon: LayoutList },
  { value: "controls", label: "Controls", icon: Gamepad2 },
  { value: "machines", label: "State machines", icon: GitBranch },
  { value: "settings", label: "Values", icon: SlidersHorizontal },
  { value: "hardware", label: "Hardware", icon: Cpu },
  { value: "autos", label: "Autos", icon: Navigation },
  { value: "sim", label: "Sim proof", icon: FlaskConical },
];
const AREAS: { area: Area; title: string }[] = [
  { area: "hardware", title: "Hardware" },
  { area: "controls", title: "Driver controls" },
  { area: "generated", title: "Generated robot code" },
  { area: "settings", title: "Values" },
  { area: "machines", title: "State machines" },
  { area: "autos", title: "Autos" },
  { area: "code", title: "Other code" },
];
const LEVELS = ["red", "yellow", "green", "none"];
/** Where an area is looked at: its own tab, or the sim proof for code only a run can show. */
const tabFor = (area: Area): Tab | undefined => (area === "generated" ? undefined : area === "code" ? "sim" : area);

/** The areas that changed, the riskiest first. */
export function reviewSections(report: ReviewReport) {
  return AREAS.map(({ area, title }) => {
    const findings = report.findings.filter((f) => f.area === area);
    return { area, title, findings, level: LEVELS[Math.min(3, ...findings.map((f) => LEVELS.indexOf(f.level)))] };
  })
    .filter((a) => a.findings.length)
    .sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level));
}

/** "claude/aim-before-feed" as a title: "Aim before feed". */
export const branchTitle = (name: string) => {
  const words = name.split("/").pop()!.replace(/[-_]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : name;
};

/** One changed area on the Summary: what changed, and the way to its tab. */
function AreaCard({ title, level, open, children }: { title: string; level: string; open?: () => void; children: ReactNode }) {
  const head = (
    <>
      <h2>{title}</h2>
      {level === "red" ? <Badge tone="bad">Safety</Badge> : level === "yellow" ? <Badge tone="warn">Review</Badge> : null}
      {open && <ChevronRight size={16} aria-hidden="true" />}
    </>
  );
  return (
    <section className="mx-review-section" aria-label={title}>
      {open ? (
        <button type="button" className="mx-review-section-head" onClick={open}>
          {head}
        </button>
      ) : (
        <div className="mx-review-section-head">{head}</div>
      )}
      <div className="mx-review-section-body">{children}</div>
    </section>
  );
}

export function ChangesPage({ notify, go }: { notify: (message: string) => void; go: (page: "robot" | "logs") => void }) {
  const review = useReview();
  const reviews = useReviews();
  const [author] = useAuthor();
  const [tab, setTab] = useState<Tab>("summary");
  const [comparing, setComparing] = useState(false);
  const [showOlder, setShowOlder] = useState<boolean>();
  const reviewFile = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState<EditTarget>();
  // A scenario another tab pointed at, for the sim proof to open on.
  const [focusScenario, setFocusScenario] = useState<string>();
  const { report } = review;

  // A proof that ran on a commit is kept on that commit, so whoever reviews it next sees this
  // run's result.
  const kept = useRef<unknown>(undefined);
  const { proof, revs } = review.sim;
  useEffect(() => {
    if (!proof || !revs || kept.current === proof || revs.after === WORKTREE) return;
    kept.current = proof;
    const summary = { ...summarizeProof(proof, { by: author || "someone", before: revs.before === WORKTREE ? undefined : revs.before }), at: new Date().toISOString() };
    void reviews.saveProof(revs.after, summary).catch((e) => notify(`The sim proof ran, but its result could not be kept on the commit: ${String(e)}`));
  }, [proof, revs, author, reviews, notify]);

  // The two versions on screen, and the branch they are when they are one.
  const beforeSha = review.snapshots?.before.rev;
  const afterSha = review.snapshots && review.after !== WORKTREE ? review.snapshots.after.rev : undefined;
  const everyBranch = [...reviews.toReview, ...reviews.merged, ...reviews.others];
  const branch = everyBranch.find((b) => b.sha === afterSha && b.base === beforeSha);
  const recorded = useCommitProof(afterSha, beforeSha === WORKTREE ? undefined : beforeSha);
  // People say "main", whether it was read from this computer or from GitHub.
  const mainName = "main";
  const show = (b: { base: string; sha: string }) => {
    review.setImported(undefined);
    review.setBefore(b.base);
    review.setAfter(b.sha);
    setTab("summary");
  };
  // Opens on what is waiting: the first branch to review, until someone picks versions.
  const first = reviews.toReview[0];
  useEffect(() => {
    if (!review.info || !reviews.main || review.imported || review.touched.current) return;
    if (first) show(first);
    else review.touched.current = true; // a branch that turns up later doesn't take over the page
  }, [first?.sha, reviews.main, review.info]); // eslint-disable-line react-hooks/exhaustive-deps
  const simRunning = review.sim.progress !== undefined;
  const runProof = () => {
    setTab("sim");
    if (!simRunning) void review.sim.start();
  };
  const named = (sha: string) => {
    const tip = everyBranch.find((b) => b.sha === sha);
    const left = everyBranch.find((b) => b.base === sha);
    return tip ? tip.name : left ? `where ${left.name} left ${mainName}` : undefined;
  };

  const chooseRepo = () => pickRepo(review.setRepo);
  const importReport = async (file?: File) => {
    if (!file) return;
    try {
      const value = JSON.parse(await file.text());
      if (value?.format !== "mayhem-review") throw new Error("Not a Mayhem review file (node scripts/mayhem.mjs review <repo> --json).");
      review.setImported(value);
    } catch (e) {
      notify((e as Error).message);
    }
  };

  const changed = report ? reviewSections(report) : [];
  const canRun = desktop && !!review.snapshots && !review.imported;
  const compareBar = comparing || (!!review.info && !branch);
  const olderOpen = showOlder ?? (!!branch && !reviews.toReview.includes(branch));
  const local = !!review.info?.dirty.length;
  const onLocal = review.after === WORKTREE;
  const title = review.imported ? "Saved review" : branch ? branchTitle(branch.name) : onLocal && report ? "Edits on this computer" : report ? "Compare versions" : "Review";

  // Only tabs with something changed in them, besides the Summary and the sim proof.
  const tabs = TABS.filter(({ value }) => {
    if (!report) return false;
    switch (value) {
      case "controls":
        return controlsChanged(report);
      case "machines":
        return changedMachines(report, review.sim.proof).length > 0;
      case "settings":
        return report.settings.length > 0;
      case "hardware":
        return report.devices.length > 0 || newDuplicates(report).length > 0;
      case "autos":
        return report.routines.some((r) => r.kind !== "same");
      default:
        return true;
    }
  });
  const shownTab = tabs.some((x) => x.value === tab) ? tab : "summary";

  /** What an area changed, in short, for its Summary card. */
  const brief = (area: Area) => {
    if (!report) return null;
    const texts = report.findings.filter((f) => f.area === area).map((f) => f.text);
    if (area === "hardware")
      return (
        <>
          <HardwareChanges changes={report.devices} />
          {texts
            .filter((x) => x.startsWith("CAN ID"))
            .map((x) => (
              <p key={x} className="mx-help is-bad">
                {x}
              </p>
            ))}
        </>
      );
    return (
      <ul className="mx-change-list">
        {texts.map((x) => (
          <li key={x}>{x}</li>
        ))}
        {area === "code" && !!report.otherCode?.length && (
          <li className="mx-code-files">
            {report.otherCode.length} file{report.otherCode.length === 1 ? "" : "s"} changed:{" "}
            {report.otherCode.slice(0, 10).map((c) => (
              <code key={c.path} title={`${c.path} (${c.kind})`}>
                {c.path.split("/").pop()}
              </code>
            ))}
            {report.otherCode.length > 10 && <small>+{report.otherCode.length - 10} more</small>}
          </li>
        )}
      </ul>
    );
  };

  const repoName = review.info?.root.split("/").pop() ?? review.repo.split("/").pop();
  return (
    <div className="mx-page-scroll mx-changes">
      <input
        ref={reviewFile}
        type="file"
        accept=".json"
        hidden
        aria-label="Open review file"
        onChange={(e) => {
          void importReport(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <div className={desktop && review.repo ? "mx-changes-layout" : undefined}>
        {desktop && review.repo && (
          <aside className="mx-branches" aria-label="Branches">
            <section aria-label="To review">
              <header>
                <strong>To review</strong>
                <IconButton label="Look for new commits" icon={RefreshCw} disabled={reviews.loading} onClick={() => void reviews.reload()} />
              </header>
              {reviews.toReview.map((b) => (
                <BranchRow key={b.name} branch={b} main={mainName} selected={branch?.name === b.name} open={() => show(b)} setAside={(aside) => reviews.setAside(b, aside)} />
              ))}
              {!reviews.toReview.length && (
                <p className="mx-help">{reviews.main ? `Nothing is waiting. A branch shows up here when it has commits ${mainName} doesn't.` : "This folder has no main branch to review against."}</p>
              )}
              {reviews.error && <p className="mx-help is-bad">{reviews.error}</p>}
            </section>
            {local && (
              <button
                type="button"
                className={`mx-branch-local ${onLocal ? "is-active" : ""}`}
                aria-current={onLocal ? "true" : undefined}
                onClick={() => {
                  review.setImported(undefined);
                  review.setBefore("HEAD");
                  review.setAfter(WORKTREE);
                }}
              >
                <Laptop size={14} />
                Edits on this computer
              </button>
            )}
            {reviews.merged.length + reviews.others.length > 0 && (
              <details open={olderOpen} onToggle={(e) => setShowOlder(e.currentTarget.open)}>
                <summary>
                  Merged and older <Badge>{reviews.merged.length + reviews.others.length}</Badge>
                </summary>
                {reviews.merged.length > 0 && (
                  <section aria-label="Merged">
                    {reviews.merged.map((b) => (
                      <BranchRow key={b.name} branch={b} main={mainName} selected={branch?.name === b.name} open={() => show(b)} />
                    ))}
                  </section>
                )}
                {reviews.others.length > 0 && (
                  <section aria-label="Older or set aside">
                    {reviews.others.map((b) => (
                      <BranchRow key={b.name} branch={b} main={mainName} selected={branch?.name === b.name} open={() => show(b)} setAside={b.hidden ? (aside) => reviews.setAside(b, aside) : undefined} />
                    ))}
                  </section>
                )}
              </details>
            )}
          </aside>
        )}
        <div className="mx-changes-body">
          <PageHeader
            title={title}
            subtitle={
              report && (
                <>
                  {branch && !review.imported ? `${branch.name}, compared with ${branch.base === reviews.main?.sha ? mainName : `where it left ${mainName}`}` : `${report.before.label} → ${report.after.label}`}
                </>
              )
            }
            actions={
              <>
                {report && (
                  <span className={`mx-risk-chip is-${report.level}`} role="status" title={`${report.before.label} → ${report.after.label}`}>
                    {report.level === "red" ? <ShieldAlert size={14} /> : <ShieldCheck size={14} />}
                    {LEVEL_TEXT[report.level]}
                  </span>
                )}
                <IconButton
                  label="More review actions"
                  icon={MoreHorizontal}
                  onClick={(e) =>
                    openMenuBelow(e, [
                      !!review.info && { label: compareBar ? "Hide compared versions" : "Compare other versions", icon: ArrowLeftRight, disabled: compareBar && !comparing, onSelect: () => setComparing(!comparing) },
                      !!review.repo && desktop && { label: "Reload", icon: RefreshCw, disabled: review.loading, onSelect: () => void review.reload() },
                      "separator",
                      { label: "Open review file", icon: FileSearch, onSelect: () => reviewFile.current?.click() },
                      desktop && { label: review.repo ? `Robot code: ${repoName}` : "Choose robot code folder", icon: FolderGit2, onSelect: () => void chooseRepo() },
                    ])
                  }
                />
                {canRun && report && !review.sim.proof && tab !== "sim" && (
                  <Button variant={recorded ? "secondary" : "primary"} icon={FlaskConical} disabled={simRunning} onClick={runProof}>
                    {simRunning ? "Running…" : "Run in sim"}
                  </Button>
                )}
              </>
            }
          />
          {desktop && review.repo && !review.imported && compareBar && (
            <div className="mx-rev-bar">
              <RevisionPicker review={review} side="before" named={named(review.before)} />
              <button
                type="button"
                className="mx-icon-btn mx-rev-swap"
                aria-label="Swap before and after"
                title="Swap before and after"
                onClick={() => {
                  const [b, a] = [review.before, review.after];
                  review.setBefore(a);
                  review.setAfter(b);
                }}
              >
                <ArrowLeftRight size={16} />
              </button>
              <RevisionPicker review={review} side="after" named={named(review.after)} />
            </div>
          )}
          {review.imported && desktop && review.repo && (
            <button type="button" className="mx-link" onClick={() => review.setImported(undefined)}>
              Back to the live repo
            </button>
          )}
          {review.error && <p className="mx-help is-bad">{review.error}</p>}
          {!report && review.repo && !review.error && desktop ? (
            <p className="mx-help" role="status">
              Reading the robot code…
            </p>
          ) : !report ? (
            <EmptyState
              icon={GitCompare}
              title={desktop ? "Choose the robot code folder" : "Open a review file"}
              action={
                desktop ? (
                  <Button variant="primary" icon={FolderGit2} onClick={() => void chooseRepo()}>
                    Choose robot code folder
                  </Button>
                ) : (
                  <Button variant="primary" icon={FileSearch} onClick={() => reviewFile.current?.click()}>
                    Open review file
                  </Button>
                )
              }
            >
              {desktop
                ? "Pick the robot repository (for example FRC_Offseason_2026). Mayhem compares two versions of it and shows what changes on the robot."
                : "In the browser, open a review made with: node scripts/mayhem.mjs review <robot repo> [before] [after] --json > review.json"}
            </EmptyState>
          ) : (
            <>
              <Segmented<Tab>
                label="Review sections"
                value={shownTab}
                onChange={setTab}
                options={tabs.map((x) => {
                  const n =
                    x.value === "summary"
                      ? 0
                      : x.value === "sim"
                        ? (review.sim.proof?.results.filter((r) => r.failed || r.differences.length).length ?? 0)
                        : report.findings.filter((f) => f.area === x.value).length;
                  return { value: x.value, icon: x.icon, label: n ? `${x.label} · ${n}` : x.label };
                })}
              />
              <div className="mx-review-body">
                {shownTab === "summary" && (
                  <>
              {branch && !review.imported && (
                <DeliveryLane
                  branch={branch}
                  main={mainName}
                  openRobot={() => {
                    setRobotTab("now");
                    go("robot");
                  }}
                  openLogs={() => go("logs")}
                />
              )}
              {branch && desktop && !review.imported && (
                <PullRequestPanel
                  key={branch.name}
                  repo={review.repo}
                  branch={branch}
                  report={report}
                  checkout={review.info?.branch}
                  merged={async () => {
                    await Promise.all([reviews.reload(), review.reload()]);
                  }}
                />
              )}
              {afterSha && !review.imported && (
                <ProofLine proof={recorded} base={beforeSha === WORKTREE ? undefined : beforeSha} run={canRun && recorded ? runProof : undefined} />
              )}
              {report.errors.map((e) => (
                <p key={e} className="mx-help is-bad">
                  {e}
                </p>
              ))}
              {!changed.length && <p className="mx-help">Nothing that the robot runs is different.</p>}
                    {changed.map(({ area, title, level }) => {
                      const to = tabFor(area);
                      return (
                        <AreaCard key={area} title={title} level={level} open={to && (() => setTab(to))}>
                          {brief(area)}
                        </AreaCard>
                      );
                    })}
                    {report.otherCode === undefined && <p className="mx-help">Other code wasn't checked.</p>}
                    <CommitsPanel review={review} />
                  </>
                )}
                {shownTab === "controls" && <ControlsView report={report} />}
                {shownTab === "machines" && (
                  <MachinesView
                    report={report}
                    proof={review.sim.proof}
                    running={simRunning}
                    run={canRun ? runProof : undefined}
                    openScenario={(id) => {
                      setFocusScenario(id);
                      setTab("sim");
                    }}
                  />
                )}
                {shownTab === "settings" && <SettingsView report={report} />}
                {shownTab === "hardware" && <HardwareView report={report} review={review} editSetting={setEditing} />}
                {shownTab === "autos" && (
                  <AutosView
                    report={report}
                    openSim={(id) => {
                      setFocusScenario(id);
                      setTab("sim");
                    }}
                  />
                )}
                {shownTab === "sim" && <SimProofView report={report} review={review} focus={focusScenario} />}
              </div>
            </>
          )}
        </div>
      </div>
      {editing && <EditSetting review={review} target={editing} close={() => setEditing(undefined)} />}
    </div>
  );
}
