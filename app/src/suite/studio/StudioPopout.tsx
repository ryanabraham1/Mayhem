import { useEffect } from "react";
import { PopoutApp } from "../../studio/PopoutApp";
import type { PopoutTarget } from "../../studio/popout";
import { setWindowOpener } from "../../studio/popout";
import { setVideoHost } from "../../studio/video/videoHost";
import { setCameraHost } from "../../studio/video/cameraHost";
import { desktopCameraHost } from "../cameras";
import { desktop } from "../native";
import { desktopVideoHost, openDesktopWindow } from "./desktopStudio";

/** A Studio pane or dashboard in its own window of the app: on the desktop it downloads videos, plays Orion camera recordings and opens
 * further windows the way the main window does. */
export default function StudioPopout({ target }: { target: PopoutTarget }) {
  useEffect(() => {
    if (!desktop) return;
    setVideoHost(desktopVideoHost);
    setCameraHost(desktopCameraHost);
    setWindowOpener(openDesktopWindow);
    return () => {
      setVideoHost(null);
      setCameraHost(null);
      setWindowOpener(null);
    };
  }, []);
  return <PopoutApp target={target} />;
}
