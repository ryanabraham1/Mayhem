import { useState, type CSSProperties } from "react";
import { accents, formatCustom, isHexColor, mix, paletteVars, parseCustom, themeSwatch, type Accent, type CustomTheme } from "../../palette";
import { Segmented } from "../ui";
import type { ThemeChoice } from "./theme";

const modes: { value: ThemeChoice; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

/** A tiny window drawn in a theme's light or dark colors: sidebar, two lines of text and a button. */
function Window({ accent, custom, dark }: { accent: Accent; custom: string; dark: boolean }) {
  return (
    <span className="mx-theme-window" data-dark={dark} style={paletteVars(accent, dark, custom) as CSSProperties}>
      <span className="mx-theme-window-side"><i /></span>
      <span className="mx-theme-window-main">
        <i />
        <i />
        <b />
      </span>
    </span>
  );
}

function ModePreview({ mode, accent, custom }: { mode: ThemeChoice; accent: Accent; custom: string }) {
  return (
    <span className="mx-theme-preview" aria-hidden="true">
      <Window accent={accent} custom={custom} dark={mode === "dark"} />
      {mode === "system" && (
        <span className="mx-theme-preview-half">
          <Window accent={accent} custom={custom} dark />
        </span>
      )}
    </span>
  );
}

/** Two shaded balls: a preset's light and deep tones, or the Custom theme's background and accent. */
function Orbs({ accent, custom, dark }: { accent: Accent; custom: string; dark: boolean }) {
  const { light: highlight, deep: color } = themeSwatch(accent, custom, dark);
  return (
    <span className="mx-theme-orbs" aria-hidden="true">
      <i style={{ background: `radial-gradient(circle at 34% 28%, #ffffff 0%, ${highlight} 48%, ${mix(color, highlight, 0.45)} 100%)` }} />
      <i style={{ background: `radial-gradient(circle at 34% 28%, ${highlight} 0%, ${color} 52%, ${mix("#000000", color, 0.4)} 100%)` }} />
    </span>
  );
}

/** Settings, Appearance: light/dark/system as preview cards, then the theme color as cards with two orbs each. */
export function ThemePicker({
  theme,
  setTheme,
  accent,
  setAccent,
  customColor,
  setCustomColor,
}: {
  theme: ThemeChoice;
  setTheme: (t: ThemeChoice) => void;
  accent: Accent;
  setAccent: (a: Accent) => void;
  customColor: string;
  setCustomColor: (color: string) => void;
}) {
  const dark = document.documentElement.dataset.theme === "dark";
  return (
    <div className="mx-theme-picker">
      <h3 id="mx-theme-mode">Theme</h3>
      <div className="mx-theme-modes" role="group" aria-labelledby="mx-theme-mode">
        {modes.map((m) => (
          <button key={m.value} type="button" className="mx-theme-card" aria-pressed={theme === m.value} onClick={() => setTheme(m.value)}>
            <ModePreview mode={m.value} accent={accent} custom={customColor} />
            <span className="mx-theme-card-name">{m.label}</span>
          </button>
        ))}
      </div>
      <h3 id="mx-theme-color">Theme color</h3>
      <div className="mx-theme-colors" role="group" aria-labelledby="mx-theme-color">
        {accents.map((a) => (
          <button key={a} type="button" className="mx-theme-card" aria-pressed={accent === a} onClick={() => setAccent(a)}>
            <Orbs accent={a} custom={customColor} dark={dark} />
            <span className="mx-theme-card-name">{a}</span>
          </button>
        ))}
      </div>
      {accent === "Custom" && <CustomEditor value={customColor} onChange={setCustomColor} dark={dark} />}
    </div>
  );
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (color: string) => void }) {
  const [text, setText] = useState(value);
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    setText(value);
  }
  return (
    <div className="mx-theme-field">
      <input type="color" aria-label={label} value={value} onChange={(e) => onChange(e.target.value.toLowerCase())} />
      <span>{label}</span>
      <input
        type="text"
        aria-label={`${label} hex`}
        value={text}
        spellCheck={false}
        onChange={(e) => {
          setText(e.target.value);
          const hex = e.target.value.trim().toLowerCase();
          const full = hex.startsWith("#") ? hex : `#${hex}`;
          if (isHexColor(full)) onChange(full);
        }}
      />
    </div>
  );
}

/** The Custom theme: a background and an accent for each of light and dark mode. Everything else is derived from them. */
function CustomEditor({ value, onChange, dark }: { value: string; onChange: (value: string) => void; dark: boolean }) {
  const [mode, setMode] = useState<"light" | "dark">(dark ? "dark" : "light");
  const theme = parseCustom(value);
  const set = (key: "background" | "accent", color: string) => {
    const next: CustomTheme = { ...theme, [mode]: { ...theme[mode], [key]: color } };
    onChange(formatCustom(next));
  };
  return (
    <div className="mx-theme-custom">
      <Segmented<"light" | "dark">
        label="Custom colors for"
        value={mode}
        onChange={setMode}
        options={[
          { value: "light", label: "Light colors" },
          { value: "dark", label: "Dark colors" },
        ]}
      />
      <ColorField label="Background" value={theme[mode].background} onChange={(c) => set("background", c)} />
      <ColorField label="Accent" value={theme[mode].accent} onChange={(c) => set("accent", c)} />
      <p className="mx-help">Surfaces, lines and text are worked out from these two so they stay readable.</p>
    </div>
  );
}
