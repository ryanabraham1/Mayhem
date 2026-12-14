import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { WebStudio } from "./WebStudio";
import { studioStatus } from "../commands";
import { version } from "../../../package.json";
import { popoutTarget } from "../popout";
import { watchPalette } from "../../palette";
import "./web.css";

watchPalette();

// A pane popped out into its own window (../popout.ts) shows only that pane.
const popout = popoutTarget();
const PopoutApp = lazy(() => import("../PopoutApp").then((m) => ({ default: m.PopoutApp })));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {popout ? (
      <Suspense fallback={null}>
        <PopoutApp target={popout} />
      </Suspense>
    ) : (
      <WebStudio />
    )}
  </StrictMode>,
);

// Agents reach a web Studio only when someone turns the bridge on for this browser
// (localStorage "mayhem.agent-bridge" = "on"); it is never on by default here.
let bridge = false;
try {
  bridge = localStorage.getItem("mayhem.agent-bridge") === "on";
} catch {
  /* storage blocked: stays off */
}
if (bridge) void import("../../control/bridge").then(({ startBridge }) => startBridge({ app: "Mayhem Studio (web)", version, status: studioStatus }));
