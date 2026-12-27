import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { LiveSnapshot } from "./core/nt4.ts";
import { useLiveRobot } from "./useLiveRobot";

export interface RobotConfig {
  team: number;
  /** Overrides the address derived from the team number when set. */
  address: string;
}
const KEY = "mayhem.robot.v1";
const defaults: RobotConfig = { team: 3256, address: "" };

function loadConfig(): RobotConfig {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return {
      team:
        Number.isInteger(saved.team) && saved.team > 0 && saved.team < 100000
          ? saved.team
          : defaults.team,
      address: typeof saved.address === "string" ? saved.address : "",
    };
  } catch {
    return defaults;
  }
}

/** Where a team's robot answers: the roboRIO (2026 and earlier) by name first, then SystemCore (2027). */
export function robotAddresses(team: number): { address: string; label: string }[] {
  const te = Math.floor(team / 100),
    am = team % 100;
  return [
    { address: `roborio-${team}-frc.local`, label: "roboRIO by name" },
    { address: `10.${te}.${am}.2`, label: "Robot radio (roboRIO or SystemCore)" },
    { address: "172.22.11.2", label: "roboRIO over USB" },
    { address: "robot.local", label: "SystemCore by name" },
    { address: "172.30.0.1", label: "SystemCore's own WiFi" },
    { address: "172.26.0.1", label: "SystemCore over USB (Windows)" },
    { address: "172.27.0.1", label: "SystemCore over USB (Mac, Linux)" },
  ];
}

function useRobotState() {
  const [config, setConfig] = useState(loadConfig);
  const host = config.address.trim() || robotAddresses(config.team)[0].address;
  const live = useLiveRobot(host);
  const update = useCallback((change: Partial<RobotConfig>) => {
    setConfig((previous) => {
      const next = { ...previous, ...change };
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);
  return useMemo(
    () => ({ config, update, host, live }),
    [config, update, host, live],
  );
}
export type RobotState = ReturnType<typeof useRobotState>;
const RobotContext = createContext<RobotState | null>(null);

export function RobotProvider({ children }: { children: ReactNode }) {
  const value = useRobotState();
  return (
    <RobotContext.Provider value={value}>{children}</RobotContext.Provider>
  );
}
export function useRobot() {
  const value = useContext(RobotContext);
  if (!value) throw new Error("useRobot must be used inside RobotProvider.");
  return value;
}

/** Something from the robot's live values; redraws the caller only when it changes (compared one level deep). */
export function useLive<T>(select: (snapshot: LiveSnapshot) => T): T {
  return useStore(useRobot().live.values, useShallow(select));
}
/** The robot connection's state. */
export const useLiveStatus = () => useLive((l) => l.status);
