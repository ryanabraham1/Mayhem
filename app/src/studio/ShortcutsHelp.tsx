import { useEffect, useMemo } from "react";
import { Keyboard, X } from "lucide-react";
import { shortcutList, type ShortcutGroup, type ShortcutHost } from "./shortcuts";
import "./studio-nav.css";

const ORDER: ShortcutGroup[] = ["Playback", "Timeline", "Dashboards", "Views", "Windows", "Video"];

/** Every keyboard shortcut, grouped: opened with ? or the keyboard button. */
export function ShortcutsHelp({ host, close }: { host: ShortcutHost; close: () => void }) {
  const groups = useMemo(() => {
    const list = shortcutList(host);
    return ORDER.map((g) => [g, list.filter((x) => x.group === g)] as const);
  }, [host]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [close]);
  return (
    <div className="st-palette-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="st-keys" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
        <header>
          <Keyboard size={15} />
          <strong>Keyboard shortcuts</strong>
          <button className="st-icon-btn" aria-label="Close shortcuts" onClick={close}>
            <X size={14} />
          </button>
        </header>
        <div className="st-keys-body">
          {groups.map(([group, items]) => (
            <section key={group} aria-label={group}>
              <h4>{group}</h4>
              <dl>
                {items.map((x) => (
                  <div key={x.id}>
                    <dt>{x.label}</dt>
                    <dd>
                      <kbd>{x.keys}</kbd>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
