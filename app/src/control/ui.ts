/** Generic control of whatever is on screen, by accessible name: what a person sees and can operate,
 * read as a list, and the same clicks, typing and keys a person would make. It makes every page agent-
 * operable without screenshots; typed commands (registry.ts) are preferred where a page provides them. */

export interface UiElement {
  ref: string;
  role: string;
  name: string;
  value?: string;
  checked?: boolean;
  selected?: boolean;
  disabled?: boolean;
  current?: boolean;
  expanded?: boolean;
}

const INTERACTIVE = 'button, a[href], input, select, textarea, summary, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="checkbox"], [role="radio"], [role="switch"], [role="slider"], [role="link"], [role="treeitem"], [tabindex]:not([tabindex="-1"])';

let refs = new Map<string, Element>();
let counter = 0;

function visible(el: Element): boolean {
  if (el.closest('[aria-hidden="true"], [hidden], [inert]')) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;
  const style = getComputedStyle(el);
  return style.visibility !== "hidden" && style.display !== "none";
}

function roleOf(el: Element): string {
  const role = el.getAttribute("role");
  if (role) return role;
  const tag = el.tagName.toLowerCase();
  if (tag === "a") return "link";
  if (tag === "select") return "combobox";
  if (tag === "textarea") return "textbox";
  if (/^h[1-6]$/.test(tag)) return "heading";
  if (tag === "input") {
    const type = (el as HTMLInputElement).type;
    return type === "checkbox" ? "checkbox" : type === "radio" ? "radio" : type === "range" ? "slider" : type === "file" ? "file" : "textbox";
  }
  return tag === "summary" ? "button" : tag;
}

const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

export function accessibleName(el: Element): string {
  const label = el.getAttribute("aria-label");
  if (label) return clean(label);
  const by = el.getAttribute("aria-labelledby");
  if (by) {
    const text = by
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    if (clean(text)) return clean(text);
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
    const labels = el.labels ? [...el.labels].map((l) => l.textContent).join(" ") : "";
    if (clean(labels)) return clean(labels);
    const placeholder = el.getAttribute("placeholder");
    if (placeholder) return clean(placeholder);
  }
  const title = el.getAttribute("title");
  const text = clean(el.textContent);
  return text.length > 0 && text.length <= 80 ? text : clean(title) || text.slice(0, 80);
}

/** What is on screen now: page headings and every operable element with a stable `ref` until the next snapshot. */
export function snapshot(options: { within?: string } = {}) {
  refs = new Map();
  const root = options.within ? (document.querySelector(options.within) ?? document.body) : document.body;
  const elements: UiElement[] = [];
  for (const el of root.querySelectorAll(INTERACTIVE)) {
    if (!visible(el)) continue;
    const ref = `e${++counter}`;
    refs.set(ref, el);
    const item: UiElement = { ref, role: roleOf(el), name: accessibleName(el) };
    if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) item.checked = el.checked;
    else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) item.value = el.value;
    else if (el instanceof HTMLSelectElement) item.value = el.selectedOptions[0]?.textContent ?? el.value;
    const aria = (n: string) => el.getAttribute(n);
    if (aria("aria-checked")) item.checked = aria("aria-checked") === "true";
    if (aria("aria-selected")) item.selected = aria("aria-selected") === "true";
    if (aria("aria-current") && aria("aria-current") !== "false") item.current = true;
    if (aria("aria-expanded")) item.expanded = aria("aria-expanded") === "true";
    if ((el as HTMLButtonElement).disabled || aria("aria-disabled") === "true") item.disabled = true;
    elements.push(item);
  }
  const headings = [...root.querySelectorAll("h1, h2, h3, [role=heading]")].filter(visible).map((h) => clean(h.textContent)).filter(Boolean).slice(0, 40);
  const alerts = [...root.querySelectorAll('[role="alert"], [role="status"]')].filter(visible).map((a) => clean(a.textContent)).filter(Boolean).slice(0, 10);
  const dialogs = [...root.querySelectorAll('[role="dialog"], [role="menu"]')].filter(visible).map((d) => accessibleName(d) || d.getAttribute("role") || "dialog");
  return { title: document.title, headings, alerts, dialogs, elements };
}

function find(target: string, role?: string): Element {
  const byRef = refs.get(target);
  if (byRef?.isConnected) return byRef;
  const candidates = [...document.querySelectorAll(INTERACTIVE)].filter((el) => visible(el) && (!role || roleOf(el) === role));
  const wanted = clean(target).toLowerCase();
  const exact = candidates.filter((el) => accessibleName(el).toLowerCase() === wanted);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    // Prefer the topmost (a dialog or menu over the page behind it).
    const inLayer = exact.filter((el) => el.closest('[role="dialog"], [role="menu"]'));
    return inLayer[0] ?? exact[0];
  }
  const partial = candidates.filter((el) => accessibleName(el).toLowerCase().includes(wanted));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) throw new Error(`"${target}" matches ${partial.length} elements: ${partial.slice(0, 8).map((el) => `${roleOf(el)} "${accessibleName(el)}"`).join(", ")}. Use the exact name or a ref from ui_snapshot.`);
  throw new Error(`Nothing named "${target}" on screen${role ? ` with role ${role}` : ""}. Call ui_snapshot to see what is there.`);
}

function pointerClick(el: Element) {
  const rect = el.getBoundingClientRect();
  const init = { bubbles: true, cancelable: true, composed: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, button: 0, pointerId: 1, pointerType: "mouse", isPrimary: true };
  el.dispatchEvent(new PointerEvent("pointerdown", init));
  el.dispatchEvent(new MouseEvent("mousedown", init));
  (el as HTMLElement).focus?.();
  el.dispatchEvent(new PointerEvent("pointerup", init));
  el.dispatchEvent(new MouseEvent("mouseup", init));
  (el as HTMLElement).click();
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

export type UiAction = "click" | "fill" | "select" | "check" | "uncheck" | "press" | "focus" | "hover" | "scroll";

export function act(action: UiAction, target: string | undefined, value?: string, role?: string) {
  if (action === "press") {
    const el = target ? find(target, role) : (document.activeElement ?? document.body);
    const key = value ?? "Enter";
    // "Control+k", and "+" or "Control++" for the plus key itself.
    const parts = key.split(/\+(?!$)/);
    const k = parts.pop()!;
    const mods = { ctrlKey: parts.includes("Control"), metaKey: parts.includes("Meta"), shiftKey: parts.includes("Shift"), altKey: parts.includes("Alt") };
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...mods }));
    el.dispatchEvent(new KeyboardEvent("keyup", { key: k, bubbles: true, cancelable: true, ...mods }));
    return { pressed: key };
  }
  if (!target) throw new Error(`${action} needs a target: an element's name or a ref from ui_snapshot.`);
  const el = find(target, role);
  el.scrollIntoView?.({ block: "nearest" });
  const name = accessibleName(el);
  if ((el as HTMLButtonElement).disabled) throw new Error(`"${name}" is disabled.`);
  switch (action) {
    case "click":
      pointerClick(el);
      return { clicked: name };
    case "hover":
      el.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
      el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      return { hovered: name };
    case "focus":
      (el as HTMLElement).focus();
      return { focused: name };
    case "scroll":
      el.scrollIntoView({ block: "center" });
      return { scrolled: name };
    case "check":
    case "uncheck": {
      const want = action === "check";
      const on = el instanceof HTMLInputElement ? el.checked : el.getAttribute("aria-checked") === "true" || el.getAttribute("aria-pressed") === "true";
      if (on !== want) pointerClick(el);
      return { [action === "check" ? "checked" : "unchecked"]: name };
    }
    case "fill":
    case "select": {
      if (el instanceof HTMLSelectElement) {
        const option = [...el.options].find((o) => o.value === value || clean(o.textContent).toLowerCase() === clean(value).toLowerCase());
        if (!option) throw new Error(`"${name}" has no option "${value}". Options: ${[...el.options].map((o) => clean(o.textContent)).join(", ")}.`);
        setNativeValue(el, option.value);
        return { selected: clean(option.textContent), in: name };
      }
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        (el as HTMLElement).focus();
        setNativeValue(el, value ?? "");
        return { filled: name, value };
      }
      throw new Error(`"${name}" is a ${roleOf(el)}, not a field. Use click.`);
    }
  }
  throw new Error(`Unknown action ${action}.`);
}
