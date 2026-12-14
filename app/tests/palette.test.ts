import { describe, expect, it } from "vitest";
import { accents, customVars, DEFAULT_CUSTOM, formatCustom, paletteVars, parseCustom } from "../src/palette";

const hex = /^#[0-9a-f]{6}$/;
const luminance = (c: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const s = parseInt(c.slice(i, i + 2), 16) / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

describe("palette", () => {
  it("gives every theme plain hex colors in both modes, since canvases and three.js read them", () => {
    for (const accent of accents)
      for (const dark of [false, true]) {
        for (const [name, value] of Object.entries(paletteVars(accent, dark, DEFAULT_CUSTOM))) expect(value, `${accent} ${dark} ${name}`).toMatch(hex);
      }
  });

  it("leaves Neutral's surfaces gray and tints a colored preset's", () => {
    const gray = paletteVars("Neutral", true)["--mx-surface"];
    expect(gray.slice(1, 3)).toBe(gray.slice(3, 5));
    expect(paletteVars("Rose", true)["--mx-surface"]).not.toBe(gray);
  });

  it("reads and writes the Custom theme's four colors, and ignores anything else", () => {
    const theme = { light: { background: "#ffffff", accent: "#123456" }, dark: { background: "#000000", accent: "#abcdef" } };
    expect(parseCustom(formatCustom(theme))).toEqual(theme);
    expect(formatCustom(parseCustom("#22aa44,#9cd9ab"))).toBe(DEFAULT_CUSTOM);
    expect(formatCustom(parseCustom(null))).toBe(DEFAULT_CUSTOM);
    expect(parseCustom("#ffffff,nope,#000000,#abcdef").light.accent).toBe(parseCustom(DEFAULT_CUSTOM).light.accent);
  });

  it("derives readable text and accents from any background and accent, like T3 Code", () => {
    for (const [background, accent] of [["#fbf7f4", "#c2571a"], ["#1c1613", "#e8834a"], ["#22aa44", "#9cd9ab"], ["#101820", "#202a40"], ["#ffffff", "#ffee88"]]) {
      const v = customVars({ background, accent });
      expect(v["--mx-surface"]).toBe(background);
      expect(v["--mx-color"]).toBe(accent);
      expect(contrast(v["--mx-ink"], background), `ink on ${background}`).toBeGreaterThanOrEqual(6.9);
      expect(contrast(v["--mx-muted"], background), `muted on ${background}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(v["--mx-highlight"], background), `accent text on ${background}`).toBeGreaterThanOrEqual(4.4);
      expect(contrast(v["--mx-on-accent"], accent), `button text on ${accent}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("steps surfaces toward contrast: darker lines on a light background, lighter on a dark one", () => {
    const light = customVars({ background: "#fbf7f4", accent: "#c2571a" });
    const dark = customVars({ background: "#1c1613", accent: "#e8834a" });
    expect(luminance(light["--mx-line-strong"])).toBeLessThan(luminance(light["--mx-surface"]));
    expect(luminance(dark["--mx-line-strong"])).toBeGreaterThan(luminance(dark["--mx-surface"]));
  });
});
