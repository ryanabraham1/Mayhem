import { useStudio } from "../store";
import type { CameraHost } from "./cameraHost";
import { logClock, pairCameras } from "./cameraSync";

/** After a log opens: when Orion camera recordings go with it and no dashboard has a Cameras view yet, adds
 * one to the dashboard on screen, so a match's cameras show without looking for them. Once any dashboard has
 * one, the person decides where it goes. Returns how many cameras go with the log. */
export async function showCamerasFor(host: CameraHost): Promise<number> {
  const log = useStudio.getState().log;
  if (!log) return 0;
  const recordings = await host.list().catch(() => []);
  const s = useStudio.getState();
  if (s.log !== log) return 0;
  const count = pairCameras(logClock(log), recordings).length;
  const anywhere = s.workspace.dashboards.some((d) => Object.values(d.panes).some((p) => p.kind === "cameras"));
  if (count && !anywhere) s.addPane("cameras");
  return count;
}
