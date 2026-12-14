import { useEffect, useRef, useState } from "react";
import type { LogData } from "../core/source";
import type { Pane, PaneSignal } from "../core/layout";
import { poses3 } from "../core/geometry";
import { useStudio } from "../store";
import { parents, type3d, withType } from "./fieldObjects";
import { parseConfig, type Asset } from "../../three/advantageScope";

export function RobotSetup({ pane, log, robots, close }: { pane: Pane; log: LogData; robots: Asset[]; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const kind = (s: PaneSignal) => type3d(pane, s, log);
  const current = pane.signals.find((s) => kind(s) === "robot");
  const attached = parents(pane, kind);
  const parts = pane.signals.find((s) => kind(s) === "component" && attached.get(s) === current);
  const poses = log.entries.filter((e) => /^(struct:)?Pose[23]d$/.test(e.type));
  const arrays = log.entries.filter((e) => /^(struct:)?(Pose3d|Transform3d)\[\]$/.test(e.type));
  const match = (list: typeof poses, patterns: RegExp[]) => patterns.map((pattern) => list.find((e) => pattern.test(e.name))).find(Boolean)?.key ?? "";
  const [base, setBase] = useState(current?.id ?? match(poses, [/DriveState\/Pose$/i, /Odometry\/Robot$/i, /(^|\/)(EstimatedPose|RobotPose|Pose|Robot)$/i]));
  const [motion, setMotion] = useState(parts?.id ?? match(arrays, [/Superstructure\/Components$/i, /Robot\/Components$/i, /Sim\/Components$/i, /(^|\/)(Components?|ComponentPoses|MechanismPoses)$/i]));
  const [model, setModel] = useState(String(pane.options?.robot || robots.find((r) => r.team)?.name || robots.find((r) => r.user && parseConfig(r).components?.length)?.name || robots.find((r) => r.user)?.name || ""));
  const asset = robots.find((r) => r.name === model);
  const expected = asset ? parseConfig(asset).components?.length ?? 0 : 0;
  const count = motion ? poses3(log.valueAt(motion, log.end)).length : 0;
  const apply = () => {
    useStudio.getState().updatePane(pane.id, (p) => {
      const robot: PaneSignal = { ...current, id: base, role: "robot", hidden: false };
      const component: PaneSignal = { ...parts, id: motion, role: "points", hidden: false };
      const rest = p.signals.filter((s) => s !== current && s !== parts && s.id !== base && s.id !== motion);
      const signals = [...rest];
      signals.splice(current ? p.signals.indexOf(current) : 0, 0, robot, ...(motion ? [component] : []));
      const updated = withType({ ...p, signals, options: { ...p.options, robot: model, camera: "orbit" } }, robot, "robot", true);
      return motion ? withType(updated, component, "component", true) : updated;
    });
    close();
  };
  return (
    <dialog className="st-modal st-robot-setup" ref={dialog} aria-label="Set up 3D robot" onCancel={close} onKeyDown={(e) => e.stopPropagation()}>
      <div className="st-modal-head"><h2>Set up 3D robot</h2></div>
      <div className="st-modal-body">
        <label>Robot model<select className="st-select" value={model} onChange={(e) => setModel(e.target.value)}>
          <option value="">Default robot</option>
          {robots.map((r) => <option key={r.name} value={r.name}>{parseConfig(r).name ?? r.name}</option>)}
          <option value="box">Simple box</option>
        </select></label>
        <label>Robot position<select className="st-select" value={base} onChange={(e) => setBase(e.target.value)}>
          <option value="">Choose a Pose2d or Pose3d signal</option>
          {poses.map((e) => <option key={e.key} value={e.key}>{e.name}</option>)}
        </select></label>
        <label>Moving parts<select className="st-select" value={motion} onChange={(e) => setMotion(e.target.value)}>
          <option value="">No mechanism motion</option>
          {arrays.map((e) => <option key={e.key} value={e.key}>{e.name}</option>)}
        </select></label>
        <div className="st-lib-note" role="status">
          {!expected ? "For moving parts, select an articulated model in Mayhem desktop. Open the robot code folder containing its Robot_ assets first."
            : !motion ? `This model has ${expected} moving parts. Choose a robot-relative Pose3d[] signal in model order.`
            : count === expected ? `${count === 1 ? "Matched 1 component pose" : `Matched all ${count} component poses`}. Press Play to see motion.`
            : `The last sample has ${count} poses for ${expected} moving parts. Check the array order and length. Parts without poses stay fixed.`}
          {!poses.length && " No robot pose was found in this log."}
        </div>
      </div>
      <div className="st-modal-foot">
        <button className="st-btn" onClick={close}>Cancel</button>
        <button className="st-btn st-btn-primary" disabled={!base} onClick={apply}>Apply setup</button>
      </div>
    </dialog>
  );
}
