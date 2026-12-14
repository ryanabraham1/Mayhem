/** Reads the match timer off a match video's score overlay, to line the video up with the log the way
 * AdvantageScope does (src/main/electron/VideoProcessor.ts): sample the video once a second, find where the
 * auto timer goes from 0:04 to 0:03, refine to the first frame showing 0:03, and call auto's end 3 s later.
 *
 * AdvantageScope reads the timer with Tesseract; this reads it with a small digit matcher instead (the timer is
 * a few large digits in a known box): threshold the box, split it into glyphs, and match each glyph against
 * digits rendered in common overlay fonts. The pure parts take plain grayscale pixels, so they are tested
 * without a browser; `renderTemplates` and the video sampling need a canvas. */

/** Where overlays put the timer, as fractions of a 1920×1080 frame (AdvantageScope's TIMER_RECTS). */
export const TIMER_RECTS = [
  { left: 1040 / 1920, top: 760 / 1080, width: 80 / 1920, height: 40 / 1080 }, // Small format, 2023 and older
  { left: 895 / 1920, top: 905 / 1080, width: 130 / 1920, height: 80 / 1080 }, // Large banner (lower), 2023 and older
  { left: 895 / 1920, top: 80 / 1080, width: 130 / 1920, height: 80 / 1080 }, // Large banner (upper), 2023 and older
  { left: 925 / 1920, top: 1005 / 1080, width: 75 / 1920, height: 30 / 1080 }, // Small format, 2024
  { left: 865 / 1920, top: 980 / 1080, width: 200 / 1920, height: 90 / 1080 }, // Large banner (lower), 2024/2025
  { left: 865 / 1920, top: 160 / 1080, width: 200 / 1920, height: 90 / 1080 }, // Large banner (upper), 2024/2025
  { left: 900 / 1920, top: 960 / 1080, width: 120 / 1920, height: 68 / 1080 }, // Web stream (lower), 2025
  { left: 900 / 1920, top: 65 / 1080, width: 120 / 1920, height: 68 / 1080 }, // Web stream (upper), 2025
];

/** Grayscale pixels, 0–255, row by row. */
export interface Gray {
  w: number;
  h: number;
  px: Uint8Array;
}

export function grayOf(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): Gray {
  const px = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) px[i] = (rgba[i * 4] * 77 + rgba[i * 4 + 1] * 150 + rgba[i * 4 + 2] * 29) >> 8;
  return { w, h, px };
}

/** Otsu's threshold: the gray level that best splits the pixels into two classes. */
export function otsu(g: Gray): number {
  const hist = new Float64Array(256);
  for (const v of g.px) hist[v]++;
  const total = g.px.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0,
    wB = 0,
    best = 0,
    threshold = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const between = wB * wF * (sumB / wB - (sum - sumB) / wF) ** 2;
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  return threshold;
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Pixels in the component. */
  n: number;
  /** Its label in the label image. */
  id: number;
}

/** 8-connected components of the set pixels; `labels` holds each pixel's component id (0: background). */
export function components(mask: Uint8Array, w: number, h: number): { boxes: Box[]; labels: Int32Array } {
  const labels = new Int32Array(w * h);
  const boxes: Box[] = [];
  const stack: number[] = [];
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || labels[start]) continue;
    const id = boxes.length + 1;
    const box: Box = { x0: w, y0: h, x1: -1, y1: -1, n: 0, id };
    labels[start] = id;
    stack.push(start);
    while (stack.length) {
      const p = stack.pop()!;
      const x = p % w,
        y = (p - x) / w;
      box.n++;
      if (x < box.x0) box.x0 = x;
      if (x > box.x1) box.x1 = x;
      if (y < box.y0) box.y0 = y;
      if (y > box.y1) box.y1 = y;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx,
            ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const q = ny * w + nx;
          if (mask[q] && !labels[q]) {
            labels[q] = id;
            stack.push(q);
          }
        }
    }
    boxes.push(box);
  }
  return { boxes, labels };
}

/** The glyph-like components, left to right: digit-sized, of one height and on one line. */
export function glyphBoxes(boxes: Box[], h: number): Box[] {
  const tall = boxes.filter((b) => {
    const bh = b.y1 - b.y0 + 1,
      bw = b.x1 - b.x0 + 1;
    const fill = b.n / (bh * bw);
    return bh >= h * 0.3 && bh <= h * 0.97 && bw <= bh * 1.1 && bw >= 1 && fill > 0.12 && fill < 0.95;
  });
  if (!tall.length) return [];
  const heights = tall.map((b) => b.y1 - b.y0 + 1).sort((a, b) => a - b);
  const median = heights[heights.length >> 1];
  const mid = (b: Box) => (b.y0 + b.y1) / 2;
  const line = tall.filter((b) => Math.abs(b.y1 - b.y0 + 1 - median) <= median * 0.22);
  if (!line.length) return [];
  const centers = line.map(mid).sort((a, b) => a - b);
  const center = centers[centers.length >> 1];
  return line.filter((b) => Math.abs(mid(b) - center) <= median * 0.25).sort((a, b) => a.x0 - b.x0);
}

/** Holes in a glyph: background regions inside its box that don't reach the box's edge. */
export function holes(labels: Int32Array, w: number, b: Box): number {
  const bw = b.x1 - b.x0 + 1,
    bh = b.y1 - b.y0 + 1;
  const seen = new Uint8Array(bw * bh);
  const inside = (x: number, y: number) => labels[(b.y0 + y) * w + b.x0 + x] !== b.id;
  let count = 0;
  const stack: number[] = [];
  for (let s = 0; s < bw * bh; s++) {
    const sx = s % bw,
      sy = (s - sx) / bw;
    if (seen[s] || !inside(sx, sy)) continue;
    let edge = false,
      size = 0;
    seen[s] = 1;
    stack.push(s);
    while (stack.length) {
      const p = stack.pop()!;
      const x = p % bw,
        y = (p - x) / bw;
      size++;
      if (x === 0 || y === 0 || x === bw - 1 || y === bh - 1) edge = true;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const nx = x + dx,
          ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
        const q = ny * bw + nx;
        if (!seen[q] && inside(nx, ny)) {
          seen[q] = 1;
          stack.push(q);
        }
      }
    }
    if (!edge && size >= bw * bh * 0.015) count++;
  }
  return count;
}

export const GLYPH_W = 10,
  GLYPH_H = 16;

/** A glyph's shape: how much of each cell of a GLYPH_W × GLYPH_H grid over its box is ink. */
export function shapeOf(labels: Int32Array, w: number, b: Box): Float32Array {
  const out = new Float32Array(GLYPH_W * GLYPH_H);
  const bw = b.x1 - b.x0 + 1,
    bh = b.y1 - b.y0 + 1;
  // Sample each cell at 3×3 points: enough for glyphs from a few to a few hundred pixels tall.
  for (let cy = 0; cy < GLYPH_H; cy++)
    for (let cx = 0; cx < GLYPH_W; cx++) {
      let ink = 0;
      for (let sy = 0; sy < 3; sy++)
        for (let sx = 0; sx < 3; sx++) {
          const x = b.x0 + Math.min(bw - 1, Math.floor(((cx + (sx + 0.5) / 3) / GLYPH_W) * bw));
          const y = b.y0 + Math.min(bh - 1, Math.floor(((cy + (sy + 0.5) / 3) / GLYPH_H) * bh));
          if (labels[y * w + x] === b.id) ink++;
        }
      out[cy * GLYPH_W + cx] = ink / 9;
    }
  return out;
}

export interface Glyph {
  shape: Float32Array;
  /** Width over height. */
  aspect: number;
  holes: number;
}

export interface Template extends Glyph {
  digit: string;
}

/** Every glyph in a grayscale image (one polarity: ink is the side of the threshold given). */
export function glyphsOf(g: Gray, inkIsLight: boolean, threshold = otsu(g)): Glyph[] {
  const mask = new Uint8Array(g.w * g.h);
  for (let i = 0; i < mask.length; i++) mask[i] = inkIsLight === g.px[i] > threshold ? 1 : 0;
  const { boxes, labels } = components(mask, g.w, g.h);
  return glyphBoxes(boxes, g.h).map((b) => ({ shape: shapeOf(labels, g.w, b), aspect: (b.x1 - b.x0 + 1) / (b.y1 - b.y0 + 1), holes: holes(labels, g.w, b) }));
}

/** How unlike a template a glyph is (0: the same). */
export function distance(a: Glyph, t: Glyph): number {
  let d = 0;
  for (let i = 0; i < a.shape.length; i++) d += (a.shape[i] - t.shape[i]) ** 2;
  d /= a.shape.length;
  // A "1" squeezed into the grid looks like a bar; its narrowness tells it apart.
  d += Math.abs(Math.log(a.aspect / t.aspect)) * 0.08;
  d += Math.abs(a.holes - t.holes) * 0.12;
  return d;
}

/** The digit a glyph most looks like, or "?" when it looks like none of them. */
export function classify(glyph: Glyph, templates: Template[], limit = 0.16): string {
  let best = "?",
    bestD = limit;
  for (const t of templates) {
    const d = distance(glyph, t);
    if (d < bestD) {
      bestD = d;
      best = t.digit;
    }
  }
  return best;
}

/** The digits in a timer box, read in both polarities (light-on-dark and dark-on-light overlays); the reading
 * with more recognized digits wins. */
export function readDigits(g: Gray, templates: Template[]): string {
  const threshold = otsu(g);
  let best = "";
  for (const light of [true, false]) {
    const text = glyphsOf(g, light, threshold)
      .map((x) => classify(x, templates))
      .join("");
    const digits = text.replace(/\?/g, "");
    if (digits.length > best.replace(/\?/g, "").length) best = text;
  }
  return best;
}

/** AdvantageScope's test for the timer showing 4 s and 3 s left in auto. */
export const shows4 = (text: string) => text.includes("04");
export const shows3 = (text: string) => !shows4(text) && text.includes("03");

export interface SyncProgress {
  /** Seconds of video searched. */
  searched: number;
  duration: number;
}

/**
 * The video time when auto ends, found from the timer: `read(t)` gives the text of each timer box at video
 * time t. Samples once a second until one box reads 0:04 and the next second 0:03, then narrows down to the
 * first moment that box reads 0:03; auto ends 3 s after that. Null when no box shows the countdown.
 */
export async function findAutoEnd(read: (t: number) => Promise<string[]>, duration: number, opts: { step?: number; limit?: number; onProgress?: (p: SyncProgress) => void; signal?: { cancelled: boolean } } = {}): Promise<number | null> {
  const step = opts.step ?? 1;
  const end = Math.min(duration, opts.limit ?? 900);
  let previous: string[] | null = null;
  for (let t = 0; t <= end; t += step) {
    if (opts.signal?.cancelled) return null;
    const texts = await read(t);
    opts.onProgress?.({ searched: t, duration: end });
    const box = previous ? texts.findIndex((text, i) => shows3(text) && shows4(previous![i] ?? "")) : -1;
    previous = texts;
    if (box < 0) continue;
    // The first moment box `box` shows 0:03, between the 0:04 sample and this one.
    let lo = t - step,
      hi = t;
    while (hi - lo > 1 / 120) {
      if (opts.signal?.cancelled) return null;
      const mid = (lo + hi) / 2;
      const text = (await read(mid))[box] ?? "";
      if (shows3(text)) hi = mid;
      else lo = mid;
    }
    return hi + 3;
  }
  return null;
}

/** Fonts the timer digits are matched against: overlay fonts where installed, common sans faces otherwise. */
const TEMPLATE_FONTS: [weight: string, family: string][] = [
  ["bold", "Arial"],
  ["900", "Arial"],
  ["bold", "Helvetica"],
  ["bold", "'Liberation Sans'"],
  ["bold", "'DejaVu Sans'"],
  ["bold", "Roboto"],
  ["bold", "'Roboto Condensed'"],
  ["bold", "'Segoe UI'"],
  ["bold", "'Arial Narrow'"],
  ["bold", "Oswald"],
  ["bold", "'Barlow Condensed'"],
  ["bold", "'Inter Variable'"],
  ["bold", "sans-serif"],
  ["normal", "sans-serif"],
  ["bold", "monospace"],
];

/** Digit templates rendered with a canvas in the fonts above (needs a browser). */
export function renderTemplates(): Template[] {
  const canvas = document.createElement("canvas");
  canvas.width = 80;
  canvas.height = 110;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const out: Template[] = [];
  for (const [weight, family] of TEMPLATE_FONTS)
    for (const digit of "0123456789") {
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#fff";
      ctx.font = `${weight} 84px ${family}`;
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      ctx.fillText(digit, 40, 56);
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const glyphs = glyphsOf(grayOf(img.data, canvas.width, canvas.height), true, 128);
      // A digit renders as one glyph; skip fonts that draw it in pieces.
      if (glyphs.length === 1) out.push({ ...glyphs[0], digit });
    }
  return out;
}

/** The grayscale pixels of each timer box in a video frame (or any image source of the given size). */
export function timerBoxes(ctx: CanvasRenderingContext2D, source: CanvasImageSource, width: number, height: number): Gray[] {
  return TIMER_RECTS.map((r) => {
    const sw = r.width * width,
      sh = r.height * height;
    // Every box is scaled to 64 px tall: big enough for the matcher, small enough to stay fast.
    const dh = 64,
      dw = Math.max(8, Math.round((sw / sh) * dh));
    ctx.canvas.width = dw;
    ctx.canvas.height = dh;
    ctx.drawImage(source, r.left * width, r.top * height, sw, sh, 0, 0, dw, dh);
    return grayOf(ctx.getImageData(0, 0, dw, dh).data, dw, dh);
  });
}
