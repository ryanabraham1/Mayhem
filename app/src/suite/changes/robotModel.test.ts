import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { articulate, placeComponent, teamRobot, type Asset } from "./Replay3D";
import { projectRobot } from "../../three/advantageScope.ts";

const robot = (name: string, dir: string, team = false): Asset => ({ kind: "robot", name, dir, config: "{}", models: ["model.glb"], team });
// What ascope_assets lists: the open project's robot code first (team), then AdvantageScope's folders.
const shooterInUserAssets = robot("Robot_Shooter2026", "/home/me/.config/AdvantageScope/userAssets/Robot_Shooter2026");
const stock = robot("Robot_KitBot", "/home/me/.config/AdvantageScope/autoAssets/Robot_KitBot");
const arm = robot("Robot_Arm", "/repos/arm/tools/sim/advantagescope/Robot_Arm", true);

describe("the 3D robot is the open project's", () => {
  it("uses the model the project's robot code commits", () => {
    expect(teamRobot([arm, shooterInUserAssets, stock], "/repos/arm")).toBe(arm);
    expect(projectRobot([{ ...arm, user: true }, { ...shooterInUserAssets, user: true }], "/repos/arm")?.name).toBe("Robot_Arm");
  });

  it("never shows another robot from AdvantageScope's userAssets for a project whose code has none", () => {
    expect(teamRobot([shooterInUserAssets, stock], "/repos/arm")).toBeUndefined();
    expect(projectRobot([{ ...shooterInUserAssets, user: true }, stock], "/repos/arm")).toBeUndefined();
  });

  it("falls back to userAssets only with no robot code at all", () => {
    expect(teamRobot([shooterInUserAssets, stock], "")).toBe(shooterInUserAssets);
    expect(projectRobot([{ ...shooterInUserAssets, user: true }, stock], "")?.name).toBe("Robot_Shooter2026");
  });
});

describe("a robot model's moving parts", () => {
  // A shooter mounted 0.6 m up: zeroed, its joint sits at the robot's origin (on the floor).
  const cad = { p: new THREE.Vector3(0, 0, 0), q: new THREE.Quaternion() };
  const zeroed = { p: new THREE.Vector3(0, 0, -0.6), q: new THREE.Quaternion() };
  const worldZ = (group: THREE.Object3D) => {
    group.updateMatrixWorld(true);
    return new THREE.Vector3().setFromMatrixPosition(group.children[0].matrixWorld).z;
  };

  it("stay where the CAD has them when the robot code gives no pose for them", () => {
    const shooter = articulate(new THREE.Object3D(), cad, zeroed);
    expect(worldZ(shooter)).toBeCloseTo(0);
    placeComponent(shooter, undefined);
    // The part's own CAD place (offset 0 from the model), not its joint dropped to the floor (-0.6).
    expect(worldZ(shooter)).toBeCloseTo(0);
  });

  it("move to the logged pose, and back to the CAD place when the pose stops", () => {
    const shooter = articulate(new THREE.Object3D(), cad, zeroed);
    placeComponent(shooter, { p: [0, 0, 0.6], q: [0, 0, 0, 1] });
    expect(worldZ(shooter)).toBeCloseTo(0);
    placeComponent(shooter, { p: [0, 0, 0.8], q: [0, 0, 0, 1] });
    expect(worldZ(shooter)).toBeCloseTo(0.2);
    placeComponent(shooter, undefined);
    expect(worldZ(shooter)).toBeCloseTo(0);
  });
});
