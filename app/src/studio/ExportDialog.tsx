import { useEffect, useMemo, useRef, useState } from "react";
import { Download, X } from "lucide-react";
import { create } from "zustand";
import { exportInWorker, useStudio } from "./store";
import { DEFAULT_EXPORT, exportFields, FORMAT_EXT, type ExportFormat, type ExportOptions, type SamplingMode } from "./core/export.ts";
import { formatLogTime } from "./prefs";
import { saveFile } from "./saveFile";
import { Seg } from "./Seg";
import "./studio-io.css";

export type RangeChoice = "full" | "visible" | "selection";

/** Whether the export dialog is open (File > Export Data… in AdvantageScope). */
export const useExportDialog = create<{ open: boolean }>(() => ({ open: false }));
export const openExportDialog = () => useExportDialog.setState({ open: true });

const OPTIONS_KEY = "mayhem.studio.export.v1";
type Saved = Omit<ExportOptions, "range"> & { rangeChoice: RangeChoice };
function loadSaved(): Saved {
  try {
    const raw = JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? "{}") as Partial<Saved>;
    return {
      format: (["csv-table", "csv-list", "wpilog", "mcap"] as const).includes(raw.format as ExportFormat) ? (raw.format as ExportFormat) : DEFAULT_EXPORT.format,
      sampling: (["changes", "fixed", "akit"] as const).includes(raw.sampling as SamplingMode) ? (raw.sampling as SamplingMode) : DEFAULT_EXPORT.sampling,
      periodMs: typeof raw.periodMs === "number" && raw.periodMs > 0 ? raw.periodMs : DEFAULT_EXPORT.periodMs,
      prefixes: typeof raw.prefixes === "string" ? raw.prefixes : "",
      includeGenerated: raw.includeGenerated !== false,
      rangeChoice: raw.rangeChoice === "visible" || raw.rangeChoice === "selection" ? raw.rangeChoice : "full",
    };
  } catch {
    return { ...DEFAULT_EXPORT, rangeChoice: "full" };
  }
}

/** The span a range choice means right now, on the log's own clock. */
export function rangeFor(choice: RangeChoice): [number, number] | undefined {
  const s = useStudio.getState();
  if (!s.log) return undefined;
  const clip = (a: number, b: number): [number, number] => [Math.max(s.log!.start, a), Math.min(s.log!.end, b)];
  if (choice === "visible") return clip(s.range[0], s.range[1]);
  if (choice === "selection" && s.selection) return clip(s.selection[0], s.selection[1]);
  return undefined;
}

/** A file name for an export of the open log. */
export function exportName(format: ExportFormat) {
  const log = useStudio.getState().log;
  const base = (log?.merge?.sources[0]?.name ?? log?.name ?? "studio").replace(/\.(wpilog|gz|csv|rlog|revlog|dslog|dsevents|hoot|mcap)$/gi, "").replace(/[\\/:*?"<>|]+/g, "_") || "studio";
  return `${base}${log?.merge ? "_merged" : ""}${format === "csv-list" ? "_list" : ""}.${FORMAT_EXT[format]}`;
}

/** Runs an export off the main thread and saves it (save dialog on the desktop, download in the browser). */
export async function runExport(options: ExportOptions, name = exportName(options.format)) {
  const log = useStudio.getState().log;
  if (!log) throw new Error("Open a log or connect to a robot first.");
  const result = await exportInWorker(log, options);
  const where = await saveFile(name, result);
  return { where, bytes: typeof result === "string" ? new TextEncoder().encode(result).length : result.length };
}

export function ExportDialog() {
  const open = useExportDialog((s) => s.open);
  const log = useStudio((s) => s.log);
  const selection = useStudio((s) => s.selection);
  // Read so the summary follows the graphs while "Visible in graphs" is chosen.
  useStudio((s) => s.range);
  const [opts, setOpts] = useState<Saved>(loadSaved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const first = useRef<HTMLDivElement>(null);
  const close = () => useExportDialog.setState({ open: false });
  const update = (p: Partial<Saved>) =>
    setOpts((o) => {
      const next = { ...o, ...p };
      try {
        localStorage.setItem(OPTIONS_KEY, JSON.stringify(next));
      } catch {
        /* storage blocked */
      }
      return next;
    });

  useEffect(() => {
    if (!open) return;
    setError(null);
    setDone(null);
    requestAnimationFrame(() => first.current?.querySelector<HTMLInputElement>("input:checked")?.focus());
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [open]);

  // A selection made and cleared while the dialog is closed: fall back to the whole log.
  const rangeChoice: RangeChoice = opts.rangeChoice === "selection" && !selection ? "full" : opts.rangeChoice;
  const { prefixes, includeGenerated } = opts;
  const fields = useMemo(() => (open && log ? exportFields(log, { prefixes, includeGenerated }) : []), [open, log, prefixes, includeGenerated]);
  if (!open) return null;
  const span = log ? (rangeFor(rangeChoice) ?? [log.start, log.end]) : null;
  const wpilogLike = opts.format === "wpilog" || opts.format === "mcap";
  const submit = async () => {
    if (!log || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { rangeChoice: _r, ...rest } = opts;
      void _r;
      const r = await runExport({ ...rest, ...(rangeChoice !== "full" ? { range: rangeFor(rangeChoice) } : {}) });
      if (r.where) {
        setDone(`Saved ${r.where} (${r.bytes < 1e6 ? `${(r.bytes / 1e3).toFixed(1)} kB` : `${(r.bytes / 1e6).toFixed(1)} MB`})`);
        setTimeout(close, 900);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="st-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && close()}>
      <div className="st-modal" role="dialog" aria-modal="true" aria-label="Export data" ref={first}>
        <div className="st-modal-head">
          <h2>Export data</h2>
          <button className="st-icon-btn" aria-label="Close" onClick={close}>
            <X size={15} />
          </button>
        </div>
        <form
          className="st-modal-body"
          id="st-export-form"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <fieldset className="st-field">
            <legend>Format</legend>
            <Seg
              name="Format"
              value={opts.format}
              onChange={(format) => update({ format })}
              options={[
                { value: "csv-table", label: "CSV (table)", title: "One row per time, one column per field" },
                { value: "csv-list", label: "CSV (list)", title: "One row per value: timestamp, key, value" },
                { value: "wpilog", label: "WPILOG", title: "Opens again in Studio, AdvantageScope and WPILib tools" },
                { value: "mcap", label: "MCAP", title: "For Foxglove" },
              ]}
            />
          </fieldset>
          <fieldset className="st-field">
            <legend>Timestamps</legend>
            <Seg
              name="Timestamps"
              value={opts.sampling}
              onChange={(sampling) => update({ sampling })}
              options={[
                { value: "changes", label: "All changes" },
                { value: "fixed", label: "Fixed period" },
                { value: "akit", label: "AdvantageKit cycles" },
              ]}
            />
            {opts.sampling === "fixed" && (
              <label className="st-field-row">
                <span className="st-field-hint">Every</span>
                <input className="st-text-input is-narrow" type="number" min={1} step={1} value={opts.periodMs} aria-label="Period (ms)" onChange={(e) => update({ periodMs: Math.max(1, Number(e.target.value) || 20) })} />
                <span className="st-field-hint">ms, usually the robot's loop period</span>
              </label>
            )}
            <p className="st-field-hint">
              {opts.sampling === "changes"
                ? "A row each time a field changes: the smallest file."
                : opts.sampling === "fixed"
                  ? "A row at every period, with every field's value then, changed or not."
                  : "A row per AdvantageKit loop cycle, with every field's value then (exports for SysId with nothing lost)."}
            </p>
          </fieldset>
          <fieldset className="st-field">
            <legend>Time range</legend>
            <Seg
              name="Time range"
              value={rangeChoice}
              onChange={(rangeChoice) => update({ rangeChoice })}
              options={[
                { value: "full", label: "Whole log" },
                { value: "visible", label: "Visible in graphs" },
                { value: "selection", label: "Selection", disabled: !selection, title: selection ? undefined : "Drag across a graph to select a span" },
              ]}
            />
          </fieldset>
          <fieldset className="st-field">
            <legend>Fields</legend>
            <input className="st-text-input" value={opts.prefixes} onChange={(e) => update({ prefixes: e.target.value })} placeholder="All fields, or prefixes: Drive, DS:enabled" aria-label="Prefixes" spellCheck={false} />
            <Seg
              name="Field set"
              small
              value={opts.includeGenerated ? "generated" : "original"}
              onChange={(v) => update({ includeGenerated: v === "generated" })}
              options={[
                { value: "generated", label: "Include generated", title: "Also struct fields and array elements, for apps that can't read structs" },
                { value: "original", label: "Original only", title: "Only fields as logged (best for Studio and AdvantageScope)" },
              ]}
            />
            <p className="st-field-hint">
              Prefixes match whole parts of a name: <code>Drive</code> takes /Drive/…, <code>DS:enabled</code> just that field.{wpilogLike ? " Struct schemas always come along." : ""}
            </p>
          </fieldset>
          {error && (
            <p className="st-error" role="alert">
              {error}
            </p>
          )}
          {done && (
            <p className="st-field-hint" role="status">
              {done}
            </p>
          )}
        </form>
        <div className="st-modal-foot">
          <span className="st-modal-summary" aria-label="Export summary">
            {fields.length.toLocaleString()} field{fields.length === 1 ? "" : "s"}
            {span && log ? ` · ${formatLogTime(span[0], log, 1)} – ${formatLogTime(span[1], log, 1)}` : ""}
          </span>
          <button className="st-btn st-btn-sm" type="button" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button className="st-btn st-btn-sm st-btn-primary" type="submit" form="st-export-form" disabled={busy || !log || !fields.length}>
            {busy ? <span className="st-spinner" /> : <Download size={13} />} {busy ? "Exporting…" : "Export"}
          </button>
        </div>
      </div>
    </div>
  );
}
