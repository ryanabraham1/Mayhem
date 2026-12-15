import { useEffect, useState, useSyncExternalStore } from "react";

/** The motion tokens of motion.css, for the few animations started from code. */
export const MOTION = { fast: 120, base: 160, slow: 220, easeOut: "cubic-bezier(0.2, 0.8, 0.2, 1)" } as const;

const KEY = "mayhem.motion";
const listeners = new Set<() => void>();
const query = () => (typeof window !== "undefined" ? window.matchMedia?.("(prefers-reduced-motion: reduce)") : undefined);

function stored(): boolean {
  try {
    return localStorage.getItem(KEY) === "reduce";
  } catch {
    return false;
  }
}

/** Puts the saved "Reduce motion" choice on the root, where motion.css reads it. Call once at startup. */
export function applyMotionSetting() {
  if (typeof document === "undefined") return;
  if (stored()) document.documentElement.dataset.motion = "reduce";
  else delete document.documentElement.dataset.motion;
}

export function setReduceMotion(reduce: boolean) {
  try {
    if (reduce) localStorage.setItem(KEY, "reduce");
    else localStorage.removeItem(KEY);
  } catch {}
  applyMotionSetting();
  for (const l of listeners) l();
}

/** Settings' "Reduce motion" switch, as React state. */
export function useReduceMotionSetting(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    stored,
  );
}

/** Whether to animate now: neither Settings nor the system asks for reduced motion. */
export function motionOn(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.dataset.motion !== "reduce" && !query()?.matches;
}

/**
 * Keeps something on screen for its exit animation after it goes away: `shown` is the last value while
 * `leaving` (put it in data-leaving, which motion.css animates), then null. Nothing, false and "" are absent.
 * With motion off it goes at once.
 */
export function usePresence<T>(value: T | null | undefined | false | "", exitMs: number = MOTION.fast): { shown: T | null; leaving: boolean } {
  const present = value === null || value === undefined || value === false || value === "" ? null : (value as T);
  const [last, setLast] = useState<T | null>(present);
  if (present !== null && present !== last) setLast(present);
  const leaving = present === null && last !== null;
  useEffect(() => {
    if (!leaving) return;
    if (!motionOn()) {
      setLast(null);
      return;
    }
    const timer = setTimeout(() => setLast(null), exitMs);
    return () => clearTimeout(timer);
  }, [leaving, exitMs]);
  if (leaving && !motionOn()) return { shown: null, leaving: false };
  return { shown: present ?? last, leaving };
}

/** Plays a short entrance on an element that just appeared (a new pane). */
export function animateIn(el: Element, keyframes: Keyframe[], duration: number = MOTION.base) {
  if (!motionOn() || !el.animate) return;
  el.animate(keyframes, { duration, easing: MOTION.easeOut });
}

/**
 * FLIP: an element that moved (a pane maximized or restored) grows or shrinks from where it was, by transform
 * only, so its contents lay out once at their new size.
 */
export function flip(el: HTMLElement, from: DOMRect, duration: number = MOTION.slow) {
  if (!motionOn() || !el.animate) return;
  const to = el.getBoundingClientRect();
  if (!to.width || !to.height || !from.width || !from.height) return;
  const dx = from.left - to.left;
  const dy = from.top - to.top;
  const sx = from.width / to.width;
  const sy = from.height / to.height;
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.01 && Math.abs(sy - 1) < 0.01) return;
  // Above its neighbours while it moves over them.
  el.style.zIndex = "6";
  const run = el.animate(
    [
      { transformOrigin: "top left", transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
      { transformOrigin: "top left", transform: "none" },
    ],
    { duration, easing: MOTION.easeOut },
  );
  const done = () => {
    el.style.zIndex = "";
  };
  run.onfinish = done;
  run.oncancel = done;
}
