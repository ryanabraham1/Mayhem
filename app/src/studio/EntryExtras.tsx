/** Signal sidebar extras: tuning (sending values to a live robot), the hover card, multi-signal drags and the
 * resize handle. Kept apart from EntryBrowser's tree so each stays readable. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { create } from "zustand";
import { NT4Recorder } from "./core/nt4.ts";
import type { LogData } from "./core/source.ts";
import { liveRecorder, useStudio } from "./store";
import { clampWidth, usePrefs } from "./prefs";
import "./studio-io.css";

/** Drag data for several signals at once: a JSON array of ids (SIGNAL_MIME carries the first, for older drops). */
export const SIGNALS_MIME = "application/x-mayhem-signals";

/** The signal ids a drop carries: every dragged signal when several were, else the one. */
export function droppedSignals(data: DataTransfer, single: string): string[] {
  try {
    const many = JSON.parse(data.getData(SIGNALS_MIME) || "null");
    if (Array.isArray(many) && many.length && many.every((x) => typeof x === "string")) return many;
  } catch {
    /* not a list */
  }
  const one = data.getData(single);
  return one ? [one] : [];
}

/** A small badge as the drag image: "3 signals". */
export function setDragCount(e: React.DragEvent, n: number) {
  if (n < 2) return;
  const el = document.createElement("div");
  el.className = "st-drag-count";
  el.textContent = `${n} signals`;
  el.style.position = "fixed";
  el.style.top = "-100px";
  el.style.left = "-100px";
  // Inside the app root, so the theme's colors apply.
  (document.querySelector(".st-app") ?? document.body).appendChild(el);
  e.dataTransfer.setDragImage(el, 10, 10);
  // The browser takes its picture of the badge after dragstart; it goes when the drag ends.
  e.currentTarget.addEventListener("dragend", () => el.remove(), { once: true });
}

// ---- Tuning ----

export type TuneValue = number | boolean | string;

/** The live NetworkTables recorder when values can be sent (Phoenix Diagnostics is read-only). */
export function tuner(): NT4Recorder | null {
  const r = liveRecorder();
  return r instanceof NT4Recorder ? r : null;
}

const NT_TYPE: Record<string, string> = { double: "double", float: "float", int64: "int", boolean: "boolean", string: "string" };

/**
 * Whether a signal can be tuned, by AdvantageScope's rules: numbers and booleans (strings too, here), not
 * AdvantageKit's own outputs (/AdvantageKit/…), not DogLog's /Robot outputs, not fields Studio derives; a topic's
 * "mutable" property decides when it is set.
 */
export function tunable(log: LogData, id: string): { name: string; ntType: string } | null {
  const e = log.entry(id);
  if (!e || e.key !== id || !NT_TYPE[e.type]) return null;
  const name = e.name;
  if (name.startsWith("/AdvantageKit") || name.startsWith("NT:/AdvantageKit")) return null;
  if (name.startsWith("/Robot") && log.entry("/Robot/DogLog/Options")) return null;
  try {
    const meta = e.metadata ? JSON.parse(e.metadata) : null;
    if (meta && typeof meta === "object" && typeof meta.mutable === "boolean" && !meta.mutable) return null;
  } catch {
    /* not JSON */
  }
  return { name, ntType: tuner()?.topicType(name) ?? NT_TYPE[e.type] };
}

/** The signal's newest value in the log. */
export function latestValue(log: LogData, id: string): TuneValue | undefined {
  const v = log.valueAt(id, log.end);
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "string") return v;
  if (typeof v === "bigint") return Number(v);
  return undefined;
}

/** Sends a value; `null` stops sending (the robot goes back to its own value). Returns an error to show, if any. */
export function sendTuned(name: string, ntType: string, value: TuneValue | null): string | null {
  const r = tuner();
  if (!r) return "Tuning needs a live NetworkTables connection.";
  try {
    if (value === null) r.unpublish(name);
    else r.publish(name, ntType, value);
    useTuning.getState().bump();
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Every tuned value as text, one "name = value" per line (for pasting back into robot code). */
export function tunedText(): string {
  const r = tuner();
  if (!r) return "";
  return [...r.tuned()].map(([name, v]) => `${name} = ${typeof v === "string" ? JSON.stringify(v) : v}`).join("\n");
}

/** Tuning mode on/off, and a counter that redraws the sidebar when tuned values change. */
export const useTuning = create<{ on: boolean; version: number; setOn(on: boolean): void; bump(): void }>((set) => ({
  on: false,
  version: 0,
  setOn: (on) => set({ on }),
  bump: () => set((s) => ({ version: s.version + 1 })),
}));

/** A number or text field that sends its value on Enter or leaving it; blank stops sending. */
export function TuneInput({ name, ntType, current, tuned, label }: { name: string; ntType: string; current: TuneValue | undefined; tuned: TuneValue | undefined; label: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shown = tuned !== undefined ? String(tuned) : current !== undefined ? (typeof current === "number" ? String(+current.toPrecision(6)) : String(current)) : "";
  const commit = () => {
    if (draft === null) return;
    const text = draft.trim();
    setDraft(null);
    if (text === "") {
      if (tuned !== undefined) setError(sendTuned(name, ntType, null));
      return;
    }
    if (ntType === "string") return setError(sendTuned(name, ntType, text));
    const n = Number(text);
    if (!Number.isFinite(n)) return setError(`“${text}” isn't a number`);
    setError(sendTuned(name, ntType, n));
  };
  return (
    <input
      className={`st-tune-input ${tuned !== undefined ? "is-set" : ""}`}
      aria-label={`Set ${label}`}
      title={error ?? (tuned !== undefined ? "Sent to the robot. Clear it to stop sending." : "Type a value and press Enter to send it to the robot")}
      aria-invalid={error ? true : undefined}
      inputMode={ntType === "string" ? "text" : "decimal"}
      spellCheck={false}
      value={draft ?? shown}
      onFocus={(e) => {
        setDraft(shown);
        const input = e.currentTarget;
        requestAnimationFrame(() => { if (document.activeElement === input) input.select(); });
      }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") return;
        e.stopPropagation();
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") {
          setDraft(null);
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

/** A boolean's switch: click sends the opposite of what the robot has now. */
export function TuneBool({ name, current, tuned, label }: { name: string; current: TuneValue | undefined; tuned: TuneValue | undefined; label: string }) {
  const value = tuned ?? current;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value === true}
      aria-label={`Set ${label}`}
      title={tuned !== undefined ? "Sent to the robot (right-click to stop sending)" : "Click to send the opposite value to the robot"}
      className={`st-tune-bool ${value === true ? "is-true" : value === false ? "is-false" : ""} ${tuned !== undefined ? "is-set" : ""}`}
      onClick={(e) => {
        e.stopPropagation();
        sendTuned(name, "boolean", !(value === true));
      }}
      onContextMenu={(e) => {
        if (tuned === undefined) return;
        e.preventDefault();
        e.stopPropagation();
        sendTuned(name, "boolean", null);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {value === true ? "true" : value === false ? "false" : "–"}
    </button>
  );
}

// ---- Hover card ----

const KNOWN = new Set(["units", "unit", "description", "source"]);
/** Shown on their own rows for computed entries. */
const COMPUTED_KEYS = new Set(["doglog.formula", "formula", "problem"]);

/** What the hover card shows for a signal: its full name, type, record count and metadata. */
export function EntryTipBody({ log, id, label, type }: { log: LogData; id: string; label: string; type: string }) {
  const e = log.entry(id);
  const rows: [string, ReactNode][] = [];
  rows.push(["Type", <code key="t">{type || e?.type || "folder"}</code>]);
  const computed = e && e.key === id ? log.computed.get(e.key) : undefined;
  if (computed) {
    rows.push(["Formula", <code key="f" className="st-tip-formula">{computed.formula}</code>]);
    rows.push(["Computed", computed.defined ? "Defined in this dashboard" : "Logged formula (DogLog)"]);
    if (computed.problem) rows.push(["Problem", <span key="p" className="st-tip-problem">{computed.problem}</span>]);
  }
  if (e && e.key === id) rows.push(["Records", e.count.toLocaleString()]);
  let meta: Record<string, unknown> | null = null;
  let rawMeta = "";
  if (e && e.key === id && e.metadata) {
    try {
      const parsed = JSON.parse(e.metadata);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) meta = parsed;
      else rawMeta = e.metadata;
    } catch {
      rawMeta = e.metadata;
    }
  }
  if (meta) {
    const units = meta.units ?? meta.unit;
    if (units !== undefined && units !== "") rows.push(["Units", String(units)]);
    if (meta.description) rows.push(["About", String(meta.description)]);
    for (const [k, v] of Object.entries(meta)) if (!KNOWN.has(k) && !(computed && COMPUTED_KEYS.has(k))) rows.push([k, typeof v === "string" ? v : JSON.stringify(v)]);
  } else if (rawMeta) rows.push(["Metadata", rawMeta]);
  return (
    <>
      <strong>{e && e.key === id ? e.name : label}</strong>
      <dl>
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

/** Shows the hover card for the row the pointer rests on, after a moment. */
export function useHoverCard() {
  const [card, setCard] = useState<{ id: string; label: string; type: string; x: number; y: number; width: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    card,
    enter(el: HTMLElement, id: string, label: string, type: string) {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        const r = el.getBoundingClientRect();
        const list = el.closest(".st-entries")?.getBoundingClientRect() ?? r;
        setCard({ id, label, type, x: list.left + 8, y: r.bottom + 4, width: list.width - 16 });
      }, 450);
    },
    leave() {
      clearTimeout(timer.current);
      setCard(null);
    },
  };
}

// ---- Resizing ----

/** The handle on the sidebar's left edge: drag to resize (remembered), double-click to reset. Arrow keys work too. */
export function ResizeHandle() {
  const width = usePrefs((p) => p.sidebarWidth);
  const [active, setActive] = useState(false);
  return (
    <div
      className={`st-entries-resize ${active ? "is-active" : ""}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize signal list"
      aria-valuenow={width ?? undefined}
      aria-valuemin={200}
      aria-valuemax={640}
      tabIndex={0}
      onPointerDown={(e) => {
        e.preventDefault();
        const startX = e.clientX;
        const start = width ?? e.currentTarget.parentElement?.getBoundingClientRect().width ?? 256;
        setActive(true);
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        const move = (ev: PointerEvent) => usePrefs.getState().set({ sidebarWidth: clampWidth(start + (startX - ev.clientX)) });
        const up = () => {
          setActive(false);
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", up);
          el.removeEventListener("pointercancel", up);
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", up);
        el.addEventListener("pointercancel", up);
      }}
      onDoubleClick={() => usePrefs.getState().set({ sidebarWidth: null })}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 40 : 10;
        const now = width ?? e.currentTarget.parentElement?.getBoundingClientRect().width ?? 256;
        if (e.key === "ArrowLeft") usePrefs.getState().set({ sidebarWidth: clampWidth(now + step) });
        else if (e.key === "ArrowRight") usePrefs.getState().set({ sidebarWidth: clampWidth(now - step) });
        else return;
        e.preventDefault();
      }}
    />
  );
}

/** Whether the open log is live from NetworkTables (so values can be sent). */
export function useCanTune() {
  const live = useStudio((s) => s.live);
  return !!live && live.source !== "phoenix" && live.state === "connected";
}
