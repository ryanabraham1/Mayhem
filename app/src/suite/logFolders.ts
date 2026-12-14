/**
 * Folders in the team's robot-log library: an optional name on each recording, with "/" for nesting
 * ("Week 2/Quals"). Unfiled recordings have none.
 *
 * The team site has the same rules in 3256tools/lib/robot-logs/folders.ts (its Logs page and API);
 * keep the two in step. Used by the Team cloud list, Studio's libraries and the upload folder.
 */
export const MAX_FOLDER_LENGTH = 80;

/** What the list API reports for each folder in use: recordings directly in it. */
export interface FolderCount {
  name: string;
  count: number;
}

/**
 * A folder name as stored: each part trimmed with inner spaces collapsed, empty parts dropped. Null
 * means no folder (unfiled). Throws with a message for the user when the name can't be used.
 */
export function normalizeFolder(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new Error("A folder name must be text.");
  if (/[\x00-\x1f\x7f]/.test(value)) throw new Error("Folder names can't contain control characters.");
  const folder = value
    .split("/")
    .map((part) => part.trim().replace(/\s+/g, " "))
    .filter(Boolean)
    .join("/");
  if (!folder) return null;
  if (folder.length > MAX_FOLDER_LENGTH) throw new Error(`Folder names can be at most ${MAX_FOLDER_LENGTH} characters.`);
  return folder;
}

/** True when `folder` is `parent` or a folder inside it. */
export const inFolder = (folder: string | null | undefined, parent: string) =>
  !!folder && (folder === parent || folder.startsWith(`${parent}/`));

/** Where a recording in `folder` ends up when folder `from` is renamed to `to` (null: deleted, so unfiled). */
export function renamedFolder(folder: string | null | undefined, from: string, to: string | null): string | null {
  if (!folder) return null;
  if (!inFolder(folder, from)) return folder;
  return to === null ? null : to + folder.slice(from.length);
}

/** Every folder a rename would produce must still fit; returns the problem, or "" when it can go ahead. */
export function renameProblem(folders: string[], from: string, to: string | null): string {
  if (to === null) return "";
  if (to === from) return "";
  const tooLong = folders.map((f) => renamedFolder(f, from, to)).find((f) => !!f && f.length > MAX_FOLDER_LENGTH);
  return tooLong ? `"${tooLong}" would be longer than ${MAX_FOLDER_LENGTH} characters.` : "";
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
/** Folder paths in name order, part by part, so "Week 2" comes before "Week 10" and children follow their parent. */
export function compareFolders(a: string, b: string): number {
  const x = a.split("/"),
    y = b.split("/");
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const order = collator.compare(x[i], y[i]) || (x[i] < y[i] ? -1 : x[i] > y[i] ? 1 : 0);
    if (order) return order;
  }
  return x.length - y.length;
}

export interface FolderGroup<T> {
  /** The folder's full name, or null for unfiled recordings. */
  path: string | null;
  /** What the header shows: the last part of the name, or "Unfiled". */
  label: string;
  /** How many folders it is inside (0 at the top). */
  depth: number;
  /** Recordings directly in it, in the order given (newest first). */
  logs: T[];
  /** Recordings in it and its subfolders, counting ones not loaded yet when the server said how many. */
  total: number;
  /** Recordings directly in it that the server has and the list has not loaded yet. */
  unloaded: number;
}

/**
 * The library as folders: every folder in name order (with the folders it is inside, even when those
 * hold nothing directly), then the unfiled recordings. With no folders at all it is one unfiled group,
 * which the lists show without a header. `known` is the server's count per folder, for folders whose
 * recordings are not all loaded.
 */
export function folderGroups<T extends { folder?: string | null }>(logs: T[], known: FolderCount[] = []): FolderGroup<T>[] {
  const direct = new Map<string, T[]>();
  const unfiled: T[] = [];
  for (const log of logs) {
    if (!log.folder) unfiled.push(log);
    else direct.set(log.folder, [...(direct.get(log.folder) ?? []), log]);
  }
  const counts = new Map<string, number>();
  for (const { name, count } of known) counts.set(name, Math.max(count, direct.get(name)?.length ?? 0));
  for (const [name, items] of direct) if (!counts.has(name)) counts.set(name, items.length);
  const paths = new Set<string>();
  for (const name of counts.keys()) {
    const parts = name.split("/");
    for (let i = 1; i <= parts.length; i++) paths.add(parts.slice(0, i).join("/"));
  }
  const groups: FolderGroup<T>[] = [...paths].sort(compareFolders).map((path) => {
    const items = direct.get(path) ?? [];
    let total = 0;
    for (const [name, count] of counts) if (inFolder(name, path)) total += count;
    return {
      path,
      label: path.split("/").at(-1) ?? path,
      depth: path.split("/").length - 1,
      logs: items,
      total,
      unloaded: Math.max(0, (counts.get(path) ?? 0) - items.length),
    };
  });
  groups.push({ path: null, label: "Unfiled", depth: 0, logs: unfiled, total: unfiled.length, unloaded: 0 });
  return groups;
}

/** Whether a group is hidden because a folder it is inside is collapsed. */
export const hiddenByCollapse = (path: string | null, collapsed: ReadonlySet<string>) =>
  !!path && [...collapsed].some((c) => c !== path && inFolder(path, c));

/** Every folder name in use (for "Move to folder…" suggestions), in name order. */
export const folderNames = (groups: FolderGroup<unknown>[]) =>
  groups.flatMap((g) => (g.path === null ? [] : [g.path]));

/** The server's folder counts after recordings move: each move names the folder it left and the one it entered. */
export function countsAfterMove(known: FolderCount[], moves: { from: string | null; to: string | null }[]): FolderCount[] {
  const counts = new Map(known.map((f) => [f.name, f.count]));
  for (const { from, to } of moves) {
    if (from === to) continue;
    if (from) counts.set(from, (counts.get(from) ?? 1) - 1);
    if (to) counts.set(to, (counts.get(to) ?? 0) + 1);
  }
  return [...counts].filter(([, count]) => count > 0).map(([name, count]) => ({ name, count }));
}

/** The server's folder counts after folder `from` is renamed to `to` (null: deleted). */
export function countsAfterRename(known: FolderCount[], from: string, to: string | null): FolderCount[] {
  const counts = new Map<string, number>();
  for (const f of known) {
    const name = renamedFolder(f.name, from, to);
    if (name) counts.set(name, (counts.get(name) ?? 0) + f.count);
  }
  return [...counts].map(([name, count]) => ({ name, count }));
}

/** The MIME type a dragged recording carries (its id) when dropped on a folder header. */
export const LOG_DRAG_TYPE = "application/x-robot-log";
