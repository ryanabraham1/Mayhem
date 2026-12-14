/**
 * Theme colors. A theme is one accent color (buttons, paths, selection) plus a highlight for dark mode, and it
 * tints the workspace surfaces and lines toward that color so the whole app takes on the theme. Every value is
 * a plain hex color, because canvases and the 3D views (three.js) read these variables and can't parse color-mix.
 *
 * The theme lives on <html>: data-accent names it, data-custom holds the Custom color, data-theme says light
 * or dark. `watchPalette` keeps the CSS variables in step with those attributes, so whatever sets them (the app,
 * the boot script, a pop-out window told by its hub, the web Studio's dark toggle) gets the right colors.
 */
export const accents = ["Purple", "Blue", "Teal", "Rose", "Neutral", "Custom"] as const;
export type Accent = (typeof accents)[number];

export const ACCENT_KEY = "mayhem.accent";
export const CUSTOM_KEY = "mayhem.accent.custom";
/** The Custom theme as "<light background>,<light accent>,<dark background>,<dark accent>" (data-custom and storage). */
export const DEFAULT_CUSTOM = "#fbf7f4,#c2571a,#1c1613,#e8834a";

type Preset = { color: string; highlight: string; tinted: boolean };

const PRESETS: Record<Exclude<Accent, "Custom">, Preset> = {
  Purple: { color: "#6a3df0", highlight: "#c6b4ff", tinted: true },
  Blue: { color: "#2859da", highlight: "#a6c6ff", tinted: true },
  Teal: { color: "#00796f", highlight: "#73e2d4", tinted: true },
  Rose: { color: "#be3069", highlight: "#ffa9ca", tinted: true },
  Neutral: { color: "#4b5160", highlight: "#c8ccd4", tinted: false },
};

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.replace(/./g, "$&$&") : h;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) || 0) as Rgb;
};
const hex = (c: Rgb) => "#" + c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("");
/** `amount` of `a` mixed into `b`. */
export const mix = (a: string, b: string, amount: number) => {
  const x = rgb(a), y = rgb(b);
  return hex([0, 1, 2].map((i) => x[i] * amount + y[i] * (1 - amount)) as Rgb);
};
const luminance = (c: string) => {
  const [r, g, b] = rgb(c).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export const isHexColor = (value: string) => /^#[0-9a-f]{6}$/i.test(value);

type Oklch = { L: number; C: number; h: number };
const toLinear = (v: number) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (v: number) => Math.min(1, Math.max(0, v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)) * 255;
const toOklch = (color: string): Oklch => {
  const [r, g, b] = rgb(color).map(toLinear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, C: Math.hypot(a, bb), h: (Math.atan2(bb, a) * 180) / Math.PI };
};
const oklchLinear = ({ L, C, h }: Oklch) => {
  const a = C * Math.cos((h * Math.PI) / 180), bb = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * bb) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * bb) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * bb) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
};
/** An OKLCH color as hex, with its chroma lowered until it fits in sRGB (hue and lightness kept). */
const fromOklch = (color: Oklch) => {
  const fits = (C: number) => oklchLinear({ ...color, C }).every((v) => v >= -0.0001 && v <= 1.0001);
  let C = color.C;
  if (!fits(C)) {
    let low = 0, high = C;
    for (let i = 0; i < 24; i++) {
      const mid = (low + high) / 2;
      if (fits(mid)) low = mid;
      else high = mid;
    }
    C = low;
  }
  return hex(oklchLinear({ ...color, C }).map(fromLinear) as Rgb);
};
const contrast = (a: string, b: string) => {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
const isDarkColor = (c: string) => luminance(c) < 0.179;
/** `base` with only its lightness moved (lighter on dark backgrounds, darker on light) until it reaches `min` contrast on `bg`. */
function readableOn(base: Oklch, bg: string, min: number): string {
  if (contrast(fromOklch(base), bg) >= min) return fromOklch(base);
  const lighter = isDarkColor(bg);
  let low = lighter ? base.L : 0, high = lighter ? 1 : base.L;
  for (let i = 0; i < 20; i++) {
    const mid = (low + high) / 2;
    const ok = contrast(fromOklch({ ...base, L: mid }), bg) >= min;
    if (ok === lighter) high = mid;
    else low = mid;
  }
  return fromOklch({ ...base, L: lighter ? high : low });
}
/** `text` faded toward `bg` as far as it can go while keeping `min` contrast. */
function softenedText(text: string, bg: string, min: number): string {
  let low = 0, high = 1, best = text;
  for (let i = 0; i < 14; i++) {
    const mid = (low + high) / 2;
    const candidate = mix(bg, text, mid);
    if (contrast(candidate, bg) >= min) (best = candidate), (low = mid);
    else high = mid;
  }
  return best;
}
/** White or near-black, whichever reads better on `bg`. */
const textOn = (bg: string) => (contrast(bg, "#ffffff") >= contrast(bg, "#111114") ? "#ffffff" : "#111114");

/**
 * The Custom theme: a background and an accent color for light mode and another pair for dark mode, like
 * T3 Code's theme editor. Stored as "<light bg>,<light accent>,<dark bg>,<dark accent>".
 */
export type CustomPair = { background: string; accent: string };
export type CustomTheme = { light: CustomPair; dark: CustomPair };

export function parseCustom(value?: string | null): CustomTheme {
  const fallback = DEFAULT_CUSTOM.split(",");
  const given = (value ?? "").split(",").map((c) => c.trim().toLowerCase());
  const parts = given.length === 4 ? given : fallback;
  const at = (i: number) => (isHexColor(parts[i]) ? parts[i] : fallback[i]);
  return { light: { background: at(0), accent: at(1) }, dark: { background: at(2), accent: at(3) } };
}
export const formatCustom = (t: CustomTheme) => [t.light.background, t.light.accent, t.dark.background, t.dark.accent].join(",");

/** Every theme variable from one background and one accent, derived the way T3 Code's createVividThemeColors does it. */
export function customVars({ background, accent }: CustomPair): Record<string, string> {
  const bg = toOklch(background);
  const ac = toOklch(accent);
  const dark = isDarkColor(background);
  const hue = ac.C < 0.02 ? bg.h : ac.h;
  const tintC = Math.min(0.045, Math.max(0.008, ac.C * 0.22));
  // Toward contrast: lighter on a dark background, darker on a light one.
  const step = (delta: number, C = tintC) => fromOklch({ L: Math.min(0.98, Math.max(0.05, bg.L + (dark ? delta : -delta))), C, h: hue });
  const ink = readableOn({ L: dark ? 0.95 : 0.2, C: Math.min(0.035, ac.C * 0.25), h: hue }, background, 7);
  const surface2 = fromOklch({ L: Math.min(0.98, Math.max(0.03, bg.L - (dark ? 0.035 : 0.018))), C: tintC, h: hue });
  return {
    "--mx-color": accent,
    "--mx-highlight": readableOn(ac, background, 4.5),
    "--mx-on-accent": textOn(accent),
    "--mx-surface": background,
    "--mx-surface-2": surface2,
    "--mx-stage": surface2,
    "--mx-sunken": step(dark ? 0.06 : 0.04, Math.min(0.06, ac.C * 0.35)),
    "--mx-line": step(dark ? 0.1 : 0.08, Math.min(0.05, ac.C * 0.3)),
    "--mx-line-strong": step(dark ? 0.17 : 0.14, Math.min(0.07, ac.C * 0.35)),
    "--mx-halo": background,
    "--mx-ink": ink,
    "--mx-ink-2": softenedText(ink, background, 9),
    "--mx-muted": softenedText(ink, background, dark ? 5.1 : 4.7),
    "--mx-faint": softenedText(ink, background, 3.2),
  };
}

/** The two colors a theme card shows: its light background tone and its accent. */
export function themeSwatch(accent: Accent, custom?: string, dark = false): { light: string; deep: string } {
  if (accent !== "Custom") return { light: PRESETS[accent].highlight, deep: PRESETS[accent].color };
  const pair = parseCustom(custom)[dark ? "dark" : "light"];
  return { light: pair.background, deep: pair.accent };
}

/** The CSS variables a theme sets, in light or dark mode. */
export function paletteVars(accent: Accent, dark: boolean, custom?: string): Record<string, string> {
  if (accent === "Custom") return customVars(parseCustom(custom)[dark ? "dark" : "light"]);
  const p = PRESETS[accent];
  const tint = (base: string, amount: number) => (p.tinted ? mix(p.color, base, amount) : base);
  const surfaces = dark
    ? {
        "--mx-surface": tint("#1a1a1d", 0.05),
        "--mx-surface-2": tint("#121214", 0.04),
        "--mx-sunken": tint("#27272b", 0.06),
        "--mx-line": tint("#313136", 0.07),
        "--mx-line-strong": tint("#45454c", 0.07),
        "--mx-halo": tint("#19181c", 0.05),
      }
    : {
        "--mx-surface": "#ffffff",
        "--mx-surface-2": tint("#f7f7f9", 0.025),
        "--mx-sunken": tint("#eff0f3", 0.04),
        "--mx-line": tint("#e2e4e9", 0.04),
        "--mx-line-strong": tint("#cfd2d9", 0.05),
        "--mx-halo": "#ffffff",
      };
  return { "--mx-color": p.color, "--mx-highlight": p.highlight, ...surfaces, "--mx-stage": surfaces["--mx-surface-2"] };
}

const asAccent = (value: string | undefined): Accent => (accents as readonly string[]).includes(value ?? "") ? (value as Accent) : "Purple";

let applied = new Set<string>();
/** Sets the theme variables on <html> from its data-accent, data-custom and data-theme. */
export function applyPalette(root: HTMLElement = document.documentElement) {
  const d = root.dataset;
  const vars = paletteVars(asAccent(d.accent), d.theme === "dark", d.custom);
  for (const name of applied) if (!(name in vars)) root.style.removeProperty(name);
  for (const [name, value] of Object.entries(vars)) {
    if (root.style.getPropertyValue(name) !== value) root.style.setProperty(name, value);
  }
  applied = new Set(Object.keys(vars));
}

let watching = false;
/** Applies the theme now and again whenever <html>'s theme attributes change. */
export function watchPalette() {
  if (watching || typeof document === "undefined") return;
  watching = true;
  const root = document.documentElement;
  try {
    if (!root.dataset.custom) root.dataset.custom = localStorage.getItem(CUSTOM_KEY) || DEFAULT_CUSTOM;
  } catch {
    root.dataset.custom ||= DEFAULT_CUSTOM;
  }
  applyPalette(root);
  new MutationObserver(() => applyPalette(root)).observe(root, { attributes: true, attributeFilter: ["data-accent", "data-custom", "data-theme"] });
}
