import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import App from "./suite/SuiteApp";
import { SuiteErrorBoundary } from "./suite/SuiteErrorBoundary";
import { popoutTarget } from "./studio/popout";
import { watchPalette } from "./palette";
import "./styles.css";
import { applyMotionSetting } from "./motion";

applyMotionSetting();

watchPalette();

// A Studio pane popped out into its own window (studio/popout.ts) shows only that pane.
const popout = popoutTarget();
const StudioPopout = lazy(() => import("./suite/studio/StudioPopout"));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SuiteErrorBoundary>
      {popout ? (
        <Suspense fallback={null}>
          <StudioPopout target={popout} />
        </Suspense>
      ) : (
        <App />
      )}
    </SuiteErrorBoundary>
  </StrictMode>,
);

