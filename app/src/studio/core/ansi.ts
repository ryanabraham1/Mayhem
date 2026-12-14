/** ANSI escape sequences in console text (as AdvantageScope's console renders them): bold, dim, italic,
 * underline; the 16 standard and bright colors, the 256-color palette and 24-bit RGB, foreground and
 * background; and resets of single styles. Other escape sequences are dropped. */

export interface AnsiStyle {
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** 0–15 for the standard colors (themed by the view), or a CSS color. */
  fg?: number | string;
  bg?: number | string;
}

export interface AnsiSpan {
  text: string;
  style: AnsiStyle;
}

const ESCAPE = /\u001b\[([0-9;:]*)([A-Za-z])|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

/** The 256-color palette entry n (16–255) as a CSS color; 0–15 stay theme colors. */
function palette256(n: number): number | string {
  if (n < 16) return n;
  if (n >= 232) {
    const v = 8 + (n - 232) * 10;
    return `rgb(${v},${v},${v})`;
  }
  const i = n - 16;
  const level = (c: number) => (c ? 55 + c * 40 : 0);
  return `rgb(${level(Math.floor(i / 36))},${level(Math.floor(i / 6) % 6)},${level(i % 6)})`;
}

function apply(style: AnsiStyle, params: number[]): AnsiStyle {
  const s = { ...style };
  if (!params.length) params = [0];
  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    if (p === 0) {
      for (const k of Object.keys(s) as (keyof AnsiStyle)[]) delete s[k];
    } else if (p === 1) s.bold = true;
    else if (p === 2) s.dim = true;
    else if (p === 3) s.italic = true;
    else if (p === 4) s.underline = true;
    else if (p === 22) s.bold = s.dim = undefined;
    else if (p === 23) s.italic = undefined;
    else if (p === 24) s.underline = undefined;
    else if (p >= 30 && p <= 37) s.fg = p - 30;
    else if (p >= 90 && p <= 97) s.fg = p - 90 + 8;
    else if (p === 39) s.fg = undefined;
    else if (p >= 40 && p <= 47) s.bg = p - 40;
    else if (p >= 100 && p <= 107) s.bg = p - 100 + 8;
    else if (p === 49) s.bg = undefined;
    else if (p === 38 || p === 48) {
      let color: number | string | undefined;
      if (params[i + 1] === 5 && params[i + 2] !== undefined) {
        color = palette256(params[i + 2]);
        i += 2;
      } else if (params[i + 1] === 2 && params[i + 4] !== undefined) {
        color = `rgb(${params[i + 2]},${params[i + 3]},${params[i + 4]})`;
        i += 4;
      }
      if (color !== undefined) {
        if (p === 38) s.fg = color;
        else s.bg = color;
      }
    }
  }
  for (const k of Object.keys(s) as (keyof AnsiStyle)[]) if (s[k] === undefined) delete s[k];
  return s;
}

/** Splits text into styled spans. `start` is the style in effect before it (a console keeps styles across lines). */
export function parseAnsi(text: string, start: AnsiStyle = {}): { spans: AnsiSpan[]; end: AnsiStyle } {
  const spans: AnsiSpan[] = [];
  let style = start;
  let at = 0;
  ESCAPE.lastIndex = 0;
  for (let m = ESCAPE.exec(text); m; m = ESCAPE.exec(text)) {
    if (m.index > at) spans.push({ text: text.slice(at, m.index), style });
    at = m.index + m[0].length;
    if (m[2] === "m") style = apply(style, m[1] ? m[1].split(/[;:]/).map((x) => (x === "" ? 0 : Number(x))) : []);
  }
  if (at < text.length) spans.push({ text: text.slice(at), style });
  return { spans, end: style };
}

/** Text without escape sequences (for filtering, levels and saving). */
export const stripAnsi = (text: string) => text.replace(ESCAPE, "");

export const hasAnsi = (text: string) => text.includes("\u001b");
