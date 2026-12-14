/** Agent commands for adding logs, exporting, preferences, live options and tuning (see commands.ts). */
import type { Command } from "../control/registry";
import type { StudioHost } from "./commands";
import { useStudio, exportInWorker } from "./store";
import { addUrl } from "./actions";
import { addLibraryLog } from "./LogTools";
import { DEFAULT_EXPORT, type ExportFormat, type ExportOptions, type SamplingMode } from "./core/export.ts";
import { exportName, openExportDialog, rangeFor, runExport, type RangeChoice } from "./ExportDialog";
import { COORDINATE_CHOICES, DISCARD_CHOICES, RENDER_CHOICES, usePrefs, type LiveMode, type TimestampMode } from "./prefs";
import { latestValue, sendTuned, tunable, tunedText, tuner, useTuning } from "./EntryExtras";
import { setTimestampMode } from "./TimeReadout";

const sourcesInfo = () => {
  const log = useStudio.getState().log;
  return log?.merge ? log.merge.sources.map((s) => ({ name: s.name, prefix: s.prefix || "(own names)", offsetSeconds: Math.round(s.offset * 1000) / 1000 })) : null;
};

const toBase64 = (bytes: Uint8Array) => {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};

export function moreStudioCommands(host: StudioHost): Command[] {
  const st = () => useStudio.getState();
  return [
    {
      name: "studio.add_log",
      description:
        "Adds logs to the open one, as AdvantageScope's Add New Log does: each added log's fields go under /Log1, /Log2… and its timestamps are shifted to line up its enabled periods with the open log's (else its start with the open log's start). Give url, path (desktop app) or libraryId. With no log open, the first log opens and the rest are added. Not while live.",
      params: {
        url: { type: "string", description: "Log URL" },
        path: { type: "string", description: "File on this computer (desktop app); a .dslog brings its .dsevents" },
        libraryId: { type: "string", description: "Library log id (studio.library)" },
      },
      run: async (a) => {
        if (typeof a.libraryId === "string") await addLibraryLog(host, a.libraryId);
        else if (typeof a.path === "string") {
          if (!host.readPath) throw new Error("Adding files by path needs the desktop app. Use url or libraryId.");
          await st().addLogs([await host.readPath(a.path)]);
        } else if (typeof a.url === "string") await addUrl(a.url);
        else throw new Error("Give url, path or libraryId.");
        const log = st().log!;
        return { log: log.name, signals: log.entries.length, merged: sourcesInfo() };
      },
    },
    {
      name: "studio.merged_logs",
      description: "The logs merged into the open one (studio.add_log): each one's name, field prefix and the seconds it was shifted to line up. null when one log is open.",
      run: () => sourcesInfo(),
    },
    {
      name: "studio.export",
      description:
        "Exports the open log (or live session), as AdvantageScope's Export Data does. format: csv-table (row per time), csv-list (timestamp,key,value), wpilog, mcap (Foxglove). sampling: changes (default), fixed (every periodMs), akit (AdvantageKit loop cycles). prefixes: comma-separated, matched part by part (\"Drive,DS:enabled\"). includeGenerated: also struct fields and array elements (default true). range: full (default), visible, selection, or from/to seconds from log start. save: true saves it (save dialog on the desktop, a download in the browser); otherwise CSV comes back as text (up to maxChars) and binary formats as base64 (up to 4 MB).",
      params: {
        format: { type: "string", description: "File format", enum: ["csv-table", "csv-list", "wpilog", "mcap"] },
        sampling: { type: "string", description: "Rows/records at", enum: ["changes", "fixed", "akit"] },
        periodMs: { type: "number", description: "Fixed period, ms (default 20)" },
        prefixes: { type: "string", description: "Comma-separated prefixes (blank: all)" },
        includeGenerated: { type: "boolean", description: "Include struct fields and array elements" },
        range: { type: "string", description: "Time range", enum: ["full", "visible", "selection"] },
        from: { type: "number", description: "Range start, seconds from log start" },
        to: { type: "number", description: "Range end, seconds from log start" },
        save: { type: "boolean", description: "Save or download the file instead of returning it" },
        maxChars: { type: "number", description: "CSV text returned, at most (default 200000)" },
      },
      run: async (a) => {
        const log = st().log;
        if (!log) throw new Error("No log is open in Studio. Open one with studio.open_log.");
        const options: ExportOptions = {
          format: (a.format as ExportFormat) ?? DEFAULT_EXPORT.format,
          sampling: (a.sampling as SamplingMode) ?? "changes",
          periodMs: typeof a.periodMs === "number" ? a.periodMs : 20,
          prefixes: typeof a.prefixes === "string" ? a.prefixes : "",
          includeGenerated: a.includeGenerated !== false,
        };
        if (typeof a.from === "number" && typeof a.to === "number") options.range = [log.start + a.from, log.start + a.to];
        else if (a.range === "selection" && !st().selection) throw new Error("Nothing is selected. Select a span with studio.select, or use range full/visible.");
        else if (a.range) options.range = rangeFor(a.range as RangeChoice);
        const name = exportName(options.format);
        if (a.save) return { name, ...(await runExport(options, name)) };
        const result = await exportInWorker(log, options);
        if (typeof result === "string") {
          const max = Number(a.maxChars ?? 200_000);
          return { name, chars: result.length, ...(result.length > max ? { truncated: true } : {}), text: result.slice(0, max) };
        }
        if (result.length > 4 * 1024 * 1024) return { name, bytes: result.length, note: "Too large to return; export with save: true." };
        return { name, bytes: result.length, base64: toBase64(result) };
      },
    },
    { name: "studio.export_dialog", description: "Opens the Export data dialog for the person.", palette: "Export data…", run: () => openExportDialog() },
    {
      name: "studio.preferences",
      description:
        "Reads or sets Studio preferences. timestamps: zero (seconds from the start of the data; default) or original (the log's own clock). liveMode: logging (record every topic, default) or lowBandwidth (only fields shown in a view or the sidebar's tuning, as AdvantageScope's default). discardMinutes: minutes of live data kept (number, or null to keep all; default 20). coordinateSystem: how every 2D and 3D field reads poses (automatic, wall-blue, wall-alliance, center-red, center-rotated; AdvantageScope's preference). render3d: the 3D field's rendering (cinematic, standard, low-power); render3dBattery: the same on battery (\"\" for the same as plugged in). antialias: 3D antialiasing.",
      params: {
        timestamps: { type: "string", description: "Timestamp display", enum: ["zero", "original"] },
        liveMode: { type: "string", description: "Live subscription", enum: ["logging", "lowBandwidth"] },
        discardMinutes: { type: "number", description: "Minutes of live data kept; omit with keepAll" },
        keepAll: { type: "boolean", description: "Keep all live data (no discarding)" },
        coordinateSystem: { type: "string", description: "Field coordinate system", enum: COORDINATE_CHOICES.map((c) => c.id) },
        render3d: { type: "string", description: "3D rendering mode", enum: RENDER_CHOICES.map((c) => c.id) },
        render3dBattery: { type: "string", description: "3D rendering mode on battery", enum: ["", ...RENDER_CHOICES.map((c) => c.id)] },
        antialias: { type: "boolean", description: "3D antialiasing" },
      },
      run: (a) => {
        const p = usePrefs.getState();
        const next: Partial<typeof p> = {};
        if (a.timestamps === "zero" || a.timestamps === "original") next.timestamps = a.timestamps as TimestampMode;
        if (a.liveMode === "logging" || a.liveMode === "lowBandwidth") next.liveMode = a.liveMode as LiveMode;
        if (a.keepAll === true) next.discardMinutes = null;
        else if (typeof a.discardMinutes === "number" && a.discardMinutes > 0) next.discardMinutes = a.discardMinutes;
        const coordinate = COORDINATE_CHOICES.find((c) => c.id === a.coordinateSystem);
        if (coordinate) next.coordinateSystem = coordinate.id;
        const render = RENDER_CHOICES.find((c) => c.id === a.render3d);
        if (render) next.render3d = render.id;
        if (a.render3dBattery === "") next.render3dBattery = "";
        else {
          const battery = RENDER_CHOICES.find((c) => c.id === a.render3dBattery);
          if (battery) next.render3dBattery = battery.id;
        }
        if (typeof a.antialias === "boolean") next.antialias = a.antialias;
        if (next.timestamps) setTimestampMode(next.timestamps);
        delete next.timestamps;
        if (Object.keys(next).length) p.set(next);
        const { timestamps, liveMode, discardMinutes, coordinateSystem, render3d, render3dBattery, antialias } = usePrefs.getState();
        return { timestamps, liveMode, discardMinutes, discardChoices: DISCARD_CHOICES, coordinateSystem, render3d, render3dBattery, antialias };
      },
    },
    {
      name: "studio.switch_timestamps",
      description: "Switches how times are shown: from zero (the start of the data) or the log's original timestamps.",
      palette: "Switch timestamps (from zero / original)",
      run: () => {
        setTimestampMode(usePrefs.getState().timestamps === "zero" ? "original" : "zero");
        return { timestamps: usePrefs.getState().timestamps };
      },
    },
    {
      name: "studio.tuning",
      description:
        "Tuning mode (live NetworkTables only): the signal sidebar shows inputs that send values to the robot. on: true/false (omit to toggle). Returns whether it's on, whether tuning is possible now, and the values being sent.",
      palette: "Toggle tuning mode",
      params: { on: { type: "boolean", description: "Turn tuning mode on or off" } },
      run: (a) => {
        const t = useTuning.getState();
        t.setOn(typeof a.on === "boolean" ? a.on : !t.on);
        const r = tuner();
        return { on: useTuning.getState().on, available: !!r && st().live?.state === "connected", tuned: r ? Object.fromEntries(r.tuned()) : {} };
      },
    },
    {
      name: "studio.tune",
      description:
        "WRITES TO THE ROBOT: sends a value for a NetworkTables topic (a number, boolean or string signal that isn't one of AdvantageKit's /AdvantageKit outputs), as AdvantageScope's tuning does. It is published until studio.tune with clear: true, or disconnecting. signal: a signal id or name from studio.signals.",
      params: {
        signal: { type: "string", description: "Signal id or topic name", required: true },
        value: { type: "string", description: "The value as text: \"0.75\", \"true\"/\"false\", or any text for a string topic" },
        clear: { type: "boolean", description: "Stop sending this value (the robot goes back to its own)" },
      },
      run: (a) => {
        const log = st().log;
        if (!tuner() || !log) throw new Error("Tuning needs a live NetworkTables connection (studio.connect).");
        const id = String(a.signal ?? "");
        const key = log.entry(id)?.key ?? id;
        const t = tunable(log, key);
        if (!t) throw new Error(`${id} can't be tuned: only numbers, booleans and strings outside /AdvantageKit (and not marked "mutable": false) can be.`);
        let value: number | boolean | string | null = null;
        if (a.clear !== true) {
          const raw = a.value;
          if (raw === undefined) throw new Error("Give a value, or clear: true.");
          if (t.ntType === "boolean") value = raw === true || raw === "true" || raw === 1 || raw === "1";
          else if (t.ntType === "string") value = String(raw);
          else {
            value = Number(raw);
            if (!Number.isFinite(value)) throw new Error(`${String(raw)} isn't a number.`);
          }
        }
        const error = sendTuned(t.name, t.ntType, value);
        if (error) throw new Error(error);
        return { signal: t.name, type: t.ntType, sent: value, robotValue: latestValue(log, key) ?? null };
      },
    },
    {
      name: "studio.tuned_values",
      description: "The values Studio is sending to the robot (tuning), as name → value, plus the text 'Copy tuned values' puts on the clipboard.",
      palette: "Copy tuned values",
      run: () => {
        const text = tunedText();
        if (text) void navigator.clipboard?.writeText(text).catch(() => {});
        return { values: Object.fromEntries(tuner()?.tuned() ?? []), text };
      },
    },
  ];
}
