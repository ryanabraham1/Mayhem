import { useRef, useState } from "react";
import { FolderOpen, Plus } from "lucide-react";
import { useStudio } from "./store";
import { addFiles } from "./actions";
import { LOG_FILE_ACCEPT } from "./core/convert.ts";
import { openExportDialog } from "./ExportDialog";
import type { StudioHost } from "./commands";
import "./studio-io.css";

const offsetText = (s: number) => `${s >= 0 ? "+" : "−"}${Math.abs(s).toFixed(2)} s`;

/** Adds a library log to the open log (AdvantageScope's Add New Log). */
export async function addLibraryLog(host: StudioHost, id: string) {
  if (!host.readLibraryLog) throw new Error("This Studio has no log library.");
  const file = await host.readLibraryLog(id).catch((e) => {
    // Reading can fail before the store sees the bytes (a missing file).
    useStudio.setState({ error: e instanceof Error ? e.message : String(e) });
    throw e;
  });
  return useStudio.getState().addLogs([[file]]);
}

/** Under the open log: the logs merged into it, and buttons to open a file, add another log, and export. */
/** "Add log…": another log merged into the open one, lined up in time, to compare (AdvantageScope's Add New Log). */
export function AddLogButton({ compact }: { compact?: boolean }) {
  const log = useStudio((s) => s.log);
  const live = useStudio((s) => s.live);
  const status = useStudio((s) => s.status);
  const input = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState(false);
  if (!log || live) return null;
  return (
    <>
      <input
        ref={input}
        type="file"
        accept={LOG_FILE_ACCEPT}
        multiple
        hidden
        aria-label="Add log file to compare"
        onChange={async (e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (!files.length) return;
          setAdding(true);
          try {
            await addFiles(files);
          } catch {
            /* shown in the error banner */
          } finally {
            setAdding(false);
          }
        }}
      />
      <button className="st-btn st-btn-sm" disabled={adding || status === "loading"} onClick={() => input.current?.click()} title="Open another log beside this one to compare, lined up in time (its fields go under /Log1, /Log2…)">
        <Plus size={12} /> {adding ? "Adding…" : compact ? "Add log" : "Add log…"}
      </button>
    </>
  );
}

export function OpenLogTools({ openFilePicker }: { openFilePicker: () => void }) {
  const log = useStudio((s) => s.log);
  const live = useStudio((s) => s.live);
  const status = useStudio((s) => s.status);
  const input = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState(false);
  const sources = log?.merge?.sources;
  return (
    <>
      {sources && (
        <ul className="st-sources" aria-label="Merged logs">
          {sources.map((s) => (
            <li key={s.prefix || "own"} title={s.prefix ? `Fields under ${s.prefix}/…, shifted ${offsetText(s.offset)} to line up` : "Fields under their own names"}>
              <code>{s.prefix ? s.prefix.slice(1) : "Log0"}</code>
              <span>{s.name}</span>
              {s.prefix && <em>{offsetText(s.offset)}</em>}
            </li>
          ))}
        </ul>
      )}
      <input
        ref={input}
        type="file"
        accept={LOG_FILE_ACCEPT}
        multiple
        hidden
        aria-label="Add log file"
        onChange={async (e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (!files.length) return;
          setAdding(true);
          try {
            await addFiles(files);
          } catch {
            /* shown in the error banner */
          } finally {
            setAdding(false);
          }
        }}
      />
      <div className="st-lib-buttons">
        <button className="st-btn st-btn-sm" onClick={openFilePicker}>
          <FolderOpen size={14} /> Open file…
        </button>
        {log && !live && (
          <button className="st-btn st-btn-sm" disabled={adding || status === "loading"} onClick={() => input.current?.click()} title="Add another log to this one, lined up in time (its fields go under /Log1, /Log2…)">
            <Plus size={14} /> {adding ? "Adding…" : "Add log…"}
          </button>
        )}
      </div>
      {log && (
        <button type="button" className="st-link-btn st-lib-link" onClick={openExportDialog} title="Save this log, or part of it, as CSV, WPILOG or MCAP">
          Export log…
        </button>
      )}
    </>
  );
}
