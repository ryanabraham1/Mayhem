import { useEffect, useMemo, useState } from "react";
import { desktop, invoke } from "./native";

/**
 * The robot code folder (a git repo) every page works on: Changes, Simulation, Robot values, the
 * 3D robot model. It follows the open project: a project file inside a git repository makes that
 * repository the folder (SuiteApp, useRepoFollowsProject). Only a project outside any repository
 * keeps a folder chosen by hand, remembered for that project alone.
 */
const REPO_KEY = "mayhem.review.repo";
/** Folders chosen by hand, by project id (for projects that are not in a git repository). */
const CHOSEN_KEY = "mayhem.review.repoByProject.v1";
const AUTHOR_KEY = "mayhem.review.author";
const EVENT = "mayhem-robot-repo";
/** A person chose a folder (not the project switching it): SuiteApp opens that folder's own project. */
const CHOSEN_EVENT = "mayhem-robot-repo-chosen";

const read = (key: string) => {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
};
const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* a convenience only */
  }
  window.dispatchEvent(new CustomEvent(EVENT));
};

function useShared(key: string) {
  const [value, setValue] = useState(() => read(key));
  useEffect(() => {
    const sync = () => setValue(read(key));
    window.addEventListener(EVENT, sync);
    return () => window.removeEventListener(EVENT, sync);
  }, [key]);
  return [value, (next: string) => write(key, next)] as const;
}

/** The project open now (its id), whose folder a choice by hand is remembered for. */
let openProject = "";

function choices(): Record<string, string> | undefined {
  try {
    const raw = localStorage.getItem(CHOSEN_KEY);
    if (raw === null) return undefined;
    const all = JSON.parse(raw);
    return all && typeof all === "object" && !Array.isArray(all) ? all : {};
  } catch {
    return {};
  }
}
function remember(project: string, path: string) {
  const all = choices() ?? {};
  if (path) all[project] = path;
  else delete all[project];
  try {
    localStorage.setItem(CHOSEN_KEY, JSON.stringify(all));
  } catch {
    /* a convenience only */
  }
}
/**
 * The folder chosen by hand for this project, or "". The first time (an older Mayhem kept one
 * folder for every project), that folder becomes the choice of the project open now.
 */
export function chosenRepo(project: string): string {
  const all = choices();
  if (all) return typeof all[project] === "string" ? all[project] : "";
  const legacy = read(REPO_KEY);
  remember(project, legacy);
  return legacy;
}

/**
 * The robot code folder and the way a person chooses one by hand ("Choose robot code folder").
 * A choice is remembered for the open project, and opens the folder's own project when it has one.
 */
export function useRobotRepo() {
  const [repo, set] = useShared(REPO_KEY);
  const choose = (path: string) => {
    if (openProject) remember(openProject, path);
    set(path);
    window.dispatchEvent(new CustomEvent<string>(CHOSEN_EVENT, { detail: path }));
  };
  return [repo, choose] as const;
}

/** Calls `chosen` with each folder a person chooses by hand. Returns the unsubscribe. */
export function onRepoChosen(chosen: (path: string) => void) {
  const listen = (e: Event) => chosen((e as CustomEvent<string>).detail);
  window.addEventListener(CHOSEN_EVENT, listen);
  return () => window.removeEventListener(CHOSEN_EVENT, listen);
}

const slashes = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");
/** `path` is `folder` or inside it. */
const inside = (path: string, folder: string) => !!folder && (slashes(path) + "/").startsWith(slashes(folder) + "/");

/**
 * Keeps the robot code folder on the open project: the git repository its file is in, else the
 * folder chosen by hand for it, else none. A switch clears the last project's folder at once
 * (unless the new file is inside it), so no page goes on building, simulating or drawing the
 * last project's robot while the new one's repository is looked up.
 */
export function useRepoFollowsProject(project: string, projectPath: string | null) {
  useEffect(() => {
    openProject = project;
    if (!desktop) return;
    const choice = chosenRepo(project);
    const follow = (path: string) => {
      if (read(REPO_KEY) !== path) write(REPO_KEY, path);
    };
    if (!projectPath) return follow(choice);
    if (!inside(projectPath, read(REPO_KEY))) follow("");
    let current = true;
    invoke<string | null>("review_git_root", { path: projectPath })
      .then((root) => current && follow(root || choice))
      .catch(() => current && follow(choice));
    return () => {
      current = false;
    };
  }, [project, projectPath]);
}

/** The name feedback is signed with on this computer. */
export const useAuthor = () => useShared(AUTHOR_KEY);

/** deploy/mayhem-build.json, written by the robot code's build and read back off the robot. */
export interface BuildStamp {
  sha: string;
  branch: string;
  dirty: string[];
  builtAt: string;
  builtBy: string;
  computer?: string;
}
const STAMP_KEY = "mayhem.robot.stamp";
/**
 * What the robot was running the last time anyone checked (Robot → On the robot now), kept so
 * other pages can say whether a change has reached the robot without a connection.
 */
export function useRobotStamp() {
  const [raw, setRaw] = useShared(STAMP_KEY);
  const known = useMemo(() => {
    try {
      const value = raw ? (JSON.parse(raw) as { stamp: BuildStamp; checkedAt: number }) : undefined;
      return value?.stamp?.sha ? value : undefined;
    } catch {
      return undefined;
    }
  }, [raw]);
  const set = (stamp: BuildStamp) => setRaw(JSON.stringify({ stamp, checkedAt: Date.now() }));
  return [known, set] as const;
}

export async function chooseRepo(set: (path: string) => void) {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ directory: true, title: "Choose the robot code folder (a git repository)" });
  if (typeof picked === "string") set(picked);
}

export const samePath = (a?: string | null, b?: string | null) => !!a && !!b && slashes(a) === slashes(b);

/** The robot repo's own project file (`robot.mayhem.json`), or undefined when it has none. */
export async function repoProjectFile(repo: string): Promise<string | undefined> {
  if (!desktop || !repo) return undefined;
  const path = `${slashes(repo)}/robot.mayhem.json`;
  const project = await invoke<unknown>("read_suite_project", { path, allowMissing: true }).catch(() => undefined);
  return project ? path : undefined;
}

/**
 * The robot repo's own Mayhem project (`robot.mayhem.json`: its autos and state machines), once
 * the desktop app has found it. Undefined while looking and when the repo has none.
 */
export function useRepoProject(repo: string): string | undefined {
  const [found, setFound] = useState<{ repo: string; path?: string }>({ repo: "" });
  useEffect(() => {
    if (!desktop || !repo) return;
    let current = true;
    void repoProjectFile(repo).then((path) => current && setFound({ repo, path }));
    return () => {
      current = false;
    };
  }, [repo]);
  return found.repo === repo ? found.path : undefined;
}

const COMPARE_KEY = "mayhem.review.compare";
/** Asks the Changes page to compare these two revisions next time it opens. */
export function requestCompare(before: string, after: string) {
  try {
    sessionStorage.setItem(COMPARE_KEY, JSON.stringify({ before, after }));
  } catch {
    /* the Changes page then keeps its own choice */
  }
}
export function takeCompareRequest(): { before: string; after: string } | undefined {
  try {
    const value = sessionStorage.getItem(COMPARE_KEY);
    sessionStorage.removeItem(COMPARE_KEY);
    return value ? JSON.parse(value) : undefined;
  } catch {
    return undefined;
  }
}
