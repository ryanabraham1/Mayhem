/**
 * Studio's libraries by team folder: the web Studio's Team logs (the site's folders) and the desktop
 * library (each log's team folder, when it is in the team cloud). Folders in name order, then the
 * rest; each folder opens and closes. Moving logs between folders happens on the Logs page.
 */
import { Fragment, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Folder } from "lucide-react";
import { folderGroups, hiddenByCollapse, type FolderCount } from "../suite/logFolders";

function useCollapsed(key: string) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "[]");
      return new Set(Array.isArray(saved) ? saved.filter((v) => typeof v === "string") : []);
    } catch {
      return new Set();
    }
  });
  const toggle = (path: string) => {
    const next = new Set(collapsed);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setCollapsed(next);
    try {
      localStorage.setItem(key, JSON.stringify([...next]));
    } catch {
      /* Folders open again next time. */
    }
  };
  return { collapsed, toggle };
}

/**
 * List items grouped under folder headers (inside a `ul.st-lib-list`). With no folders at all the
 * items are listed as they are. While filtering, every folder with a match is open.
 */
export function FolderGroupedList<T extends { folder?: string | null }>({
  items,
  folders = [],
  filtering,
  storageKey,
  otherLabel = "Unfiled",
  item,
  more,
}: {
  items: T[];
  /** The server's count per folder, for folders whose items aren't all loaded. */
  folders?: FolderCount[];
  filtering: boolean;
  /** Where the closed folders are remembered. */
  storageKey: string;
  /** The group of items in no folder. */
  otherLabel?: string;
  item: (t: T) => ReactNode;
  /** A control under a folder whose older items aren't loaded. */
  more?: (path: string, count: number) => ReactNode;
}) {
  const { collapsed, toggle } = useCollapsed(storageKey);
  const groups = folderGroups(items, filtering ? [] : folders);
  if (groups.length === 1) return <>{items.map(item)}</>;
  return (
    <>
      {groups.map((g) => {
        const key = g.path ?? "";
        if (filtering ? !g.logs.length : hiddenByCollapse(g.path, collapsed) || (g.path === null && !g.logs.length)) return null;
        const open = filtering || !collapsed.has(key);
        const total = filtering ? g.logs.length : g.total;
        return (
          <Fragment key={key}>
            <li className="st-lib-folder" style={{ paddingLeft: g.depth * 12 }}>
              <button
                type="button"
                aria-expanded={open}
                aria-label={`${g.path ?? otherLabel}, ${total} ${total === 1 ? "log" : "logs"}`}
                title={g.path ?? otherLabel}
                onClick={() => toggle(key)}
              >
                {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                {g.path && <Folder size={12} />}
                <span>{g.path ? g.label : otherLabel}</span>
                <em>{total}</em>
              </button>
            </li>
            {open && g.logs.map(item)}
            {open && !filtering && g.path && g.unloaded > 0 && more && <li>{more(g.path, g.unloaded)}</li>}
          </Fragment>
        );
      })}
    </>
  );
}
