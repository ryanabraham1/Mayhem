import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { Pieces, type PieceShape } from "../src/suite/changes/Replay3D";
import { sceneReport } from "../src/three/inspect";

// The live Simulation and the Changes sim proof draw the pieces the robot's sim logs, every frame,
// where it has them: never the field model's own static pieces on top (the robot would seem to
// drive through them), never a piece left behind when the sim moves it.

const IN = 0.0254;
/** AdvantageScope's coral: a tube 11 7/8 in long along x from 0, moved by its config to centre on the pose. */
const coralShape = (): PieceShape => ({
  parts: [{ geometry: new THREE.BoxGeometry(11.875 * IN, 4.5 * IN, 4.5 * IN).translate((11.875 * IN) / 2, 0, 0), material: new THREE.MeshBasicMaterial() }],
  base: new THREE.Matrix4().makeTranslation((-11.875 * IN) / 2, 0, 0),
});
const ball = (d: number): PieceShape => ({ parts: [{ geometry: new THREE.SphereGeometry(d / 2), material: new THREE.MeshBasicMaterial() }], base: new THREE.Matrix4() });
const staged = () => new Map<string, THREE.Object3D>([["coral", new THREE.Group()], ["algae", new THREE.Group()], ["fuel", new THREE.Group()]]);
const scene = (pieces: Pieces, field: Map<string, THREE.Object3D>) => {
  const world = new THREE.Scene();
  world.add(pieces.group);
  for (const [kind, g] of field) (g.name = `staged:${kind}`), world.add(g);
  return world;
};
const NO_OFFSET = new THREE.Vector2();
// A coral standing on end (pitched 90° about y: its x axis straight up), WPILib order x y z qw qx qy qz.
const standing = (x: number, y: number) => [x, y, 0.151, Math.SQRT1_2, 0, -Math.SQRT1_2, 0];

describe("live game pieces", () => {
  it("draws 2025's coral at their logged poses and algae at their points, with the field's own staged ones hidden", () => {
    const field = staged();
    const pieces = new Pieces({ points: coralShape(), pointsKind: "coral", coral: coralShape(), algae: ball(0.406) }, field);
    const world = scene(pieces, field);
    pieces.draw({ coral: new Float32Array([...standing(1.22, 4.03), 3.6, 2, 0.4, 1, 0, 0, 0]), algae: new Float32Array([1.22, 4.03, 0.51]), points: new Float32Array([1.22, 4.03, 0.151, 3.6, 2, 0.4]) }, NO_OFFSET);
    let r = sceneReport(world, NO_OFFSET, 1);
    // The points (Sim/Fuel repeats the coral centres) are not drawn again on top of the coral.
    expect(pieces.counts()).toEqual({ coral: 2, algae: 1, points: 0 });
    expect(r.pieces.coral[0].center.map((v) => +v.toFixed(3))).toEqual([1.22, 4.03, 0.151]);
    expect(r.pieces.coral[0].axis.map((v) => +v.toFixed(3) + 0)).toEqual([0, 0, 1]);
    expect(r.pieces.coral[0].size[0]).toBeCloseTo(11.875 * IN, 4);
    expect(r.pieces.coral[1].axis.map((v) => +v.toFixed(3) + 0)).toEqual([1, 0, 0]);
    expect(r.pieces.algae[0].center.map((v) => +v.toFixed(3))).toEqual([1.22, 4.03, 0.51]);
    expect(r.staged).toEqual({ coral: false, algae: false, fuel: true });

    // The robot knocks the coral over and carries the algae off: the drawn pieces go with them, none stay behind.
    pieces.draw({ coral: new Float32Array([1.5, 4.2, 0.057, 1, 0, 0, 0]), algae: new Float32Array([1.9, 4.1, 0.2]) }, NO_OFFSET);
    r = sceneReport(world, NO_OFFSET, 2);
    expect(pieces.counts()).toEqual({ coral: 1, algae: 1, points: 0 });
    expect(r.pieces.coral[0].center.map((v) => +v.toFixed(3))).toEqual([1.5, 4.2, 0.057]);
    expect(r.pieces.algae[0].center.map((v) => +v.toFixed(3))).toEqual([1.9, 4.1, 0.2]);
    expect(r.staged.coral).toBe(false);
  });

  it("draws the field's offset: pieces stay at their WPILib field places when the scene is centred", () => {
    const pieces = new Pieces({ points: ball(0.15), pointsKind: "fuel" });
    const offset = new THREE.Vector2(8.27, 4.03);
    pieces.draw({ points: new Float32Array([8.27, 4.03, 0.075]) }, offset);
    const world = scene(pieces, new Map());
    expect(sceneReport(world, offset, 1).pieces.fuel[0].center.map((v) => +v.toFixed(3))).toEqual([8.27, 4.03, 0.075]);
    expect(pieces.group.children[0].children[0]).toBeInstanceOf(THREE.InstancedMesh);
    const m = new THREE.Matrix4();
    (pieces.group.children[0].children[0] as THREE.InstancedMesh).getMatrixAt(0, m);
    expect(new THREE.Vector3().setFromMatrixPosition(m).toArray().map((v) => +v.toFixed(3) + 0)).toEqual([0, 0, 0.075]);
  });

  it("2026: draws every logged Fuel and hides the field's own; shows the field's pieces only while nothing is logged", () => {
    const field = staged();
    const pieces = new Pieces({ points: ball(0.15), pointsKind: "fuel" }, field);
    const world = scene(pieces, field);
    pieces.draw({}, NO_OFFSET);
    expect(pieces.counts().points).toBe(0);
    expect(sceneReport(world, NO_OFFSET, 1).staged.fuel).toBe(true);
    const many = new Float32Array(Array.from({ length: 400 }, (_, i) => [1 + (i % 20) * 0.2, 1 + Math.floor(i / 20) * 0.2, 0.075]).flat());
    pieces.draw({ points: many }, NO_OFFSET);
    const r = sceneReport(world, NO_OFFSET, 2);
    expect(r.pieces.fuel).toHaveLength(400);
    expect(r.pieces.fuel[399].center.map((v) => +v.toFixed(3))).toEqual([4.8, 4.8, 0.075]);
    expect(r.pieces.fuel[0].size[0]).toBeCloseTo(0.15, 5);
    expect(r.staged.fuel).toBe(false);
    // All scored or out of play: an empty list draws none (not the field's own again).
    pieces.draw({ points: new Float32Array() }, NO_OFFSET);
    expect(pieces.counts().points).toBe(0);
    expect(sceneReport(world, NO_OFFSET, 3).staged.fuel).toBe(false);
  });
});
