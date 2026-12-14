/**
 * Folders in the Team cloud list: folder headers (open and close, take dropped recordings, rename and
 * delete from their menu) and the dialog that moves recordings and renames or deletes folders.
 *
 * The team site's Logs page (3256tools/components/robot-logs/folders.tsx) behaves the same; change
 * both together.
 */
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Folder, MoreHorizontal, X } from "lucide-react";
import { openContextMenu } from "../ContextMenu";
import { LOG_DRAG_TYPE, MAX_FOLDER_LENGTH, normalizeFolder, renameProblem } from "../logFolders";
import { Button, IconButton } from "../ui";

const COLLAPSED_KEY = "mayhem.team-cloud.collapsed-folders.v1";

/** Which folders are closed ("" is the unfiled group), kept across restarts. */
export function useCollapsedFolders() {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]");
      return new Set(Array.isArray(saved) ? saved.filter((v) => typeof v === "string") : []);
    } catch {
      return new Set();
    }
  });
  const save = (next: Set<string>) => {
    setCollapsed(next);
    try {
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
    } catch {
      /* Without storage the folders open again next time; nothing else is affected. */
    }
  };
  const toggle = (key: string) => {
    const next = new Set(collapsed);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    save(next);
  };
  return { collapsed, toggle, save };
}

export type FolderDialogState =
  | { kind: "move"; ids: string[]; label: string; current: string | null }
  | { kind: "rename"; path: string }
  | { kind: "delete"; path: string; total: number };

/** "Move to folder…", "Rename folder…" and "Delete folder…". */
export function FolderDialog({
  state,
  folders,
  onClose,
  onMove,
  onRename,
}: {
  state: FolderDialogState;
  /** Every folder in use, for suggestions and the length check when renaming. */
  folders: string[];
  onClose: () => void;
  onMove: (ids: string[], folder: string | null) => void;
  onRename: (from: string, to: string | null) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState(state.kind === "move" ? (state.current ?? "") : state.kind === "rename" ? state.path : "");
  useEffect(() => {
    const element = dialog.current;
    element?.showModal?.();
    return () => element?.close?.();
  }, []);
  let target: string | null = null;
  let problem = "";
  try {
    target = normalizeFolder(value);
  } catch (e) {
    problem = e instanceof Error ? e.message : String(e);
  }
  if (!problem && state.kind === "rename") problem = target ? renameProblem(folders, state.path, target) : "Name the folder.";
  const submit = () => {
    if (problem) return;
    if (state.kind === "move") onMove(state.ids, target);
    else onRename(state.path, state.kind === "rename" ? target : null);
    onClose();
  };
  const title =
    state.kind === "move" ? `Move ${state.label} to a folder` : state.kind === "rename" ? `Rename ${state.path}` : `Delete the folder ${state.path}?`;
  let body: ReactNode;
  if (state.kind === "delete")
    body = (
      <p className="mx-help">
        Its {state.total === 1 ? "recording" : `${state.total} recordings`}, and those in folders inside it, become unfiled. No recordings
        are deleted.
      </p>
    );
  else
    body = (
      <label className="mx-folder-field">
        <span>{state.kind === "move" ? "Folder" : "New name"}</span>
        <input
          autoFocus
          list="mx-team-folders"
          maxLength={MAX_FOLDER_LENGTH + 20}
          placeholder="e.g. Week 2/Quals"
          aria-label={state.kind === "move" ? "Folder name" : "New folder name"}
          aria-invalid={!!problem}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <datalist id="mx-team-folders">
          {folders.map((f) => (
            <option key={f} value={f} />
          ))}
        </datalist>
        <small className={`mx-help ${problem ? "is-bad" : ""}`}>
          {problem || (state.kind === "move" ? "Pick a folder or type a new one. Use / for a folder inside another." : "Folders inside it keep their place.")}
        </small>
      </label>
    );
  return (
    <dialog ref={dialog} className="mx-dialog mx-folder-dialog" aria-label={title} onCancel={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="mx-dialog-head">
          <div>
            <h2>{title}</h2>
          </div>
          <button type="button" className="mx-icon-btn" aria-label="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        {body}
        <div className="mx-dialog-actions">
          {state.kind === "move" && state.current && (
            <Button
              onClick={() => {
                onMove(state.ids, null);
                onClose();
              }}
            >
              Remove from folder
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
          {state.kind === "delete" ? (
            <Button type="submit" variant="danger">
              Delete folder
            </Button>
          ) : (
            <Button type="submit" variant="primary" disabled={!!problem}>
              {state.kind === "move" ? (target ? "Move" : "Leave unfiled") : "Rename"}
            </Button>
          )}
        </div>
      </form>
    </dialog>
  );
}

/** A folder's header in the Team cloud list. */
export function FolderHeader({
  path,
  label,
  total,
  open,
  toggle,
  onDropLogs,
  rename,
  remove,
}: {
  path: string | null;
  label: string;
  total: number;
  open: boolean;
  toggle: () => void;
  onDropLogs: (ids: string[]) => void;
  rename: () => void;
  remove: () => void;
}) {
  const [over, setOver] = useState(false);
  const accepts = (e: DragEvent) => e.dataTransfer.types.includes(LOG_DRAG_TYPE);
  const menu = (event: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }) =>
    path &&
    openContextMenu(
      event,
      [
        { label: "Rename folder…", onSelect: rename },
        { label: "Delete folder…", danger: true, onSelect: remove },
      ],
      path,
    );
  return (
    <div
      className={`mx-cloud-folder ${over ? "is-drop" : ""}`}
      onContextMenu={(e) => menu(e)}
      onDragOver={(e) => {
        if (!accepts(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false);
      }}
      onDrop={(e) => {
        if (!accepts(e)) return;
        e.preventDefault();
        setOver(false);
        const ids = e.dataTransfer.getData(LOG_DRAG_TYPE).split(",").filter(Boolean);
        if (ids.length) onDropLogs(ids);
      }}
    >
      <button
        type="button"
        className="mx-cloud-folder-toggle"
        aria-expanded={open}
        aria-label={`${path ?? "Unfiled"}, ${total} ${total === 1 ? "recording" : "recordings"}`}
        title={path ?? "Recordings in no folder"}
        onClick={toggle}
      >
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        {path && <Folder size={14} />}
        <span>{label}</span>
        <small>{total}</small>
      </button>
      {path && (
        <IconButton
          label={`Folder actions for ${path}`}
          icon={MoreHorizontal}
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            menu({ clientX: box.left, clientY: box.bottom, preventDefault: () => {}, stopPropagation: () => e.stopPropagation() });
          }}
        />
      )}
    </div>
  );
}
