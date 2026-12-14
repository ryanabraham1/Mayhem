import { CirclePlus } from "lucide-react";
import type { LogData } from "../core/source.ts";
import { useStudio } from "../store";
import { openMenuAt, type MenuItem } from "../Menu";

/** One group of signals an empty view can take: a heading and which signal types belong to it. */
export interface SignalGroup {
  heading: string;
  match: RegExp;
  /** Said in the picker when the log has none of these. */
  none: string;
}

const MAX_PER_GROUP = 40;

/** The log's signals that fit each group, by name. */
export function compatibleSignals(log: LogData, groups: SignalGroup[]): { group: SignalGroup; ids: { id: string; name: string; type: string }[] }[] {
  return groups.map((group) => ({
    group,
    ids: log.entries
      .filter((e) => group.match.test(e.type))
      .map((e) => ({ id: e.key, name: e.name, type: e.type }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  }));
}

/** The picker's menu: each group's signals under its heading, the first group first. */
export function signalPickerMenu(log: LogData, groups: SignalGroup[], pick: (id: string) => void): MenuItem[] {
  const items: MenuItem[] = [];
  for (const { group, ids } of compatibleSignals(log, groups)) {
    if (items.length) items.push({ separator: true });
    items.push({ heading: group.heading });
    if (!ids.length) items.push({ label: group.none, disabled: true, run: () => undefined });
    for (const s of ids.slice(0, MAX_PER_GROUP)) items.push({ label: s.name, title: `${s.name} (${s.type.replace(/^struct:/, "")})`, run: () => pick(s.id) });
    if (ids.length > MAX_PER_GROUP) items.push({ label: `${ids.length - MAX_PER_GROUP} more: search the Signals list`, disabled: true, run: () => undefined });
  }
  return items;
}

/**
 * An empty view's call to action, below its drawing so it never covers it: drop signals anywhere on the pane,
 * or click (Enter) for a picker of the signals this view can show. Narrow panes say just "Choose signals".
 */
export function AssignFooter({ text, groups, pick }: { text: string; groups: SignalGroup[]; pick: (id: string) => void }) {
  const log = useStudio((s) => s.log);
  return (
    <div className="st-assign">
      <button
        type="button"
        className="st-assign-btn"
        aria-haspopup="menu"
        disabled={!log}
        onClick={(e) => log && openMenuAt(e.currentTarget, signalPickerMenu(log, groups, pick))}
      >
        <CirclePlus size={15} aria-hidden />
        <span className="st-assign-long">{text}</span>
        <span className="st-assign-short">Choose signals</span>
      </button>
    </div>
  );
}

export const POSE_GROUPS: SignalGroup[] = [
  { heading: "Poses", match: /^struct:Pose[23]d$/, none: "No Pose2d or Pose3d signals in this log" },
  { heading: "Pose arrays (trajectories)", match: /^struct:Pose[23]d\[\]$/, none: "No pose arrays in this log" },
];

export const SWERVE_GROUPS: SignalGroup[] = [
  { heading: "Module states", match: /SwerveModule(State|Velocity|Position)\[\]$/, none: "No SwerveModuleState[] signals in this log" },
  { heading: "Optional: rotation or chassis speeds", match: /^struct:(Rotation2d|Rotation3d|Pose2d|Pose3d|ChassisSpeeds|ChassisVelocities)$/, none: "No rotations or chassis speeds in this log" },
];
