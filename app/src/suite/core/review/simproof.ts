/**
 * Sim proof: every scenario run on both revisions, judged against its expectations and compared
 * before/after. The runner (desktop app or CLI) builds and runs; this decides what passed.
 */
import type { Recording } from "../analysis.ts";
import type { MachineManifest } from "../machines.ts";
import { checkExpectations, compareOutcomes, outcomeOf, probeInput, signalQueries, type Check, type Outcome, type Physics, type Scenario, type WaitResult } from "./scenarios.ts";
import type { ProofSummary } from "./proofs.ts";

export interface SimRunner {
  /** Build `rev` with the probe; returns the folder runs go in. */
  prepare(rev: string): Promise<{ dir: string; cached: boolean }>;
  run(dir: string, id: string, scenario: string): Promise<{ log?: string | null; result?: string | null; ok: boolean; output: string }>;
  readLog(path: string): Promise<Recording>;
}

export interface ScenarioResult {
  scenario: Scenario;
  before?: Outcome;
  after?: Outcome;
  /** Expectations, judged on the after run. */
  checks: Check[];
  /** What a driver would notice differently (empty: same behavior). */
  differences: string[];
  /** The after run crashed or failed an expectation. */
  failed: boolean;
  /** Expectations judged on the before run (when one ran). */
  beforeChecks?: Check[];
  /** The before run crashed or failed an expectation (when one ran). */
  beforeFailed?: boolean;
  error?: string;
  logs: { before?: string; after?: string };
}

export interface SimProof {
  results: ScenarioResult[];
  /** Every expectation passed and every run finished. */
  passed: boolean;
  /** Scenarios that behave differently. */
  changed: number;
}

/**
 * How many scenario processes to run at once. A run spends most of its time waiting rather than
 * computing (about 5 s of a ~10 s run is Phoenix's start-up wait), so twice the cores keeps the CPU
 * busy: measured on 10 cores, 20 at once ran about twice as many scenarios a second as 9.
 */
export function defaultParallel(cores = (globalThis as { navigator?: { hardwareConcurrency?: number } }).navigator?.hardwareConcurrency) {
  return Math.max(2, Math.min(32, 2 * (cores ?? 4)));
}

/**
 * Runs `scenarios` on `before` (optional) and `after`, `parallel` processes at a time. The first
 * version's scenarios start as soon as it is built, while the second version builds.
 */
export async function runSimProof(
  runner: SimRunner,
  revs: { before?: string; after: string },
  scenarios: Scenario[],
  machines: MachineManifest[],
  progress: (text: string, done: number, total: number) => void = () => {},
  parallel = defaultParallel(),
): Promise<SimProof> {
  const sides = (revs.before ? (["before", "after"] as const) : (["after"] as const)) as readonly ("before" | "after")[];
  const results: ScenarioResult[] = scenarios.map((scenario) => ({ scenario, checks: [], differences: [], failed: false, logs: {} }));
  // One side's jobs after the other's, so workers run the version that is ready.
  const jobs = sides.flatMap((side) => results.map((r) => ({ r, side })));
  let done = 0;
  // Builds one after the other (each already uses every core); a failed build stops the proof.
  const dirs: Partial<Record<"before" | "after", Promise<string>>> = {};
  let built: Promise<unknown> = Promise.resolve();
  for (const side of sides) {
    const dir = built.then(async () => {
      progress(`Building ${side === "before" ? "the before" : "the after"} version with the probe…`, done, jobs.length);
      return (await runner.prepare(side === "before" ? revs.before! : revs.after)).dir;
    });
    dir.catch(() => {}); // reported once, below
    dirs[side] = dir;
    built = dir;
  }
  let buildError: unknown;
  const work = async ({ r, side }: (typeof jobs)[number]) => {
    let dir: string;
    try {
      dir = await dirs[side]!;
    } catch (e) {
      buildError ??= e;
      return;
    }
    try {
      const run = await runner.run(dir, r.scenario.id, JSON.stringify(probeInput(r.scenario)));
      if (!run.ok || !run.log) throw new Error(`The simulation stopped early.\n${run.output}`);
      const result = run.result ? (JSON.parse(run.result) as { physics?: Physics; waits?: WaitResult[] }) : {};
      r[side] = outcomeOf(await runner.readLog(run.log), machines, result.physics, undefined, { channels: signalQueries(r.scenario), waits: result.waits });
      r.logs[side] = run.log;
    } catch (e) {
      if (side === "after") r.error = (e as Error).message;
      else r.error ??= `Before: ${(e as Error).message}`;
    }
    progress(`Ran ${r.scenario.name} (${side})`, ++done, jobs.length);
  };
  const queue = [...jobs];
  await Promise.all(Array.from({ length: Math.max(1, parallel) }, async () => {
    for (let job = queue.shift(); job && buildError === undefined; job = queue.shift()) await work(job);
  }));
  await built; // a failed build throws here
  if (buildError !== undefined) throw buildError;
  for (const r of results) {
    if (r.after) r.checks = checkExpectations(r.scenario, r.after, machines);
    if (r.before && r.after) r.differences = compareOutcomes(r.before, r.after).differences;
    r.failed = !r.after || r.checks.some((c) => !c.pass);
    if (revs.before) {
      if (r.before) r.beforeChecks = checkExpectations(r.scenario, r.before, machines);
      r.beforeFailed = !r.before || !!r.beforeChecks?.some((c) => !c.pass);
    }
  }
  return { results, passed: results.every((r) => !r.failed), changed: results.filter((r) => r.differences.length).length };
}

/**
 * What a new or changed scenario proves, from its runs on both versions:
 * - `red-green`: fails on the before version, passes now. It reproduces the bug (or the missing
 *   feature) this change fixes, and keeps it fixed.
 * - `passes-on-base`: passes on both. It guards behavior that already worked; it does not show
 *   that this change fixed anything.
 * - `still-failing`: fails on both: the fix doesn't work yet (or the scenario is wrong).
 * - `breaks`: passes on the before version and fails now: this change broke it.
 * - `untested`: there is no before run to judge it against.
 */
export type TestVerdict = "red-green" | "passes-on-base" | "still-failing" | "breaks" | "untested";

export interface ScenarioTest {
  scenario: string;
  verdict: TestVerdict;
  /** The expectations that failed on the before version: what the scenario caught. */
  caught?: string[];
  /** The expectations that fail now. */
  failing?: string[];
}

const failedChecks = (checks: Check[] | undefined) => (checks ?? []).filter((c) => !c.pass).map((c) => `${c.text} (${c.detail})`);

/** The verdict of every scenario named in `tested` (the ones this change adds or changes). */
export function scenarioTests(proof: SimProof, tested: Iterable<string>): ScenarioTest[] {
  const names = new Set(tested);
  return proof.results
    .filter((r) => names.has(r.scenario.name))
    .map((r) => {
      const verdict: TestVerdict =
        r.beforeFailed === undefined ? "untested" : r.beforeFailed ? (r.failed ? "still-failing" : "red-green") : r.failed ? "breaks" : "passes-on-base";
      const caught = r.beforeFailed ? (r.before ? failedChecks(r.beforeChecks) : [r.error?.startsWith("Before:") ? r.error : "The before run did not finish"]) : [];
      const failing = r.failed ? failedChecks(r.checks) : [];
      return { scenario: r.scenario.name, verdict, ...(caught.length ? { caught } : {}), ...(failing.length ? { failing } : {}) };
    });
}

/** A finished proof, reduced to what is kept on a task's commit. */
export function summarizeProof(
  proof: SimProof,
  meta: { by: string; before?: string; partial?: boolean; tests?: ScenarioTest[] },
): Omit<ProofSummary, "at"> {
  const named = (verdict: TestVerdict) => (meta.tests ?? []).filter((t) => t.verdict === verdict).map((t) => t.scenario);
  return {
    ...(meta.before ? { before: meta.before } : {}),
    by: meta.by,
    ran: proof.results.length,
    failed: proof.results.filter((r) => r.failed).map((r) => r.scenario.name),
    different: proof.results.filter((r) => r.differences.length).map((r) => r.scenario.name),
    ...(meta.partial ? { partial: true } : {}),
    ...(meta.tests && meta.before ? { tests: { reproduced: named("red-green"), passesOnBase: named("passes-on-base") } } : {}),
  };
}
