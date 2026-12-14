// Which of AdvantageScope's 3D rendering modes is in use: the preference for mains power, or the one for
// battery while the computer runs on its battery (where the browser can tell: navigator.getBattery).
import { useEffect, useState } from "react";
import { usePrefs, type RenderMode } from "../prefs";

interface Battery extends EventTarget {
  charging: boolean;
}

/** The mode in use: the battery one when on battery and one is set, else the mains one. */
export const renderModeFor = (mains: RenderMode, battery: RenderMode | "", onBattery: boolean): RenderMode => (onBattery && battery ? battery : mains);

/** True while the computer runs on its battery; false where the browser cannot tell. */
export function useOnBattery() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const nav = navigator as Navigator & { getBattery?: () => Promise<Battery> };
    if (typeof nav.getBattery !== "function") return;
    let battery: Battery | undefined;
    let gone = false;
    const update = () => battery && setOn(!battery.charging);
    nav
      .getBattery()
      .then((b) => {
        if (gone) return;
        battery = b;
        update();
        b.addEventListener("chargingchange", update);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      battery?.removeEventListener("chargingchange", update);
    };
  }, []);
  return on;
}

/** The 3D rendering mode in use now, and whether the battery picked it. */
export function useRenderMode() {
  const mains = usePrefs((p) => p.render3d);
  const battery = usePrefs((p) => p.render3dBattery);
  const onBattery = useOnBattery();
  return { mode: renderModeFor(mains, battery, onBattery), onBattery };
}
