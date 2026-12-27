import { useEffect, useMemo, useRef } from "react";
import { StudioApp } from "../../studio/StudioApp";
import type { StudioHost } from "../../studio/commands";
import { useStudio } from "../../studio/store";
import { readStoredLog, useLogLibrary } from "../logLibrary";
import { desktop, nativeRead } from "../native";
import { showLogsPage, useStudioLink } from "./studioLink";
import { dashboardRequest, loadSyncConfig, teamSite } from "../logSync";
import { useRobot } from "../robot";
import { robotAddress } from "../../studio/core/nt4";
import { dsPartner } from "../../studio/core/convert";
import { convertHootOnDesktop, CtreLicenseDialog } from "./hoot";
import { desktopVideoHost, openDesktopWindow } from "./desktopStudio";
import { desktopCameraHost } from "../cameras";
import { showCamerasFor } from "../../studio/video/cameraPane";
import { useSimRunning } from "../simRunning";

/** Studio inside the app: logs from the app's library and, on the desktop, from disk. */
export default function StudioPage() {
  const { logs, updateLog, sync } = useLogLibrary();
  const logsRef = useRef(logs);
  logsRef.current = logs;
  /** Queues a library log for the team upload (the Logs page's upload queue sends it) and waits until it is up. */
  const uploadAndWait = async (id: string) => {
    const site = loadSyncConfig().site;
    await updateLog(id, { upload: "queued", uploadSite: site, retryAt: 0 });
    for (const started = Date.now(); Date.now() - started < 10 * 60_000; ) {
      await new Promise((r) => setTimeout(r, 250));
      const now = logsRef.current.find((l) => l.id === id);
      if (now?.upload === "uploaded") return { id, site: teamSite(now.uploadSite ?? site) };
      if (now?.upload === "error") throw new Error(now.uploadError ?? "The upload failed.");
    }
    throw new Error("The upload is taking too long; it keeps going on the Logs page.");
  };
  const pending = useStudioLink((s) => s.pending);
  const { host: robot, update: updateRobot } = useRobot();
  const simRunning = useSimRunning();
  const simRequested = useStudioLink((s) => s.simRequested);
  const host = useMemo<StudioHost>(
    () => ({
      robot,
      simRunning,
      // Studio's shorthands (a team number, "sim") become a plain address the Robot page can connect to.
      // The same robot under another spelling changes nothing, so the Robot page's connection stays up.
      setRobot: (address) => {
        const same = (a: string, b: string) => {
          const x = robotAddress(a),
            y = robotAddress(b);
          return x.host === y.host && x.port === y.port;
        };
        if (same(address, robot)) return;
        const at = robotAddress(address);
        const shorthand = /^(\d{1,5}|sim|simulator)(:\d+)?$/i.test(address.trim());
        updateRobot({ address: !shorthand ? address.trim() : at.port === 5810 ? at.host : `${at.host}:${at.port}` });
      },
      openLogs: showLogsPage,
      library: () => logs.filter((l) => !l.archived).map((l) => ({ id: l.id, name: l.name, duration: l.summary?.duration, importedAt: new Date(l.added).toISOString(), folder: l.teamFolder })),
      openLibraryLog: async (id) => {
        const log = logs.find((l) => l.id === id);
        if (!log) throw new Error(`No log ${id} in the library.`);
        await useStudio.getState().openBuffer(log.name, await readStoredLog(log));
        if (desktop) void showCamerasFor(desktopCameraHost);
      },
      // "Copy link": a library log uploaded to the team has a team-site link; one that isn't can be uploaded first.
      teamLog: () => {
        const name = useStudio.getState().log?.name;
        const log = logs.find((l) => l.name === name && !l.archived) ?? logs.find((l) => l.name === name);
        if (!log) return { reason: "This log isn't in the library. Import it on the Logs page to share a link to it." };
        if (log.upload === "uploaded") return { id: log.id, site: teamSite(log.uploadSite ?? loadSyncConfig().site) };
        if (!desktop || !log.nativePath) return { reason: "Only the desktop app uploads logs to the team." };
        if (!sync.signedIn) return { reason: "Sign in with 3256 Tools on the Logs page (Team cloud) to upload this log and share a link." };
        return { name: log.name, upload: () => uploadAndWait(log.id) };
      },
      readLibraryLog: async (id) => {
        const log = logs.find((l) => l.id === id);
        if (!log) throw new Error(`No log ${id} in the library.`);
        return { name: log.name, buffer: await readStoredLog(log) };
      },
      ...(desktop
        ? {
            dashboards: { request: dashboardRequest, site: loadSyncConfig().site },
            convertHoot: convertHootOnDesktop,
            video: desktopVideoHost,
            cameras: desktopCameraHost,
            openWindow: openDesktopWindow,
            // A file on disk with its Driver Station partner, if any: the files of one log.
            readPath: async (path: string) => {
              const partner = dsPartner(path);
              const extra = partner ? await nativeRead(partner).then((buffer) => [{ name: partner.split(/[\\/]/).pop() ?? partner, buffer }], () => []) : [];
              return [{ name: path.split(/[\\/]/).pop() ?? path, buffer: await nativeRead(path) }, ...extra];
            },
            openPath: async (path: string) => {
              // A Driver Station .dslog opens with its .dsevents beside it (and the reverse), as AdvantageScope does.
              const partner = dsPartner(path);
              const extra = partner ? await nativeRead(partner).then((buffer) => [{ name: partner.split(/[\\/]/).pop() ?? partner, buffer }], () => []) : [];
              await useStudio.getState().openBuffer(path.split(/[\\/]/).pop() ?? path, await nativeRead(path), extra);
            },
          }
        : {}),
    }),
    [logs, robot, updateRobot, simRunning, sync.signedIn],
  );
  // Asked to watch the app's simulation (the Simulation page, or a window opened for it): connect once it runs.
  useEffect(() => {
    if (!simRequested || !simRunning) return;
    useStudioLink.setState({ simRequested: 0 });
    if (!useStudio.getState().live) useStudio.getState().connectLive("sim", { source: "nt" });
  }, [simRequested, simRunning]);
  // The shell names the open log beside its file status.
  useEffect(() => {
    const name = (log: { name: string } | null) => useStudioLink.setState({ openLog: log?.name ?? null });
    name(useStudio.getState().log);
    const off = useStudio.subscribe((st, prev) => st.log !== prev.log && name(st.log));
    return () => {
      off();
      useStudioLink.setState({ openLog: null });
    };
  }, []);
  useEffect(() => {
    if (!pending) return;
    useStudioLink.setState({ pending: null });
    host.openLibraryLog?.(pending).catch((e) => useStudio.setState({ error: e instanceof Error ? e.message : String(e) }));
  }, [pending, host]);
  return (
    <>
      <StudioApp host={host} />
      <CtreLicenseDialog />
    </>
  );
}
