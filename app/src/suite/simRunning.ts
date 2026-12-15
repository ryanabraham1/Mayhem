import { useEffect } from "react";
import { create } from "zustand";
import { desktop, invoke } from "./native";

/** Whether Mayhem's live sim is running, in this window or another (review_sim.rs sim_session_running):
 * its robot program serves NetworkTables at 127.0.0.1:5810, so Studio can stream from it. */
const useSim = create<{ running: boolean }>(() => ({ running: false }));

const POLL_MS = 2000;
let watchers = 0;
let timer: ReturnType<typeof setInterval> | undefined;

/** Asks again now: a sim in this window started or stopped. */
export function refreshSimRunning() {
  if (!desktop) return;
  invoke<boolean>("sim_session_running", {}).then(
    (running) => useSim.setState({ running: !!running }),
    () => useSim.setState({ running: false }),
  );
}

/** Whether a live sim is running; asked every 2 s while something shows it. */
export function useSimRunning(): boolean {
  useEffect(() => {
    if (!desktop) return;
    if (watchers++ === 0) {
      refreshSimRunning();
      timer = setInterval(refreshSimRunning, POLL_MS);
    }
    return () => {
      if (--watchers === 0) clearInterval(timer);
    };
  }, []);
  return useSim((s) => s.running);
}
