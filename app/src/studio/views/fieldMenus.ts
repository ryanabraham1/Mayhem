// The pane-menu entries the 2D and 3D fields share: AdvantageScope's coordinate-system preference (with a
// pane's own origin, kept from before the preference), and its 3D rendering preferences.
import type { Pane } from "../core/layout.ts";
import type { MenuItem } from "../Menu";
import { useStudio } from "../store";
import { COORDINATE_CHOICES, RENDER_CHOICES, usePrefs } from "../prefs";
import type { CoordinateSystem } from "./coordinates.ts";

/** A pane's own origin: what the 2D field offered before the coordinate system was a preference. */
export const PANE_ORIGINS: { id: CoordinateSystem; label: string }[] = [
  { id: "wall-blue", label: "Blue alliance wall" },
  { id: "wall-red", label: "Red alliance wall" },
  { id: "wall-alliance", label: "Robot's alliance wall" },
  { id: "center-red", label: "Field center, red's view" },
  { id: "center-rotated", label: "Field center, rotated" },
];

type Sub = (items: MenuItem[]) => () => void;

/** "Coordinate system: …": the Studio preference every field shares, or this pane's own origin. */
export function coordinateMenuItem(pane: Pane, sub: Sub): MenuItem {
  const update = (options: Record<string, string>) => useStudio.getState().updatePane(pane.id, (p) => ({ ...p, options: { ...p.options, ...options } }));
  const pref = usePrefs.getState().coordinateSystem;
  const own = PANE_ORIGINS.find((o) => o.id === pane.options?.origin);
  return {
    label: `Coordinate system: ${own ? `${own.label} (this pane)` : COORDINATE_CHOICES.find((c) => c.id === pref)?.label}`,
    hint: "›",
    run: sub([
      ...COORDINATE_CHOICES.map((c) => ({
        label: c.label,
        checked: !own && pref === c.id,
        run: () => {
          usePrefs.getState().set({ coordinateSystem: c.id });
          if (own) update({ origin: "auto" });
        },
      })),
      { separator: true } as const,
      ...PANE_ORIGINS.map((o) => ({ label: `This pane only: ${o.label.toLowerCase()}`, checked: own?.id === o.id, run: () => update({ origin: o.id }) })),
    ]),
  };
}

/** AdvantageScope's 3D preferences: the rendering mode on mains and on battery, and antialiasing. */
export function renderMenuItems(sub: Sub): MenuItem[] {
  const prefs = usePrefs.getState();
  const label = (id: string) => RENDER_CHOICES.find((c) => c.id === id)?.label ?? "Same as plugged in";
  return [
    {
      label: `3D rendering: ${label(prefs.render3d)}`,
      hint: "›",
      run: sub(RENDER_CHOICES.map((c) => ({ label: c.label, checked: prefs.render3d === c.id, run: () => usePrefs.getState().set({ render3d: c.id }) }))),
    },
    {
      label: `3D rendering on battery: ${label(prefs.render3dBattery)}`,
      hint: "›",
      run: sub([
        { label: "Same as plugged in", checked: prefs.render3dBattery === "", run: () => usePrefs.getState().set({ render3dBattery: "" }) },
        ...RENDER_CHOICES.map((c) => ({ label: c.label, checked: prefs.render3dBattery === c.id, run: () => usePrefs.getState().set({ render3dBattery: c.id }) })),
      ]),
    },
    { label: "Antialiasing", checked: prefs.antialias, run: () => usePrefs.getState().set({ antialias: !prefs.antialias }) },
  ];
}
