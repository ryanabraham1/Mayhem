import { useEffect } from "react";
import { PopoutApp } from "../../studio/PopoutApp";
import type { PopoutTarget } from "../../studio/popout";
import { setWindowOpener } from "../../studio/popout";
import { setVideoHost } from "../../studio/video/videoHost";
import { desktop } from "../native";
import { desktopVideoHost, openDesktopWindow } from "./desktopStudio";

/** A Studio pane or dashboard in its own window of the app: on the desktop it downloads videos and opens
 * further windows the way the main window does. */
export default function StudioPopout({ target }: { target: PopoutTarget }) {
  useEffect(() => {
    if (!desktop) return;
    setVideoHost(desktopVideoHost);
    setWindowOpener(openDesktopWindow);
    return () => {
      setVideoHost(null);
      setWindowOpener(null);
    };
  }, []);
  return <PopoutApp target={target} />;
}
