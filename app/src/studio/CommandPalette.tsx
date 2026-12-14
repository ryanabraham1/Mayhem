import { useEffect, useMemo, useRef, useState } from "react";
import { Command as CommandIcon, Search } from "lucide-react";
import { paletteCommands, runCommand } from "../control/registry";
import { PANE_KINDS, PANE_LABEL } from "./core/layout.ts";
import { useStudio } from "./store";
import { addSignalSmart } from "./actions";

interface Item {
  id: string;
  label: string;
  group: string;
  run: () => unknown;
  keys?: string;
}

/** ⌘K: every palette command, every view, every dashboard and every signal in one search. */
export function CommandPalette({ open, close }: { open: boolean; close: () => void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const log = useStudio((s) => s.log);
  const workspace = useStudio((s) => s.workspace);
  useEffect(() => {
    if (open) {
      setQuery("");
      setIndex(0);
      input.current?.focus();
    }
  }, [open]);
  const items = useMemo(() => {
    if (!open) return [];
    const out: Item[] = [];
    for (const c of paletteCommands()) out.push({ id: c.name, label: c.palette!, group: "Commands", run: () => runCommand(c.name), keys: c.keys });
    for (const k of PANE_KINDS) out.push({ id: `pane:${k}`, label: `Add ${PANE_LABEL[k].toLowerCase()}`, group: "Views", run: () => useStudio.getState().addPane(k) });
    for (const d of workspace.dashboards) out.push({ id: `dash:${d.id}`, label: `Go to ${d.name}`, group: "Dashboards", run: () => useStudio.getState().selectDashboard(d.id) });
    out.push({ id: "dash:new", label: "New dashboard from this log", group: "Dashboards", run: () => useStudio.getState().newDashboard(undefined, true) });
    const q = query.trim().toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    const matches = (label: string) => words.every((w) => label.toLowerCase().includes(w));
    const filtered = out.filter((i) => matches(i.label));
    if (log && words.length) {
      let n = 0;
      for (const e of log.entries) {
        if (!matches(e.name)) continue;
        filtered.push({ id: `sig:${e.key}`, label: e.name, group: "Signals", run: () => addSignalSmart(e.key) });
        if (++n >= 50) break;
      }
    }
    return filtered.slice(0, 120);
  }, [open, query, log, workspace]);
  if (!open) return null;
  const choose = (item: Item | undefined) => {
    if (!item) return;
    close();
    void Promise.resolve(item.run()).catch(() => undefined);
  };
  let group = "";
  return (
    <div className="st-palette-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="st-palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <label className="st-palette-input">
          <Search size={15} />
          <input
            ref={input}
            value={query}
            placeholder="Search commands, views, dashboards and signals"
            aria-label="Command"
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") close();
              else if (e.key === "ArrowDown") setIndex((i) => Math.min(items.length - 1, i + 1));
              else if (e.key === "ArrowUp") setIndex((i) => Math.max(0, i - 1));
              else if (e.key === "Enter") choose(items[index]);
              else return;
              e.preventDefault();
            }}
          />
          <kbd>esc</kbd>
        </label>
        <div className="st-palette-list" role="listbox" aria-label="Results">
          {items.map((item, i) => {
            const header = item.group !== group ? (group = item.group) : null;
            return (
              <div key={item.id}>
                {header && <div className="st-palette-group">{header}</div>}
                <button role="option" aria-selected={i === index} className={i === index ? "is-on" : ""} onPointerMove={() => setIndex(i)} onClick={() => choose(item)}>
                  {item.group === "Commands" && <CommandIcon size={13} />}
                  <span>{item.label}</span>
                  {item.keys && <kbd className="st-palette-keys">{item.keys}</kbd>}
                </button>
              </div>
            );
          })}
          {!items.length && <div className="st-empty-hint is-static">Nothing matches</div>}
        </div>
      </div>
    </div>
  );
}
