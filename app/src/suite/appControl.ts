import { useEffect, useRef } from "react";
import { registerCommands } from "../control/registry";
import { bridgeEnabled, onBridgeEnabled, startBridge } from "../control/bridge";
import { useLogLibrary } from "./logLibrary";
import { desktop } from "./native";
import { isExtraWindow } from "./windows";
import { accents, type Accent, type ThemeChoice } from "./settings/theme";
import { formatCustom, isHexColor, parseCustom } from "../palette";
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
  customColor: string;
  setCustomColor: (color: string) => void;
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
      return { page: PAGE_NAMES[c.page], pages: PAGES.map((p) => PAGE_NAMES[p]), theme: c.theme, accent: c.accent, customColor: c.customColor, project: c.s.project.name, projectFile: c.s.projectPath ?? null, desktop };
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
        description: `Sets light, dark or system mode and/or the theme color (${accents.join(", ")}). Custom is a background and an accent color for each of light and dark mode; giving any of them picks Custom.`,
        params: {
          mode: { type: "string", description: "Light or dark", enum: ["light", "dark", "system"] },
          accent: { type: "string", description: "Theme color", enum: accents },
          lightBackground: { type: "string", description: "Custom light mode background, #rrggbb" },
          lightAccent: { type: "string", description: "Custom light mode accent, #rrggbb" },
          darkBackground: { type: "string", description: "Custom dark mode background, #rrggbb" },
          darkAccent: { type: "string", description: "Custom dark mode accent, #rrggbb" },
        },
        run: (a) => {
          const keys = ["lightBackground", "lightAccent", "darkBackground", "darkAccent"] as const;
          for (const key of keys) {
            if (a[key] !== undefined && !isHexColor(String(a[key]))) throw new Error(`${key} must be #rrggbb, not "${a[key]}".`);
          }
          if (a.mode) latest.current.setTheme(a.mode as ThemeChoice);
          const old = parseCustom(latest.current.customColor);
          const pick = (key: (typeof keys)[number], fallback: string) => (a[key] === undefined ? fallback : String(a[key]).toLowerCase());
          const custom = {
            light: { background: pick("lightBackground", old.light.background), accent: pick("lightAccent", old.light.accent) },
            dark: { background: pick("darkBackground", old.dark.background), accent: pick("darkAccent", old.dark.accent) },
          };
          const changed = keys.some((key) => a[key] !== undefined);
          if (changed) latest.current.setCustomColor(formatCustom(custom));
          const accent = changed ? "Custom" : (a.accent as Accent | undefined);
          if (accent) latest.current.setAccent(accent);
          return { mode: a.mode ?? latest.current.theme, accent: accent ?? latest.current.accent, custom };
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
      // One agent bridge for the app: the first window's.
      const on = bridgeEnabled(desktop) && !isExtraWindow();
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
