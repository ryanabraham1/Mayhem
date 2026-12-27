/** The dashboard "Build from this log" makes for a FIRST Driver Station log (or its live data): battery, CPU and robot
 * state with alerts, the console, power, communication and the computers, after AdvantageScope's Driver Station layout. */
import { DSCOMM, dsAlertRoots, isDsConsole, signalAt } from "./dscomm.ts";
import { addPane, autoDashboard, emptyDashboard, PALETTE, type Dashboard, type PaneSignal, type Tile } from "./layout.ts";
import { removeMergePrefix } from "./mergePrefix.ts";
import type { LogData } from "./source.ts";

type Line = [path: string, settings?: Partial<PaneSignal>];
interface GraphSpec {
  title: string;
  left?: Line[];
  right?: Line[];
  discrete?: Line[];
  ranges?: Record<string, number>;
}

const BATTERY: Line = ["Status/Power/Battery", { size: "bold", color: PALETTE[3] }];
const GRAPHS: Record<"overview" | "power" | "communication" | "system", GraphSpec> = {
  overview: {
    title: "Overview",
    left: [BATTERY],
    right: [["Status/Resources/CPU", { color: PALETTE[1] }]],
    discrete: [
      ["Status/DriverStation/RobotState/state"],
      ["Status/Robot/StatusWord/brownout", { discrete: "graph" }],
      ["Status/Robot/WatchdogNotFed", { discrete: "graph" }],
      ["Control/Robot/ControlData/ControlWord/eStop", { discrete: "graph" }],
      ["Control/Robot/ControlData/ControlWord/fmsConnected", { discrete: "graph" }],
    ],
    ranges: { leftMin: 0, leftMax: 20, rightMin: 0, rightMax: 100 },
  },
  power: {
    title: "Power",
    left: [BATTERY],
    right: Array.from({ length: 24 }, (_, i): Line => [`Status/Power/ChannelCurrents/${i}`]),
    discrete: [["Status/Robot/StatusWord/brownout", { discrete: "graph" }]],
  },
  communication: {
    title: "Communication",
    left: [["Status/Timing/PacketTime"], ["Status/Connection/FmsTimes/tripTimeMs"]],
    right: [["Status/Timing/LostPackets"], ["Status/Connection/FmsTimes/lostPackets"]],
    discrete: [["Status/Connection/HasTcpConn"], ["Status/Robot/HasUserCodeReady"], ["Status/DriverStation/Ping/Robot"], ["Status/DriverStation/Ping/Radio"], ["Status/DriverStation/Ping/Fms"]],
  },
  system: {
    title: "CPU, memory and CAN",
    left: [
      ["Status/Resources/CPU"],
      ["Status/DriverStation/DsCpuUtilization"],
      ["Status/DriverStation/DsMemoryUtilization"],
      ["Status/DriverStation/DsBattery"],
      ...Array.from({ length: 5 }, (_, i): Line => [`Status/Resources/CanBusUtilizations/${i}`]),
    ],
    right: [["Status/Resources/FreeMemory"], ["Status/Resources/FreeStorage"]],
  },
};

/** Whether a log holds the Driver Station's data and nothing from the robot. */
export const isDriverStationLog = (log: LogData) => {
  const names = log.entries.map((e) => removeMergePrefix(e.name)).filter((n) => !n.includes("/.schema/"));
  return names.length > 0 && names.every((n) => n.startsWith(`${DSCOMM}/`) || n.startsWith("$"));
};

export function driverStationDashboard(log: LogData, name = "Driver Station"): Dashboard {
  let d = emptyDashboard(name);
  const signals = (lines: Line[] = [], axis: PaneSignal["axis"]): PaneSignal[] =>
    lines.flatMap(([path, settings]) => {
      const id = signalAt(log, `${DSCOMM}/${path}`);
      return id ? [{ ...settings, id, axis }] : [];
    });
  const add = (kind: "graph" | "console", signals: PaneSignal[], spec?: GraphSpec): string[] => {
    if (!signals.length) return [];
    const r = addPane(d, kind, { title: spec?.title, signals });
    r.pane.options = spec?.ranges;
    d = r.dashboard;
    return [r.pane.id];
  };
  const graph = (spec: GraphSpec, extra: PaneSignal[] = []) => add("graph", [...signals(spec.left, "left"), ...signals(spec.right, "right"), ...signals(spec.discrete, "discrete"), ...extra], spec);
  const alerts = dsAlertRoots(log).map((id): PaneSignal => ({ id, axis: "discrete", discrete: "alerts" }));
  const console = log.entries.filter((e) => isDsConsole(e.name)).map((e) => ({ id: e.key }));
  // What the match looked like on top, the details side by side under it.
  const rows = [
    [...graph(GRAPHS.overview, alerts), ...add("console", console)],
    [...graph(GRAPHS.power), ...graph(GRAPHS.communication), ...graph(GRAPHS.system)],
  ];
  const split = (dir: "row" | "column", tiles: Tile[]): Tile | null =>
    tiles.length < 2 ? (tiles[0] ?? null) : { type: "split", dir, children: tiles, sizes: tiles.map(() => 1 / tiles.length) };
  const across = rows.map((ids) => split("row", ids.map((pane) => ({ type: "pane", pane })))).filter((t) => t !== null);
  d = { ...d, root: split("column", across) };
  return d;
}

/** The dashboard "Build from this log" makes: the Driver Station's for its own logs, else the robot's. */
export const dashboardFor = (log: LogData, name?: string) =>
  isDriverStationLog(log) ? driverStationDashboard(log, name) : autoDashboard(log.entries.map((e) => ({ id: e.key, name: e.name, type: e.type })), name);
