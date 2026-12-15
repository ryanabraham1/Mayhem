import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import { create } from "zustand";

export type MenuItem =
  | { separator: true }
  /** A group's title: not focusable, read before the items under it. */
  | { heading: string }
  | { label: string; run: () => void; checked?: boolean; swatch?: string; danger?: boolean; disabled?: boolean; hint?: string; icon?: ReactNode; title?: string; radio?: boolean };

const useMenu = create<{ at: [number, number] | null; items: MenuItem[]; anchor?: { top: number; right: number; align: "left" | "right" } }>(() => ({ at: null, items: [] }));

export function openMenu(x: number, y: number, items: MenuItem[]) {
  useMenu.setState({ at: [x, y], items });
}
/** Opens a menu under (or, without room, over) a button, lined up with its left edge. */
export function openMenuAt(el: Element, items: MenuItem[], align: "left" | "right" = "left") {
  const r = el.getBoundingClientRect();
  useMenu.setState({ at: [align === "left" ? r.left : r.right, r.bottom + 4], items, anchor: { top: r.top, right: r.right, align } });
}
export const closeMenu = () => useMenu.setState({ at: null, items: [], anchor: undefined });

/** One context menu for all of Studio: swatches in a row, keyboard navigable, closes on outside click. */
export function MenuHost() {
  const { at, items, anchor } = useMenu();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<[number, number]>([0, 0]);
  // It grows from the corner nearest what opened it (motion.css).
  const [origin, setOrigin] = useState("left top");
  useLayoutEffect(() => {
    if (!at || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const x = anchor?.align === "right" ? anchor.right - r.width : at[0];
    // Opened from a button near the bottom of the window: above the button instead of over it.
    const above = !!anchor && at[1] + r.height > window.innerHeight - 8 && anchor.top - r.height - 4 >= 8;
    const y = above ? anchor.top - r.height - 4 : Math.min(at[1], window.innerHeight - r.height - 8);
    setPos([Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), Math.max(8, y)]);
    setOrigin(`${anchor?.align === "right" ? "right" : "left"} ${above ? "bottom" : "top"}`);
    ref.current.querySelector<HTMLElement>("button")?.focus();
  }, [at, anchor]);
  useEffect(() => {
    if (!at) return;
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) closeMenu();
    };
    // Captured, so keys meant for the menu (Escape, arrows) don't also act on Studio (clear a selection, seek).
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeMenu();
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.stopPropagation();
        const buttons = [...(ref.current?.querySelectorAll<HTMLElement>("button") ?? [])];
        const i = buttons.indexOf(document.activeElement as HTMLElement);
        buttons[(i + (e.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
        e.preventDefault();
      }
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", closeMenu);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", closeMenu);
    };
  }, [at]);
  if (!at) return null;
  // Items under a heading form a group named by it, up to the next separator or heading.
  type Row = MenuItem | "swatches";
  const blocks: { heading?: string; rows: Row[] }[] = [{ rows: [] }];
  for (const item of items) {
    if ("heading" in item) blocks.push({ heading: item.heading, rows: [] });
    else if ("separator" in item) blocks.push({ rows: [item] }, { rows: [] });
    else if (item.swatch) {
      const block = blocks[blocks.length - 1];
      if (!block.rows.includes("swatches")) block.rows.push("swatches");
    } else blocks[blocks.length - 1].rows.push(item);
  }
  const row = (item: Row, key: number) => {
    if (item === "swatches") {
      const swatches = items.filter((i): i is Extract<MenuItem, { label: string }> => "label" in i && !!i.swatch);
      return (
        <div key={key} className="st-menu-swatches">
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
      );
    }
    if ("separator" in item) return <hr key={key} />;
    if ("heading" in item) return null;
    return (
      <button
        key={key}
        role={item.checked === undefined ? "menuitem" : item.radio ? "menuitemradio" : "menuitemcheckbox"}
        aria-checked={item.checked}
        disabled={item.disabled}
        className={item.danger ? "is-danger" : ""}
        title={item.title}
        onClick={() => {
          closeMenu();
          item.run();
        }}
      >
        <span className="st-menu-check">{item.icon ?? (item.checked && <Check size={13} />)}</span>
        <span>{item.label}</span>
        {item.hint && <kbd>{item.hint}</kbd>}
      </button>
    );
  };
  return (
    <div ref={ref} className="st-menu" role="menu" style={{ left: pos[0], top: pos[1], transformOrigin: origin }}>
      {blocks.map((block, b) =>
        block.heading !== undefined ? (
          <div key={b} role="group" aria-labelledby={`st-menu-h${b}`}>
            <div id={`st-menu-h${b}`} className="st-menu-heading" role="presentation">
              {block.heading}
            </div>
            {block.rows.map((r, i) => row(r, i))}
          </div>
        ) : (
          block.rows.map((r, i) => row(r, b * 1000 + i))
        ),
      )}
    </div>
  );
}
