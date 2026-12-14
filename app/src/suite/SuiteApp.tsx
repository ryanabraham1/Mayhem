import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Activity,
  ArrowUpCircle,
  ChevronsUpDown,
  GitCompare,
  GitBranch,
  LayoutDashboard,
  Moon,
  Route,
  PanelLeft,
  Settings,
  Sun,
  TriangleAlert,
  X,
  Cpu,
  FlaskConical,
  ChartSpline,
} from "lucide-react";
import { useSuiteProject, type SuiteState } from "./useSuiteProject";
import { RobotProvider, useLiveStatus, useRobot } from "./robot";
import { samePath, useRepoProject, useRobotRepo } from "./robotRepo";
import { LogLibraryProvider, useLogLibrary } from "./logLibrary";
import { ProjectPicker } from "./ProjectPicker";
import { AutosPage } from "./autos/AutosPage";
import { StatesPage } from "./states/StatesPage";
import { LogsPage } from "./logs/LogsPage";
import { seasonOf } from "./core/seasons.ts";
import { RobotPage, setRobotTab } from "./robot/RobotPage";
import { SimulationPage } from "./robot/RobotSim";
import { ReviewProvider, useReviews } from "./changes/reviewList";
import { ChangesPage } from "./changes/ChangesPage";
import { OverviewPage } from "./overview/OverviewPage";
import { accents, SettingsPage, type Accent, type ThemeChoice } from "./settings/SettingsPage";
import { desktop, invoke } from "./native";
import { ContextMenuHost } from "./ContextMenu";
import { installUpdate, startUpdateChecks, useUpdater } from "../updater";
import { useStudioLink } from "./studio/studioLink";
import { useAppControl } from "./appControl";
import "./suite.css";
import appPackage from "../../package.json";

let updateChecksStarted = false;

export type Page =
  | "overview"
  | "changes"
  | "autos"
  | "states"
  | "sim"
  | "logs"
  | "studio"
  | "robot"
  | "settings";
export const PAGES: readonly Page[] = ["overview", "changes", "autos", "states", "sim", "logs", "studio", "robot", "settings"];
// Studio (and its 3D view) loads when first opened, so the app starts as fast as before.
const StudioPage = lazy(() => import("./studio/StudioPage"));
const navigation = [
  { id: "overview", name: "Overview", icon: LayoutDashboard },
  { id: "changes", name: "Changes", icon: GitCompare },
  { id: "autos", name: "Autonomous", icon: Route },
  { id: "states", name: "State machines", icon: GitBranch },
  { id: "sim", name: "Simulation", icon: FlaskConical },
  { id: "logs", name: "Logs", icon: Activity },
  { id: "studio", name: "Studio", icon: ChartSpline },
  { id: "robot", name: "Robot", icon: Cpu },
] as const;
const PAGE_KEY = "mayhem.page.v1";
const ACCENT_KEY = "mayhem.accent";
const THEME_KEY = "mayhem.theme";

function load<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const saved = localStorage.getItem(key) as T | null;
    if (saved && allowed.includes(saved)) return saved;
  } catch {}
  return fallback;
}
function systemDark() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches;
}

function UpdateNotice() {
  const u = useUpdater();
  if (!u.version || u.phase === "idle" || u.dismissed) return null;
  const working = u.phase === "downloading" || u.phase === "restarting";
  return (
    <div className="mx-update" role="status">
      <ArrowUpCircle size={16} />
      <span>
        <strong>Mayhem {u.version}</strong>
        <small>
          {u.phase === "downloading"
            ? "Downloading…"
            : u.phase === "restarting"
              ? "Restarting…"
              : u.phase === "error"
                ? "Update failed. Try again."
                : "Ready to install"}
        </small>
      </span>
      {!working && (
        <button className="mx-btn mx-btn-primary mx-btn-sm" onClick={() => void installUpdate()}>
          Install
        </button>
      )}
    </div>
  );
}

/** Branches waiting for review, on the Changes tab. */
function WaitingCount() {
  const n = useReviews().toReview.length;
  return n ? <i className="mx-nav-count" aria-label={`${n} to review`}>{n}</i> : null;
}

function SidebarRobot({ go }: { go: () => void }) {
  const robot = useRobot();
  const { sync } = useLogLibrary();
  const status = useLiveStatus();
  const tone = status === "connected" ? "good" : status === "disconnected" ? "neutral" : "warn";
  return (
    <button className="mx-side-robot" onClick={go} title={`Team ${robot.config.team} · ${status} · Robot connection and log collection`}>
      <i className={`mx-dot is-${tone}`} />
      <span>
        <strong>Team {robot.config.team}</strong>
        <small>
          {status === "connected" ? "Live" : status === "disconnected" ? "Offline" : "Connecting"}
          {sync.config.autoPull && " · collecting logs"}
          {sync.uploading && " · uploading"}
        </small>
      </span>
    </button>
  );
}

function Shell({
  s,
  theme,
  setTheme,
  dark,
}: {
  s: SuiteState;
  theme: ThemeChoice;
  setTheme: (t: ThemeChoice) => void;
  dark: boolean;
}) {
  const [page, setPageState] = useState<Page>(() =>
    load<Page>(PAGE_KEY, PAGES, "overview"),
  );
  const [accent, setAccent] = useState(() => load<Accent>(ACCENT_KEY, accents, "Purple"));
  useEffect(() => {
    document.documentElement.dataset.accent = accent;
    try {
      localStorage.setItem(ACCENT_KEY, accent);
    } catch {}
  }, [accent]);
  const editor = page === "autos" || page === "states" || page === "studio";
  const [compact, setCompact] = useState(false);
  const [editorExpanded, setEditorExpanded] = useState(false);
  const collapsed = editor ? !editorExpanded : compact;
  const [projectPicker, setProjectPicker] = useState(false);
  // Picking the robot code folder shows that robot: its own project file (autos, state machines)
  // opens and stays linked. A folder already chosen at launch is left to the Overview's prompt.
  const [repo, setRepo] = useRobotRepo();
  const repoProject = useRepoProject(repo);
  const shownRepo = useRef(repo);
  // And the other way: opening a project file that lives in a git repository makes that repository
  // the robot code folder, so Changes, Robot values and the rest follow the project. A project
  // outside any repository leaves the chosen folder alone.
  const repoRef = useRef(repo);
  repoRef.current = repo;
  useEffect(() => {
    const path = s.projectPath;
    if (!desktop || !path) return;
    let current = true;
    invoke<string | null>("review_git_root", { path })
      .then((root) => {
        if (!current || !root || samePath(root, repoRef.current)) return;
        shownRepo.current = root; // the project is already open; don't reopen the repo's own
        setRepo(root);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [s.projectPath]);
  const openProjectFile = useRef(s.openProjectFile);
  openProjectFile.current = s.openProjectFile;
  const projectPath = useRef(s.projectPath);
  projectPath.current = s.projectPath;
  useEffect(() => {
    if (!repoProject || shownRepo.current === repo) return;
    shownRepo.current = repo;
    if (!samePath(projectPath.current, repoProject)) void openProjectFile.current(repoProject);
  }, [repo, repoProject]);
  const setPage = (p: Page) => {
    setPageState(p);
    if (p !== "autos") s.setPlaying(false);
    try {
      localStorage.setItem(PAGE_KEY, p);
    } catch {}
  };
  const studioRequest = useStudioLink((x) => x.pending);
  useEffect(() => {
    if (studioRequest) setPage("studio");
  }, [studioRequest]);
  useAppControl({ page, setPage, theme, setTheme, accent, setAccent, s });

  return (
    <div className="mx-app" data-page={page} data-compact={collapsed}>
      <ContextMenuHost />
      {projectPicker && (
        <ProjectPicker
          project={s.project}
          path={s.projectPath}
          activate={s.switchProject}
          rename={(name) =>
            !!s.commit((p) => {
              p.name = name;
            })
          }
          open={() => {
            if (desktop) void s.openNativeProject();
            else document.getElementById("mx-project-import")?.click();
          }}
          close={() => setProjectPicker(false)}
          notify={s.notify}
        />
      )}
      <input
        id="mx-project-import"
        type="file"
        accept=".json"
        hidden
        aria-label="Import project file"
        onChange={(event) => {
          void s.importProject(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      <header className="mx-top">
        <div className="mx-brand">
          <Route aria-hidden="true" className="mx-brand-mark" size={30} />
          <strong>Mayhem</strong>
          <button
            className="mx-icon-btn"
            aria-label="Toggle navigation"
            aria-expanded={!collapsed}
            title={collapsed ? "Expand navigation" : "Collapse navigation"}
            onClick={() => editor ? setEditorExpanded(!editorExpanded) : setCompact(!compact)}
          >
            <PanelLeft size={17} />
          </button>
        </div>
        <button
          className="mx-project-switch"
          aria-label="Switch project"
          aria-haspopup="dialog"
          title={`Switch project · ${s.project.name}`}
          onClick={() => setProjectPicker(true)}
        >
          <span className="mx-project-text">
            <strong>{s.project.name}</strong>
          </span>
          <ChevronsUpDown size={14} />
        </button>
        <nav className="mx-nav" aria-label="Suite tools">
          {navigation.map(({ id, name, icon: Icon }) => (
            <button
              key={id}
              aria-label={name}
              title={name}
              aria-current={page === id ? "page" : undefined}
              className={page === id ? "is-active" : ""}
              onClick={() => setPage(id)}
            >
              <Icon size={16} />
              <span>{name}</span>
              {id === "changes" && <WaitingCount />}
            </button>
          ))}
        </nav>
        <div className="mx-top-right">
          <SidebarRobot go={() => setPage("robot")} />
          <button
            className={`mx-icon-btn ${page === "settings" ? "is-active" : ""}`}
            aria-label="Settings"
            aria-current={page === "settings" ? "page" : undefined}
            title="Settings"
            onClick={() => setPage("settings")}
          >
            <Settings size={16} /><span>Settings</span>
          </button>
          <button
            className="mx-icon-btn"
            aria-label={`Switch to ${dark ? "light" : "dark"} mode`}
            title={`Switch to ${dark ? "light" : "dark"} mode`}
            onClick={() => setTheme(dark ? "light" : "dark")}
          >
            {dark ? <Sun size={16} /> : <Moon size={16} />}<span>{dark ? "Light mode" : "Dark mode"}</span>
          </button>
        </div>
      </header>
      <main className="mx-main">
        <UpdateNotice />
        {s.projectPath && (
          <span
            className={`mx-disk-status ${s.diskError || s.diskConflict ? "is-bad" : s.reloadedAt ? "is-news" : ""}`}
            role="status"
            title={`Watching ${s.projectPath}`}
          >
            {s.diskError
              ? "File invalid · showing last good version"
              : s.diskConflict
                ? "File changed · see below"
                : s.reloadedAt
                  ? `Reloaded from disk · ${s.reloadedAt.toLocaleTimeString()}`
                  : "Watching file"}
          </span>
        )}
        {page === "overview" && <OverviewPage s={s} go={setPage} />}
        {page === "autos" && <AutosPage s={s} />}
        {page === "states" && <StatesPage key={s.project.id} s={s} openAutos={() => setPage("autos")} />}
        {page === "sim" && <SimulationPage />}
        {page === "logs" && <LogsPage season={seasonOf(s.project.field)} notify={s.notify} openRobot={() => { setRobotTab("logs"); setPage("robot"); }} />}
        {page === "studio" && (
          <Suspense fallback={<div className="mx-page-loading" role="status">Opening Studio…</div>}>
            <StudioPage />
          </Suspense>
        )}
        {page === "robot" && <RobotPage s={s} openChanges={() => setPage("changes")} />}
        {page === "changes" && <ChangesPage notify={s.notify} go={setPage} />}
        {page === "settings" && (
          <SettingsPage
            accent={accent}
            setAccent={setAccent}
            theme={theme}
            setTheme={setTheme}
            notify={s.notify}
            s={s}
            version={appPackage.version}
          />
        )}
        {s.diskConflict && <DiskConflict s={s} />}
        {s.diskError && !s.diskConflict && (
          <div className="mx-banner is-bad" role="alert">
            <TriangleAlert size={16} />
            <span>
              The project file can't be loaded ({s.diskError}). Showing the last good version; it reloads
              when the file is fixed.
            </span>
          </div>
        )}
      </main>
      {s.notice && (
        <div className="mx-toast" role="status">
          <TriangleAlert size={16} />
          <span>{s.notice}</span>
          <button aria-label="Dismiss message" onClick={s.clearNotice}>
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  );
}

/** The linked file changed while this copy has edits it lacks: ask, never discard either. */
function DiskConflict({ s }: { s: SuiteState }) {
  const [details, setDetails] = useState(false);
  return (
    <div className="mx-banner is-bad mx-disk-conflict" role="alert">
      <TriangleAlert size={16} />
      <div>
        <p>
          {s.diskChanges.length
            ? "The project file changed on disk while you had edits here. Nothing is saved to it until you choose."
            : "Your latest edits could not be saved to the project file. Nothing is lost; choose what to keep."}
        </p>
        {details && (
          <ul aria-label="Differences from the file">
            {s.diskChanges.length ? s.diskChanges.map((c) => <li key={c}>{c}</li>) : <li>Checking the file…</li>}
          </ul>
        )}
        <div className="mx-banner-actions">
          <button type="button" onClick={s.takeDiskVersion} disabled={!s.diskChanges.length}>
            Load file version
          </button>
          <button type="button" onClick={() => void s.keepMyVersion()}>
            Keep mine
          </button>
          <button type="button" className="mx-link" aria-expanded={details} onClick={() => setDetails((v) => !v)}>
            {details ? "Hide changes" : "Show changes"}
          </button>
        </div>
      </div>
    </div>
  );
}

function WithLogs({ s, children }: { s: SuiteState; children: ReactNode }) {
  const robot = useRobot();
  return (
    <LogLibraryProvider policy={s.project.extensions.logRules} notify={s.notify} host={robot.host}>
      {children}
    </LogLibraryProvider>
  );
}

export default function SuiteApp() {
  const s = useSuiteProject();
  const [theme, setThemeState] = useState<ThemeChoice>(() =>
    load<ThemeChoice>(THEME_KEY, ["light", "dark", "system"], "light"),
  );
  const [systemIsDark, setSystemIsDark] = useState(systemDark);
  useEffect(() => {
    const query = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!query) return;
    const listener = () => setSystemIsDark(query.matches);
    query.addEventListener?.("change", listener);
    return () => query.removeEventListener?.("change", listener);
  }, []);
  const dark = theme === "dark" || (theme === "system" && systemIsDark);
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [dark]);
  const setTheme = (t: ThemeChoice) => {
    setThemeState(t);
    try {
      localStorage.setItem(THEME_KEY, t);
    } catch {}
  };
  useEffect(() => {
    if (updateChecksStarted) return;
    updateChecksStarted = true;
    startUpdateChecks();
  }, []);
  return (
    <RobotProvider>
      <WithLogs s={s}>
        <ReviewProvider>
          <Shell s={s} theme={theme} setTheme={setTheme} dark={dark} />
        </ReviewProvider>
      </WithLogs>
    </RobotProvider>
  );
}
