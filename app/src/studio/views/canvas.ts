import { useEffect, useRef } from "react";
import { useStudio, type StudioState } from "../store";

export interface Theme {
  text: string;
  muted: string;
  faint: string;
  border: string;
  grid: string;
  panel: string;
  canvas: string;
  accent: string;
  accentSoft: string;
  green: string;
  amber: string;
  red: string;
  blue: string;
  redAlliance: string;
  font: string;
  mono: string;
}

export function readTheme(el: Element): Theme {
  const css = getComputedStyle(el);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    text: v("--text", "#1b1a22"),
    muted: v("--muted", "#6e6a7c"),
    faint: v("--faint", "#a19dae"),
    border: v("--border-strong", "#d9d6e4"),
    grid: v("--border", "#e9e7f0"),
    panel: v("--panel", "#ffffff"),
    canvas: v("--canvas", "#f5f4f9"),
    accent: v("--accent", "#6b3fe6"),
    accentSoft: v("--accent-soft", "#f0ebff"),
    green: v("--green", "#148a57"),
    amber: v("--amber", "#c27806"),
    red: v("--red", "#d13a3a"),
    blue: v("--blue-alliance", "#2d56d6"),
    redAlliance: v("--red-alliance", "#cf3434"),
    font: v("--font", "system-ui"),
    mono: v("--mono", "monospace"),
  };
}

/**
 * A canvas that fills its parent at device resolution and redraws when it resizes, when the theme changes,
 * when `deps` change, and when any Studio state picked by `watch` changes (batched to one frame).
 */
export function useCanvas(
  draw: (ctx: CanvasRenderingContext2D, width: number, height: number, theme: Theme) => void,
  watch: (s: StudioState) => unknown[],
  deps: unknown[],
) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawRef = useRef(draw);
  drawRef.current = draw;
  const redraw = useRef<() => void>(() => undefined);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let frame = 0;
    let theme = readTheme(canvas);
    const paint = () => {
      frame = 0;
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.round(rect.width)),
        h = Math.max(1, Math.round(rect.height));
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      try {
        drawRef.current(ctx, w, h, theme);
      } catch (error) {
        ctx.fillStyle = theme.red;
        ctx.font = `12px ${theme.font}`;
        ctx.fillText(`Could not draw: ${error instanceof Error ? error.message : String(error)}`, 12, 20);
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(paint);
    };
    redraw.current = schedule;
    const resize = new ResizeObserver(schedule);
    resize.observe(canvas);
    const themeWatch = new MutationObserver(() => {
      theme = readTheme(canvas);
      schedule();
    });
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style", "class"] });
    let last = watch(useStudio.getState());
    const unsubscribe = useStudio.subscribe((s) => {
      const next = watch(s);
      if (next.length !== last.length || next.some((x, i) => x !== last[i])) {
        last = next;
        schedule();
      }
    });
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      themeWatch.disconnect();
      unsubscribe();
    };
    // `watch` is read on every store change through the closure above; it is a stable selector per view.
  }, []);
  useEffect(() => redraw.current(), deps);
  return { ref, redraw: () => redraw.current() };
}

export function niceTicks(min: number, max: number, target: number): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return [];
  const raw = (max - min) / Math.max(1, target);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

export function formatTick(v: number, span: number) {
  const digits = Math.max(0, Math.min(6, -Math.floor(Math.log10(Math.max(span, 1e-9))) + 2));
  return v.toFixed(digits);
}

export function formatTime(t: number, digits = 2) {
  if (!Number.isFinite(t)) return "–";
  const sign = t < 0 ? "-" : "";
  t = Math.abs(t);
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return m ? `${sign}${m}:${s.toFixed(digits).padStart(digits + 3, "0")}` : `${sign}${s.toFixed(digits)}s`;
}
