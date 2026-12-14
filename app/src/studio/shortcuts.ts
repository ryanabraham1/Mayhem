/** Studio's keyboard shortcuts, AdvantageScope's where it has one (docs: overview/navigation/keyboard), in one
 * table: the key handler, the shortcuts help (?), and the command palette's key hints all read it. */
import { useEffect } from "react";
import { registerCommands } from "../control/registry";
import { activeDashboard, PANE_LABEL, type PaneKind } from "./core/layout.ts";
import { useStudio } from "./store";
import { redoDashboard, reopenDashboard, undoDashboard } from "./DashboardHistory";

export const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
/** The primary modifier's name: ⌘ on a Mac, Ctrl elsewhere. */
export const MOD = MAC ? "⌘" : "Ctrl";
export const ALT = MAC ? "⌥" : "Alt";

export type ShortcutGroup = "Playback" | "Timeline" | "Dashboards" | "Views" | "Windows" | "Video";

export interface Shortcut {
  id: string;
  /** How the keys are shown, e.g. "Ctrl+\\". */
  keys: string;
  label: string;
  group: ShortcutGroup;
  /** Handled here; shortcuts without one are handled where they live (StudioApp, the video pane). */
  match?: (e: KeyboardEvent) => boolean;
  run?: () => void;
}

/** What the shortcuts act on that lives in StudioApp's own state. */
export interface ShortcutHost {
  toggleSignals(): void;
  toggleLibrary(): void;
  toggleHelp(): void;
  openFile(): void;
  addViewMenu(): void;
  popOut(): void;
}

const mod = (e: KeyboardEvent) => (MAC ? e.metaKey : e.ctrlKey);
const plain = (e: KeyboardEvent) => !e.metaKey && !e.ctrlKey && !e.altKey;
/** Text fields keep their own undo and redo. */
const inField = (e: KeyboardEvent) => !!(e.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable=true]");

/** AdvantageScope's Option+letter shortcuts for new tabs; here they add a pane to the dashboard. */
export const NEW_VIEW_KEYS: [string, PaneKind, string][] = [
  ["KeyG", "graph", "G"],
  ["Digit2", "field2d", "2"],
  ["Digit3", "field3d", "3"],
  ["KeyT", "table", "T"],
  ["KeyC", "console", "C"],
  ["KeyS", "stats", "S"],
  ["KeyV", "video", "V"],
  ["KeyO", "cameras", "O"],
  ["KeyJ", "joysticks", "J"],
  ["KeyD", "swerve", "D"],
  ["KeyM", "mechanism", "M"],
  ["KeyP", "points", "P"],
  ["KeyI", "metadata", "I"],
];

function switchDashboard(step: number) {
  const s = useStudio.getState();
  const list = s.workspace.dashboards;
  const at = list.findIndex((d) => d.id === s.workspace.active);
  if (list.length > 1) s.selectDashboard(list[(at + step + list.length) % list.length].id);
}

function moveActiveDashboard(step: number) {
  const s = useStudio.getState();
  const at = s.workspace.dashboards.findIndex((d) => d.id === s.workspace.active);
  if (at >= 0) s.moveDashboard(s.workspace.active, at + step);
}

export function shortcutList(host: ShortcutHost): Shortcut[] {
  const st = () => useStudio.getState();
  return [
    // Handled in StudioApp's key handler; listed here so the help and the palette show them.
    { id: "play", keys: "Space", label: "Play / pause", group: "Playback" },
    { id: "step", keys: "← →", label: "Step one robot cycle (AdvantageKit), else 20 ms", group: "Playback" },
    { id: "skip", keys: "Shift+← →", label: "Back / forward 5 s", group: "Playback" },
    { id: "ends", keys: "Home / End", label: "Start / end of the log", group: "Playback" },
    { id: "speed", keys: "[ ]", label: "Slower / faster playback", group: "Playback" },
    { id: "loop", keys: "R", label: "Loop playback (selection, else visible range)", group: "Playback", match: (e) => plain(e) && e.code === "KeyR", run: () => st().setLoop(!st().loop) },
    {
      id: "live",
      keys: `L or ${MOD}+L`,
      label: "Lock / unlock to live data",
      group: "Playback",
      match: (e) => e.code === "KeyL" && !e.altKey && !e.shiftKey && (plain(e) || mod(e)),
      run: () => {
        const l = st().live;
        if (l) st().followLive(!l.following);
      },
    },
    { id: "bookmark", keys: "B", label: "Bookmark this moment", group: "Timeline" },
    { id: "enabled", keys: `${MOD}+\\`, label: "Zoom to when the robot was enabled", group: "Timeline", match: (e) => mod(e) && (e.code === "Backslash" || e.key === "\\"), run: () => void st().zoomEnabled() },
    { id: "zoomSel", keys: "Z", label: "Zoom to the selection", group: "Timeline", match: (e) => plain(e) && e.code === "KeyZ", run: () => void st().zoomSelection() },
    { id: "zoomAll", keys: "0", label: "Zoom to the whole log", group: "Timeline", match: (e) => plain(e) && e.key === "0", run: () => st().zoomAll() },
    { id: "select", keys: "Shift+drag", label: "Select a span on the timeline (double-click it to zoom)", group: "Timeline" },
    { id: "scroll", keys: "Scroll", label: "Zoom the timeline (sideways: pan)", group: "Timeline" },
    { id: "clear", keys: "Esc", label: "Clear the selection / restore a maximized pane", group: "Timeline" },
    { id: "nextTab", keys: `${MOD}+→`, label: "Next dashboard", group: "Dashboards", match: (e) => mod(e) && !e.shiftKey && e.key === "ArrowRight", run: () => switchDashboard(1) },
    { id: "prevTab", keys: `${MOD}+←`, label: "Previous dashboard", group: "Dashboards", match: (e) => mod(e) && !e.shiftKey && e.key === "ArrowLeft", run: () => switchDashboard(-1) },
    { id: "moveRight", keys: `${MOD}+]`, label: "Move dashboard right", group: "Dashboards", match: (e) => mod(e) && e.code === "BracketRight", run: () => moveActiveDashboard(1) },
    { id: "moveLeft", keys: `${MOD}+[`, label: "Move dashboard left", group: "Dashboards", match: (e) => mod(e) && e.code === "BracketLeft", run: () => moveActiveDashboard(-1) },
    { id: "undo", keys: `${MOD}+Z`, label: "Undo the last change to this dashboard", group: "Dashboards", match: (e) => mod(e) && !e.shiftKey && !e.altKey && e.code === "KeyZ" && !inField(e), run: undoDashboard },
    {
      id: "redo",
      keys: MAC ? `Shift+${MOD}+Z` : `Shift+${MOD}+Z or ${MOD}+Y`,
      label: "Redo the change undone last",
      group: "Dashboards",
      match: (e) => mod(e) && !e.altKey && !inField(e) && ((e.shiftKey && e.code === "KeyZ") || (!MAC && !e.shiftKey && e.code === "KeyY")),
      run: redoDashboard,
    },
    { id: "reopen", keys: `${MOD}+${ALT}+T`, label: "Reopen the dashboard closed last", group: "Dashboards", match: (e) => mod(e) && e.altKey && !e.shiftKey && e.code === "KeyT", run: reopenDashboard },
    { id: "addView", keys: `${MOD}+T`, label: "Add a view…", group: "Views", match: (e) => mod(e) && !e.shiftKey && !e.altKey && e.code === "KeyT", run: host.addViewMenu },
    {
      id: "closePane",
      keys: `${MOD}+W`,
      label: "Close the focused pane",
      group: "Views",
      match: (e) => mod(e) && !e.shiftKey && e.code === "KeyW",
      run: () => {
        const s = st();
        if (s.focused && !activeDashboard(s.workspace).locked) s.removePane(s.focused);
      },
    },
    { id: "maximize", keys: "F", label: "Maximize / restore the focused pane", group: "Views" },
    ...NEW_VIEW_KEYS.map(([code, kind, key]): Shortcut => ({
      id: `new-${kind}`,
      keys: `${ALT}+${key}`,
      label: `Add ${PANE_LABEL[kind].toLowerCase()}`,
      group: "Views",
      match: (e) => e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === code,
      run: () => {
        if (!activeDashboard(st().workspace).locked) st().addPane(kind);
      },
    })),
    { id: "popout", keys: `${MOD}+Shift+T`, label: "Pop the focused pane (or dashboard) out into a window", group: "Windows", match: (e) => mod(e) && e.shiftKey && e.code === "KeyT", run: host.popOut },
    { id: "open", keys: `${MOD}+O`, label: "Open a log file", group: "Windows", match: (e) => mod(e) && !e.shiftKey && e.code === "KeyO", run: host.openFile },
    { id: "signals", keys: `${MOD}+.`, label: "Show / hide the signal sidebar", group: "Windows", match: (e) => mod(e) && e.code === "Period", run: host.toggleSignals },
    { id: "library", keys: `${MOD}+/`, label: "Show / hide the library", group: "Windows", match: (e) => mod(e) && !e.shiftKey && e.code === "Slash", run: host.toggleLibrary },
    { id: "palette", keys: `${MOD}+K`, label: "Search commands, views and signals", group: "Windows" },
    { id: "help", keys: "?", label: "Keyboard shortcuts", group: "Windows", match: (e) => !e.ctrlKey && !e.metaKey && e.key === "?", run: host.toggleHelp },
    // Handled by a video pane that is focused and not locked to the log.
    { id: "v-play", keys: "/", label: "Play / pause the video", group: "Video" },
    { id: "v-frame", keys: "← →", label: "Previous / next frame", group: "Video" },
    { id: "v-skip", keys: ", .", label: "Back / forward 5 s", group: "Video" },
    { id: "v-lock", keys: "↑ ↓", label: "Lock / unlock the video to the log", group: "Video" },
  ];
}

/** Runs the shortcuts this table handles. Typing in a field only lets modifier shortcuts through. */
export function useShortcuts(host: ShortcutHost, paused: boolean) {
  useEffect(() => {
    const list = shortcutList(host).filter((x) => x.match && x.run);
    const key = (e: KeyboardEvent) => {
      if (paused || e.defaultPrevented) return;
      const typing = (e.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable=true]");
      if (typing && !(e.ctrlKey || e.metaKey)) return;
      const hit = list.find((x) => x.match!(e));
      if (!hit) return;
      e.preventDefault();
      hit.run!();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [host, paused]);
}

/** Every shortcut that does something on its own is also a palette command (with its keys shown), so it can be
 * found by searching and run by agents. */
export function useShortcutCommands(host: ShortcutHost) {
  useEffect(
    () =>
      registerCommands(
        shortcutList(host)
          .filter((x) => x.run && !x.id.startsWith("new-"))
          .map((x) => ({ name: `studio.shortcut.${x.id}`, description: `${x.label} (keyboard: ${x.keys}).`, palette: x.label, keys: x.keys, run: () => x.run!() })),
      ),
    [host],
  );
}
