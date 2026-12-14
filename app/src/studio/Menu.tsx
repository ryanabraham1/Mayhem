import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { create } from "zustand";

export type MenuItem = { separator: true } | { label: string; run: () => void; checked?: boolean; swatch?: string; danger?: boolean; disabled?: boolean; hint?: string };

const useMenu = create<{ at: [number, number] | null; items: MenuItem[] }>(() => ({ at: null, items: [] }));

export function openMenu(x: number, y: number, items: MenuItem[]) {
  useMenu.setState({ at: [x, y], items });
}
export const closeMenu = () => useMenu.setState({ at: null, items: [] });

/** One context menu for all of Studio: swatches in a row, keyboard navigable, closes on outside click. */
export function MenuHost() {
  const { at, items } = useMenu();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<[number, number]>([0, 0]);
  useLayoutEffect(() => {
    if (!at || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos([Math.min(at[0], window.innerWidth - r.width - 8), Math.min(at[1], window.innerHeight - r.height - 8)]);
    ref.current.querySelector<HTMLElement>("button")?.focus();
  }, [at]);
  useEffect(() => {
    if (!at) return;
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) closeMenu();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeMenu();
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const buttons = [...(ref.current?.querySelectorAll<HTMLElement>("button") ?? [])];
        const i = buttons.indexOf(document.activeElement as HTMLElement);
        buttons[(i + (e.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
        e.preventDefault();
      }
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", closeMenu);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", closeMenu);
    };
  }, [at]);
  if (!at) return null;
  const swatches = items.filter((i): i is Extract<MenuItem, { label: string }> => "label" in i && !!i.swatch);
  const rows: (MenuItem | "swatches")[] = [];
  let swatchesPlaced = false;
  for (const item of items) {
    if ("label" in item && item.swatch) {
      if (!swatchesPlaced) rows.push("swatches");
      swatchesPlaced = true;
    } else rows.push(item);
  }
  return (
    <div ref={ref} className="st-menu" role="menu" style={{ left: pos[0], top: pos[1] }}>
      {rows.map((item, i) =>
        item === "swatches" ? (
          <div key={i} className="st-menu-swatches">
            {swatches.map((s) => (
              <button
                key={s.swatch}
                role="menuitemradio"
                aria-checked={!!s.checked}
                aria-label={`${s.label} ${s.swatch}`}
                className={s.checked ? "is-on" : ""}
                style={{ background: s.swatch }}
                onClick={() => {
                  closeMenu();
                  s.run();
                }}
              />
            ))}
          </div>
        ) : "separator" in item ? (
          <hr key={i} />
        ) : (
          <button
            key={i}
            role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
            aria-checked={item.checked}
            disabled={item.disabled}
            className={item.danger ? "is-danger" : ""}
            onClick={() => {
              closeMenu();
              item.run();
            }}
          >
            <span className="st-menu-check">{item.checked && <Check size={13} />}</span>
            <span>{item.label}</span>
            {item.hint && <kbd>{item.hint}</kbd>}
          </button>
        ),
      )}
    </div>
  );
}
