import { useEffect, useRef } from "react";
import { registerCommands } from "../control/registry";
import { bridgeEnabled, onBridgeEnabled, startBridge } from "../control/bridge";
import { useLogLibrary } from "./logLibrary";
import { desktop } from "./native";
import { accents, type Accent, type ThemeChoice } from "./settings/SettingsPage";
import type { SuiteState } from "./useSuiteProject";
import { openInStudio } from "./studio/studioLink";
import appPackage from "../../package.json";

type Page = "overview" | "changes" | "autos" | "states" | "sim" | "logs" | "studio" | "robot" | "settings";
const PAGES: Page[] = ["overview", "changes", "autos", "states", "sim", "logs", "studio", "robot", "settings"];
const PAGE_NAMES: Record<Page, string> = { overview: "Overview", changes: "Changes", autos: "Autonomous", states: "State machines", sim: "Simulation", logs: "Logs", studio: "Studio", robot: "Robot", settings: "Settings" };

interface Control {
  page: Page;
  setPage: (p: Page) => void;
  theme: ThemeChoice;
  setTheme: (t: ThemeChoice) => void;
  accent: Accent;
  setAccent: (a: Accent) => void;
  s: SuiteState;
}

/** The app-wide agent commands (navigate, theme, logs) and the connection to the local agent bridge. */
export function useAppControl(control: Control) {
  const latest = useRef(control);
  latest.current = control;
  const { logs } = useLogLibrary();
  const logsRef = useRef(logs);
  logsRef.current = logs;
  useEffect(() => {
    const status = () => {
      const c = latest.current;
      return { page: PAGE_NAMES[c.page], pages: PAGES.map((p) => PAGE_NAMES[p]), theme: c.theme, accent: c.accent, project: c.s.project.name, projectFile: c.s.projectPath ?? null, desktop };
    };
    const unregister = registerCommands([
      { name: "app.status", description: "Which page is open, the theme and accent color, and the open project.", run: status },
      {
        name: "app.navigate",
        description: `Opens a page: ${PAGES.map((p) => PAGE_NAMES[p]).join(", ")}.`,
        params: { page: { type: "string", description: "Page name or id", required: true } },
        run: (a) => {
          const want = String(a.page).toLowerCase();
          const page = PAGES.find((p) => p === want || PAGE_NAMES[p].toLowerCase() === want);
          if (!page) throw new Error(`No page "${a.page}". Pages: ${PAGES.map((p) => PAGE_NAMES[p]).join(", ")}.`);
          latest.current.setPage(page);
          return { page: PAGE_NAMES[page] };
        },
      },
      {
        name: "app.theme",
        description: `Sets light, dark or system mode and/or the accent color (${accents.join(", ")}).`,
        params: { mode: { type: "string", description: "Light or dark", enum: ["light", "dark", "system"] }, accent: { type: "string", description: "Accent color", enum: accents } },
        run: (a) => {
          if (a.mode) latest.current.setTheme(a.mode as ThemeChoice);
          if (a.accent) latest.current.setAccent(a.accent as Accent);
          return { mode: a.mode ?? latest.current.theme, accent: a.accent ?? latest.current.accent };
        },
      },
      {
        name: "app.logs",
        description: "The robot logs in the app's library: id, name, size, duration and problems found. Open one in Studio with app.open_in_studio.",
        run: () =>
          logsRef.current.map((l) => ({
            id: l.id,
            name: l.name,
            sizeMB: Math.round(l.bytes / 1e5) / 10,
            added: new Date(l.added).toISOString(),
            ...(l.summary ? { duration: Math.round(l.summary.duration), errors: l.summary.errors, warnings: l.summary.warnings } : {}),
            ...(l.archived ? { archived: true } : {}),
          })),
      },
      {
        name: "app.open_in_studio",
        description: "Opens a library log (id from app.logs) in Studio and switches to the Studio page.",
        params: { logId: { type: "string", description: "Library log id", required: true } },
        run: (a) => {
          if (!logsRef.current.some((l) => l.id === a.logId)) throw new Error(`No log ${a.logId} in the library. See app.logs.`);
          openInStudio(String(a.logId));
          return { opening: a.logId };
        },
      },
    ]);
    // On by default in the desktop app; in a browser only after the user turns it on in Settings.
    let stop: (() => void) | null = null;
    const sync = () => {
      const on = bridgeEnabled(desktop);
      if (on && !stop) stop = startBridge({ app: "Mayhem", version: appPackage.version, status });
      if (!on && stop) {
        stop();
        stop = null;
      }
    };
    sync();
    const unlisten = onBridgeEnabled(sync);
    return () => {
      unregister();
      unlisten();
      stop?.();
    };
  }, []);
}
