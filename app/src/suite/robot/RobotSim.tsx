import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FlaskConical, FolderGit2, Gamepad2, TriangleAlert } from "lucide-react";
import { readProject } from "../core/review/autos.ts";
import { parseMachineSpecs } from "../core/review/machines.ts";
import { buildReport, MACHINES_FILE, projectFile, WORKTREE, type Snapshot } from "../core/review/report.ts";
import { seasonOf } from "../core/seasons.ts";
import { SimProofView } from "../changes/SimProofView";
import { useSimProof } from "../changes/useSimProof";
import { desktop, invoke } from "../native";
import { chooseRepo, useRobotRepo } from "../robotRepo";
import { Button, EmptyState, PageHeader, Segmented } from "../ui";
import { LiveActions, LiveBody } from "./LiveSim";
import { useLiveSim } from "./useLiveSim";
import "../changes/changes.css";

/** The Simulation page: the sim run on its own, outside any comparison. */
export function SimulationPage() {
  return <RobotSim />;
}

/**
 * The robot code on this computer run in its own simulation, with nothing to compare against:
 * driven live, or every auto on the field, every button, the team's scenarios and their checks.
 */
export function RobotSim() {
  const [repo, setRepo] = useRobotRepo();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState<string>();
  const sim = useSimProof(repo, WORKTREE);
  const [tab, setTab] = useState<"live" | "scenarios">("live");
  // Owned here, so the live sim keeps running on the Scenarios tab (but only drives on its own).
  const live = useLiveSim(repo, tab === "live");

  // Only the open project's robot: a read of the last one's code that lands late is dropped.
  const repoRef = useRef(repo);
  repoRef.current = repo;
  const load = useCallback(async () => {
    if (!desktop || !repo) return undefined;
    try {
      const next = await invoke<Snapshot>("review_snapshot", { repo, rev: WORKTREE });
      if (repoRef.current !== repo) return undefined;
      setSnapshot(next);
      setError(undefined);
      return next;
    } catch (e) {
      if (repoRef.current !== repo) return undefined;
      setError(String(e));
      setSnapshot(undefined);
      return undefined;
    }
  }, [repo]);
  // Another robot's code: its states, buttons and autos replace the last one's (none until read).
  const [shown, setShown] = useState(repo);
  if (shown !== repo) {
    setShown(repo);
    setSnapshot(undefined);
    setError(undefined);
  }
  useEffect(() => {
    void load();
  }, [load]);

  // The view's facts about the code (its autos, the field) come from the same snapshot, compared with itself.
  const report = useMemo(() => (snapshot ? buildReport(snapshot, snapshot) : undefined), [snapshot]);
  const machines = useMemo(() => parseMachineSpecs(snapshot?.files[MACHINES_FILE]).machines, [snapshot]);
  const autos = useMemo(() => {
    const file = snapshot && projectFile(snapshot.files);
    return file ? (readProject(snapshot.files[file]).project?.routines ?? []).map((r) => r.name) : [];
  }, [snapshot]);
  const source = {
    sim: {
      ...sim,
      // Re-read the files first: what gets built is whatever is on this computer right now.
      start: async () => {
        const latest = (await load()) ?? snapshot;
        if (latest) await sim.start(latest, { after: WORKTREE });
      },
    },
    snapshots: snapshot ? { after: snapshot } : undefined,
  };

  const tabs = (
    <Segmented
      label="Simulation view"
      value={tab}
      onChange={setTab}
      options={[
        { value: "live", label: "Drive live", icon: Gamepad2 },
        { value: "scenarios", label: "Scenarios", icon: FlaskConical },
      ]}
    />
  );
  let body: ReactNode;
  if (!desktop)
    body = (
      <EmptyState icon={FlaskConical} title="Simulation needs the desktop app">
        You can also run <code>mayhem.mjs sim</code> from the command line.
      </EmptyState>
    );
  else if (!repo)
    body = (
      <EmptyState
        icon={FlaskConical}
        title="Choose the robot code folder"
        action={<Button variant="primary" icon={FolderGit2} onClick={() => void chooseRepo(setRepo)}>Choose robot code folder</Button>}
      >
        Drive the robot code live, or run every auto, button and scenario in its own simulation.
      </EmptyState>
    );
  else if (error)
    body = (
      <div className="mx-callout is-bad" role="alert">
        <TriangleAlert size={16} />
        <pre>{error}</pre>
      </div>
    );
  else if (!report) body = <p className="mx-help">Reading the robot code…</p>;
  else if (tab === "live") body = <LiveBody live={live} machines={machines} autos={autos} season={seasonOf(report.field)} />;
  else body = <SimProofView report={report} review={source} />;
  const workspace = tab === "live" && !!report && desktop && !!repo && !error;
  return (
    <div className="mx-sim">
      <PageHeader title="Simulation" actions={tab === "live" ? <LiveActions live={live} /> : undefined}>
        {desktop && repo && tabs}
      </PageHeader>
      {workspace ? body : <div className="mx-page-scroll">{body}</div>}
    </div>
  );
}
