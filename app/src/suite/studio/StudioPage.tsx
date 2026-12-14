import { useEffect, useMemo } from "react";
import { StudioApp } from "../../studio/StudioApp";
import type { StudioHost } from "../../studio/commands";
import { useStudio } from "../../studio/store";
import { useLogLibrary } from "../logLibrary";
import { readLog } from "../storage";
import { desktop, nativeRead } from "../native";
import { useStudioLink } from "./studioLink";

/** Studio inside the app: logs from the app's library and, on the desktop, from disk. */
export default function StudioPage() {
  const { logs } = useLogLibrary();
  const pending = useStudioLink((s) => s.pending);
  const host = useMemo<StudioHost>(
    () => ({
      library: () => logs.filter((l) => !l.archived).map((l) => ({ id: l.id, name: l.name, duration: l.summary?.duration, importedAt: new Date(l.added).toISOString() })),
      openLibraryLog: async (id) => {
        const log = logs.find((l) => l.id === id);
        if (!log) throw new Error(`No log ${id} in the library.`);
        await useStudio.getState().openBuffer(log.name, await readLog(id));
      },
      ...(desktop
        ? {
            openPath: async (path: string) => {
              await useStudio.getState().openBuffer(path.split(/[\\/]/).pop() ?? path, await nativeRead(path));
            },
          }
        : {}),
    }),
    [logs],
  );
  useEffect(() => {
    if (!pending) return;
    useStudioLink.setState({ pending: null });
    host.openLibraryLog?.(pending).catch(() => undefined);
  }, [pending, host]);
  return <StudioApp host={host} />;
}
