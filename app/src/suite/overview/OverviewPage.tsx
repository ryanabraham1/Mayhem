import { memo, useMemo, useState } from "react";
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  FileChartColumn,
  FolderGit2,
  GitCompare,
  Plus,
  Play,
  LayoutDashboard,
} from "lucide-react";
import { FieldArt } from "../FieldArt";
import { seasonOf } from "../core/seasons.ts";
import { routeSegments } from "../core/routes.ts";
import type { AutoRoutine, SuiteProject } from "../core/model.ts";
import { simulateOutcome } from "../core/runtime";
import { desktop } from "../native";
import { cppExportState, downloadCpp } from "../cppExport";
import { useLogLibrary } from "../logLibrary";
import { useLiveStatus, useRobot } from "../robot";
import type { SuiteState } from "../useSuiteProject";
import { Badge, Button, Panel, Stat, timeAgo } from "../ui";
import { BranchRow } from "../changes/ReviewParts";
import { useReviews } from "../changes/reviewList";
import { chooseRepo, requestCompare, samePath, useRepoProject, useRobotRepo } from "../robotRepo";
import { Explainer } from "./Explainer";

export type Destination = "autos" | "states" | "logs" | "robot" | "changes";

const MiniField = memo(function MiniField({ project, routine }: { project: SuiteProject; routine: AutoRoutine }) {
  const { width, height } = project.field;
  const seasonField = seasonOf(project.field).field;
  const start = routine.start ?? project.robot.start;
  const segments = routeSegments(project, routine);
  const goals = routine.nodes.flatMap((n, i) => n.kind === "pose" && n.goal ? [{ ...n.goal, step: i + 1 }] : []);
  return (
    <svg className="mx-mini-field" viewBox={`-0.2 -0.2 ${width + 0.4} ${height + 0.4}`} aria-hidden="true">
      <g transform={`translate(0 ${height}) scale(${width / seasonField.length} ${-height / seasonField.width})`}>
        <FieldArt field={seasonField} />
      </g>
      {segments.map((s, i) => (
        <path
          key={i}
          d={`M${s.from.x},${height - s.from.y} L${s.to.x},${height - s.to.y}`}
          stroke="var(--mx-path)"
          strokeWidth=".12"
          strokeLinecap="round"
          fill="none"
        />
      ))}
      {goals.map((g, i) => (
        <g key={i} transform={`translate(${g.x} ${height - g.y})`}>
          <circle r={goals.length <= 8 ? ".26" : ".13"} fill="var(--mx-halo)" stroke="var(--mx-path)" strokeWidth=".06" />
          {goals.length <= 8 && <text y=".1" fontSize=".3" fill="white" textAnchor="middle">{g.step}</text>}
        </g>
      ))}
      <circle cx={start.x} cy={height - start.y} r=".26" fill="var(--mx-start)" />
    </svg>
  );
});

/** What agents (or anyone) changed and is waiting for a person, and what was merged but isn't on the robot. */
function ChangesToReview({ go }: { go: (d: Destination) => void }) {
  const reviews = useReviews();
  const [repo, setRepo] = useRobotRepo();
  const main = "main";
  const open = (b: { base: string; sha: string }) => {
    requestCompare(b.base, b.sha);
    go("changes");
  };
  const waiting = reviews.merged.filter((b) => b.onRobot === false && !b.log);
  return (
    <Panel
      title="Changes to review"
      icon={GitCompare}
      actions={
        repo ? (
          <Button size="sm" variant="ghost" onClick={() => go("changes")}>
            All changes <ArrowRight size={14} />
          </Button>
        ) : undefined
      }
    >
      {!desktop ? (
        <div className="mx-panel-empty">
          <p>Open a saved review here or use the desktop app to compare branches.</p>
          <Button size="sm" onClick={() => go("changes")}>Open Changes</Button>
        </div>
      ) : !repo ? (
        <div className="mx-panel-empty">
          <p>Choose a repository to see branches awaiting review.</p>
          <Button size="sm" variant="primary" icon={FolderGit2} onClick={() => void chooseRepo(setRepo)}>
            Choose robot code folder
          </Button>
        </div>
      ) : reviews.toReview.length ? (
        <div className="mx-work-list">
          {reviews.toReview.slice(0, 4).map((b) => (
            <BranchRow key={b.name} branch={b} main={main} open={() => open(b)} />
          ))}
          {reviews.toReview.length > 4 && (
            <button type="button" className="mx-link" onClick={() => go("changes")}>
              and {reviews.toReview.length - 4} more
            </button>
          )}
        </div>
      ) : (
        <p className="mx-summary-line is-good">
          <CheckCircle2 size={16} />
          {reviews.main ? "Nothing is waiting for review" : "This folder has no main branch to review against"}
        </p>
      )}
      {waiting.length > 0 && (
        <button type="button" className="mx-link mx-work-pending" onClick={() => open(waiting[0])}>
          {waiting.length} merged change{waiting.length === 1 ? " is" : "s are"} not on the robot
        </button>
      )}
    </Panel>
  );
}

export function OverviewPage({ s, go }: { s: SuiteState; go: (d: Destination) => void }) {
  const { project } = s;
  const robot = useRobot();
  const lib = useLogLibrary();
  const errors = s.issues.filter((i) => i.severity === "error");
  const warnings = s.issues.filter((i) => i.severity === "warning");
  const recent = lib.logs.filter((l) => !l.archived).slice(0, 5);
  const flagged = recent.filter((l) => l.summary?.errors).length;
  const status = useLiveStatus();
  const [, refreshExport] = useState(0);
  const exportState = cppExportState(project);
  const [repo] = useRobotRepo();
  // The robot repo has its own project file and this window shows a different project.
  const repoProject = useRepoProject(repo);
  const unlinked = repoProject && !samePath(s.projectPath, repoProject) ? repoProject : undefined;
  const routines = useMemo(() => {
    const signals = Object.fromEntries(project.signals.map((signal) => [signal.key, signal.initial]));
    return project.routines.map((routine, index) => {
      const errors = s.issues.filter((issue) => issue.severity === "error" &&
        (issue.path === `routines.${index}` || issue.path.startsWith(`routines.${index}.`)));
      const run = simulateOutcome(project, routine, signals, { mode: "path", maxSeconds: 30 });
      return { routine, errors, seconds: run.status === "completed" ? run.frame.time : undefined };
    });
  }, [project, s.issues]);
  const analyzed = recent.filter((l) => l.summary);
  const voltages = analyzed.flatMap((l) => (l.summary!.minVoltage !== undefined ? [l.summary!.minVoltage] : []));
  const currents = analyzed.flatMap((l) => (l.summary!.peakCurrent !== undefined ? [l.summary!.peakCurrent] : []));
  const lowestVoltage = voltages.length ? Math.min(...voltages) : undefined;
  const peakCurrent = currents.length ? Math.max(...currents) : undefined;
  const loggedMinutes = analyzed.reduce((sum, l) => sum + l.summary!.duration, 0) / 60;
  const lastRevision = analyzed.find((l) => l.summary!.revision)?.summary!.revision;
  return (
    <div className="mx-page-scroll mx-overview">
      <div className="mx-workspace-title"><LayoutDashboard size={17} /> Overview</div>
      <header className="mx-hello">
        <div>
          <h1>{project.name}</h1>
          <p>
            Team {robot.config.team} · {project.robot.name}
          </p>
        </div>
      </header>

      {unlinked && (
        <p className="mx-repo-project" role="status">
          <FolderGit2 size={15} />
          <span>
            This robot's autos and state machines are in <code>robot.mayhem.json</code> in the robot code folder; this window shows a different project.
          </span>
          <Button size="sm" onClick={() => void s.openProjectFile(unlinked)}>
            Open it
          </Button>
        </p>
      )}
      <div className="mx-overview-grid">
        <div className="mx-col">
          <div className="mx-gallery-head">
            <h2>Autonomous routines</h2>
            <Button variant="primary" icon={Plus} onClick={() => {
              if (s.createRoutine()) go("autos");
            }}>New routine</Button>
          </div>
          <section className="mx-gallery" aria-label="Autonomous routines">
            {routines.map(({ routine: r, errors: routineIssues, seconds }) => {
              const steps = r.nodes.filter((n) => n.kind !== "finish").length;
              return (
                <div key={r.id} className="mx-auto-card">
                  <MiniField project={project} routine={r} />
                  <span className="mx-auto-card-text">
                    <strong>{r.name}</strong>
                    <small>
                      <span>{steps} steps{seconds !== undefined ? ` · ${seconds.toFixed(1)} s` : ""}</span>
                      {routineIssues.length ? (
                        <Badge tone="bad">{routineIssues.length} errors</Badge>
                      ) : seconds !== undefined && seconds <= seasonOf(project.field).autoSeconds ? (
                        <Badge tone="good">Ready</Badge>
                      ) : seconds !== undefined ? (
                        <Badge tone="warn">Over by {(seconds - seasonOf(project.field).autoSeconds).toFixed(1)} s</Badge>
                      ) : <Badge tone="warn">Doesn't finish</Badge>}
                    </small>
                  </span>
                  <button
                    className="mx-open-editor"
                    aria-label={`Open editor for ${r.name}`}
                    onClick={() => {
                      s.selectRoutine(r.id);
                      go("autos");
                    }}
                  >
                    Open editor <ArrowRight size={15} />
                  </button>
                  <Button
                    icon={Play}
                    title="Preview"
                    aria-label={`Preview ${r.name}`}
                    onClick={() => {
                      s.selectRoutine(r.id);
                      s.setPlaying(true);
                      go("autos");
                    }}
                  >
                    Preview
                  </Button>
                </div>
              );
            })}
          </section>
          <Panel
            title="Autos and state machines"
            icon={errors.length ? AlertOctagon : warnings.length ? AlertTriangle : CheckCircle2}
            actions={
              <Button size="sm" variant="ghost" onClick={() => go("autos")}>
                Open Autos <ArrowRight size={14} />
              </Button>
            }
          >
            {errors.length || warnings.length ? (
              <ul className="mx-issues">
                {[...errors, ...warnings].slice(0, 6).map((i, n) => (
                  <li key={n} className={`is-${i.severity}`}>
                    {i.severity === "error" ? <AlertOctagon size={14} /> : <AlertTriangle size={14} />}
                    {i.message}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mx-summary-line is-good">
                <CheckCircle2 size={16} />
                No problems in {project.routines.length} {project.routines.length === 1 ? "routine" : "routines"}
              </p>
            )}
            {exportState === "stale" && (
              <p className="mx-summary-line is-warn mx-overview-note">
                <AlertTriangle size={16} />
                Routines changed since the last C++ export
                <Button size="sm" onClick={() => { downloadCpp(project); refreshExport((n) => n + 1); }}>
                  Export C++
                </Button>
              </p>
            )}
          </Panel>
        </div>
        <div className="mx-col">
          <Panel title="Robot health" icon={Activity} actions={
            <Button variant="ghost" size="sm" onClick={() => go("robot")}>View robot <ArrowRight size={14} /></Button>
          }>
            <div className="mx-stats">
              <Stat
                label="Connection"
                value={status === "connected" ? "Connected" : status === "disconnected" ? "Offline" : "Connecting"}
                tone={status === "connected" ? "good" : undefined}
              />
              {analyzed.length > 0 && <>
                <Stat
                  label="Lowest battery"
                  value={lowestVoltage?.toFixed(1) ?? "—"}
                  unit={lowestVoltage !== undefined ? "V" : undefined}
                  tone={lowestVoltage === undefined ? undefined : lowestVoltage < 7 ? "bad" : lowestVoltage < 9 ? "warn" : "good"}
                />
                <Stat label="Peak draw" value={peakCurrent?.toFixed(0) ?? "—"} unit={peakCurrent !== undefined ? "A" : undefined} />
                <Stat label="Time logged" value={loggedMinutes.toFixed(loggedMinutes < 10 ? 1 : 0)} unit="min" />
              </>}
            </div>
            {analyzed.length > 0 && <p className="mx-help mx-overview-note">
              From the last {analyzed.length} analyzed {analyzed.length === 1 ? "log" : "logs"}
              {lastRevision && ` · Latest revision ${lastRevision.slice(0, 7)}`}
            </p>}
          </Panel>
          <ChangesToReview go={go} />
          <Panel
            title="Latest logs"
            icon={FileChartColumn}
            actions={recent.length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => go("logs")}>
                All logs <ArrowRight size={14} />
              </Button>
            )}
          >
            {recent.length ? (
              <>
                <p className={`mx-summary-line is-${flagged ? "bad" : "good"}`}>
                  {flagged ? <AlertOctagon size={16} /> : <CheckCircle2 size={16} />}
                  {flagged
                    ? `${flagged} of the last ${recent.length} logs have red flags`
                    : `No red flags in the last ${recent.length} logs`}
                </p>
                <div className="mx-mini-logs">
                  {recent.map((l) => (
                    <button
                      key={l.id}
                      onClick={() => {
                        void lib.open(l);
                        go("logs");
                      }}
                    >
                      <span>
                        <strong>{l.name.replace(/\.wpilog$/i, "")}</strong>
                        <small>
                          {timeAgo(l.added)}
                          {l.summary?.minVoltage !== undefined && ` · min ${l.summary.minVoltage.toFixed(1)} V`}
                        </small>
                      </span>
                      {l.summary ? (
                        l.summary.errors ? (
                          <Badge tone="bad">{l.summary.errors} red</Badge>
                        ) : l.summary.warnings ? (
                          <Badge tone="warn">{l.summary.warnings} warn</Badge>
                        ) : (
                          <Badge tone="good">clean</Badge>
                        )
                      ) : (
                        <Badge>not analyzed</Badge>
                      )}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <div className="mx-panel-empty">
                <p>Import a log to see battery voltage and current draw.</p>
                <Button size="sm" onClick={() => go("logs")}>
                  Open Logs
                </Button>
              </div>
            )}
          </Panel>
        </div>
      </div>
      {desktop && <Explainer />}
    </div>
  );
}
