/** Agent commands for the timeline, windows, dashboard order and video panes: what a person does there with
 * the mouse and keyboard (Timeline.tsx, shortcuts.ts, popout.ts, views/VideoView.tsx). */
import type { Command } from "../control/registry";
import { activeDashboard, PANE_LABEL } from "./core/layout.ts";
import { matchPeriods } from "./core/match.ts";
import { useStudio } from "./store";
import { openPopouts, popOut } from "./popout";
import { videoControllers } from "./video/controllers";
import { usePrefs } from "./prefs";
import { shortcutList, type ShortcutHost } from "./shortcuts";
import { setSignalOptions } from "./signalOptions";

const st = () => useStudio.getState();
const relRange = () => {
  const s = st();
  const start = s.log?.start ?? 0;
  return [s.range[0] - start, s.range[1] - start].map((x) => Math.round(x * 1000) / 1000);
};

/** The video pane an agent means: the one named, else the focused one, else the only one on screen. */
function videoPane(id: unknown) {
  if (typeof id === "string" && id) {
    const c = videoControllers.get(id);
    if (!c) throw new Error(`No video pane "${id}" on screen. Video panes: ${[...videoControllers.keys()].join(", ") || "none"}.`);
    return c;
  }
  const focused = st().focused;
  if (focused && videoControllers.has(focused)) return videoControllers.get(focused)!;
  if (videoControllers.size === 1) return [...videoControllers.values()][0];
  throw new Error(videoControllers.size ? `Say which video pane: ${[...videoControllers.keys()].join(", ")}.` : "No video pane is on screen. Add one with studio.add_pane kind video.");
}

/** Shortcut descriptions only (what each does lives in StudioApp). */
const listOnly: ShortcutHost = { toggleSignals() {}, toggleLibrary() {}, toggleHelp() {}, openFile() {}, addViewMenu() {}, popOut() {} };

export function viewCommands(): Command[] {
  return [
    {
      name: "studio.zoom_enabled",
      description: "Zooms the timeline to when the robot was enabled, from the first enable to the last disable (Ctrl+\\ in AdvantageScope).",
      run: () => {
        if (!st().log) throw new Error("No log is open.");
        if (!st().zoomEnabled()) throw new Error("The log has no enabled periods (no DS:enabled or /DriverStation/Enabled).");
        return { visibleRange: relRange(), periods: matchPeriods(st().log!).length };
      },
    },
    {
      name: "studio.zoom_selection",
      description: "Zooms the timeline to the selected time range (studio.select makes one).",
      run: () => {
        if (!st().zoomSelection()) throw new Error("Nothing is selected. Select a range first (studio.select, or Shift+drag on the timeline).");
        return { visibleRange: relRange() };
      },
    },
    {
      name: "studio.zoom_at",
      description: "Zooms the timeline in or out around a time, as the scroll wheel does over the timeline. factor < 1 zooms in.",
      params: { time: { type: "number", description: "Seconds from log start (default: the cursor)" }, factor: { type: "number", description: "New span / old span, 0.05–10", required: true } },
      run: (a) => {
        const s = st();
        if (!s.log) throw new Error("No log is open.");
        s.zoomAround(typeof a.time === "number" ? s.log.start + a.time : s.time, Number(a.factor));
        return { visibleRange: relRange() };
      },
    },
    {
      name: "studio.loop",
      description: "Turns playback looping on or off: playback wraps to the start of the selection (or the visible range) at its end.",
      params: { on: { type: "boolean", description: "Loop (default: toggle)" } },
      run: (a) => {
        st().setLoop(typeof a.on === "boolean" ? a.on : !st().loop);
        return { loop: st().loop };
      },
    },
    {
      name: "studio.move_dashboard",
      description: "Moves a dashboard tab to a position (0 = first), as dragging its tab does.",
      params: { id: { type: "string", description: "Dashboard id or name (default: the active one)" }, index: { type: "number", description: "New position, 0-based", required: true } },
      run: (a) => {
        const w = st().workspace;
        const key = String(a.id ?? w.active);
        const d = w.dashboards.find((x) => x.id === key || x.name === key);
        if (!d) throw new Error(`No dashboard "${key}".`);
        st().moveDashboard(d.id, Math.max(0, Math.min(w.dashboards.length - 1, Math.round(Number(a.index)))));
        return st().workspace.dashboards.map((x) => x.name);
      },
    },
    {
      name: "studio.popout",
      description: "Pops a pane (or a whole dashboard) out into its own window that follows the main window's cursor and playback. Without arguments lists the open pop-outs.",
      params: { pane: { type: "string", description: "Pane id" }, dashboard: { type: "string", description: "Dashboard id or name (default: the active one, or the pane's)" } },
      run: async (a) => {
        const w = st().workspace;
        if (a.pane === undefined && a.dashboard === undefined) return { open: openPopouts() };
        const pane = a.pane === undefined ? undefined : String(a.pane);
        const dash = pane ? w.dashboards.find((d) => d.panes[pane]) : a.dashboard ? w.dashboards.find((d) => d.id === a.dashboard || d.name === a.dashboard) : activeDashboard(w);
        if (!dash) throw new Error(pane ? `No pane "${pane}".` : `No dashboard "${String(a.dashboard)}".`);
        const p = pane ? dash.panes[pane] : undefined;
        const id = await popOut(dash.id, pane, p ? (p.title ?? PANE_LABEL[p.kind]) : dash.name);
        return { window: id };
      },
    },
    {
      name: "studio.shortcuts",
      description: "Studio's keyboard shortcuts (AdvantageScope's), as the shortcuts help (?) lists them.",
      run: () => shortcutList(listOnly).map((s) => ({ keys: s.keys, does: s.label, group: s.group })),
    },
    {
      name: "studio.signal_options",
      description:
        "Sets a view's own settings for one signal in a pane (AdvantageScope's source options). Swerve: arrangement (0,1,2,3 | 1,0,3,2 | 0,1,3,2 | 0,3,1,2 | 3,0,2,1 | 1,0,2,3: which source module is drawn at FL, FR, BL, BR). Points: shape plus|cross|circle, size small|medium|large, groupSize (0–9: colors every n points alike), component x|y (a number array holding one coordinate; an x signal pairs with the next y signal). 3D field: model (a robot or ghost's own robot model: an AdvantageScope robot asset name, or box; empty uses the pane's), gamePiece (a game piece source's piece: one of the field model's game pieces by name, e.g. Coral or Algae in 2025). An empty value removes a setting.",
      params: { pane: { type: "string", description: "Pane id", required: true }, signal: { type: "string", description: "Signal id in the pane (a unique part is enough)", required: true }, options: { type: "object", description: "Settings to merge", required: true } },
      run: (a) => {
        const pane = activeDashboard(st().workspace).panes[String(a.pane)] ?? st().workspace.dashboards.map((d) => d.panes[String(a.pane)]).find(Boolean);
        if (!pane) throw new Error(`No pane "${String(a.pane)}".`);
        const want = String(a.signal);
        const sig = pane.signals.find((x) => x.id === want) ?? pane.signals.find((x) => x.id.includes(want));
        if (!sig) throw new Error(`The pane has no signal "${want}". It shows: ${pane.signals.map((x) => x.id).join(", ")}.`);
        setSignalOptions(pane.id, sig.id, a.options as Record<string, string | number>);
        return useStudio.getState().workspace.dashboards.flatMap((d) => (d.panes[pane.id] ? d.panes[pane.id].signals : [])).find((x) => x.id === sig.id);
      },
    },
    {
      name: "studio.set_tba_key",
      description: "Saves The Blue Alliance API key (from thebluealliance.com/account) that video panes use to find match videos. Empty removes it.",
      params: { key: { type: "string", description: "TBA read API key", required: true } },
      run: (a) => {
        usePrefs.getState().set({ tbaKey: String(a.key ?? "") });
        return { saved: !!usePrefs.getState().tbaKey };
      },
    },
    {
      name: "studio.video",
      description:
        "Drives a video pane like a person: status; open_youtube (url); open_tba (this log's match on The Blue Alliance; several videos → returns titles, then choose with index); auto_sync (line up from the score overlay's match timer, then lock); lock / unlock (locked: the video follows the log cursor; locking takes the frame on screen as the cursor's moment); play / pause, step (frames), skip (seconds) and seek (video seconds) while unlocked; offset (video time at the log's start, s). Downloads need the desktop app.",
      params: {
        action: { type: "string", description: "What to do", required: true, enum: ["status", "open_youtube", "open_tba", "choose", "auto_sync", "lock", "unlock", "play", "pause", "step", "skip", "seek", "offset"] },
        pane: { type: "string", description: "Video pane id (default: the focused or only one)" },
        url: { type: "string", description: "YouTube link (open_youtube)" },
        index: { type: "number", description: "Which TBA video (choose), 0-based" },
        value: { type: "number", description: "Frames (step), seconds (skip, seek, offset)" },
      },
      run: async (a) => {
        const c = videoPane(a.pane);
        const unlocked = () => {
          if (c.status().locked) throw new Error("The video is locked to the log; unlock it first (action unlock), or move the log's cursor with studio.seek.");
        };
        switch (a.action) {
          case "status":
            return c.status();
          case "open_youtube":
            if (typeof a.url !== "string") throw new Error("Give the YouTube link as url.");
            await c.openYouTube(a.url);
            break;
          case "open_tba": {
            const titles = await c.openTba();
            if (titles.length > 1) return { choose: titles.map((title, index) => ({ index, title })) };
            break;
          }
          case "choose":
            await c.chooseTba(Number(a.index ?? 0));
            break;
          case "auto_sync":
            return { result: await c.autoSync(), ...c.status() };
          case "lock":
          case "unlock":
            c.setLocked(a.action === "lock");
            break;
          case "play":
          case "pause":
            unlocked();
            c.play(a.action === "play");
            break;
          case "step":
            unlocked();
            c.step(Math.round(Number(a.value ?? 1)));
            break;
          case "skip":
            unlocked();
            c.skip(Number(a.value ?? 5));
            break;
          case "seek":
            unlocked();
            c.seek(Number(a.value ?? 0));
            break;
          case "offset":
            c.setOffset(Number(a.value ?? 0));
            break;
          default:
            throw new Error(`Unknown action "${String(a.action)}".`);
        }
        return c.status();
      },
    },
  ];
}
