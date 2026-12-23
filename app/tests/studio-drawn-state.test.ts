// @vitest-environment node
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { DrawnState } from "../src/studio/views/drawnState.ts";

describe("what the 3D field last drew", () => {
  const material = new THREE.MeshStandardMaterial({ color: "#ff0000" });
  const robot = new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(), material));
  const pieces = new THREE.InstancedMesh(new THREE.SphereGeometry(), new THREE.MeshStandardMaterial(), 16);
  pieces.count = 2;
  pieces.setColorAt(0, new THREE.Color("white"));
  const arrows = new LineSegments2(new LineSegmentsGeometry().setPositions(new Float32Array(24)), new LineMaterial({ linewidth: 2 }));
  arrows.geometry.instanceCount = 2;
  const frustum = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial());
  frustum.matrixAutoUpdate = false;
  const objects = [robot, pieces, arrows, frustum];
  const view = [1, 2, 3];

  it("is unchanged until something seen moves, changes its look, comes or goes", () => {
    const drawn = new DrawnState();
    expect(drawn.changed(objects, view)).toBe(true);
    expect(drawn.changed(objects, view)).toBe(false);
    const lines = (arrows.geometry.getAttribute("instanceStart") as THREE.InterleavedBufferAttribute).data.array;
    const changes: Record<string, () => void> = {
      "the robot moves": () => (robot.position.x += 0.01),
      "a part of the robot turns": () => robot.children[0].rotateZ(0.1),
      "a color": () => material.color.set("#0000ff"),
      "a ghost fades": () => (material.opacity = 0.2),
      "a piece moves": () => pieces.setMatrixAt(1, new THREE.Matrix4().makeTranslation(1, 0, 0)),
      "a piece's color": () => pieces.setColorAt(1, new THREE.Color("green")),
      "one piece less": () => (pieces.count = 1),
      "an arrow": () => (lines[7] = 4),
      "a camera's frustum": () => frustum.matrix.makeTranslation(0, 0, 1),
      "a pose that is not a number": () => (robot.position.y = NaN),
      hidden: () => (robot.visible = false),
      "the camera": () => (view[0] = 9),
      "an object leaves": () => objects.pop(),
    };
    for (const [what, change] of Object.entries(changes)) {
      change();
      expect(drawn.changed(objects, view), what).toBe(true);
      expect(drawn.changed(objects, view), what).toBe(false);
    }
  });

  it("doesn't take rounding for movement, but small steps add up", () => {
    const drawn = new DrawnState();
    drawn.changed([], [13.508648934281451]);
    expect(drawn.changed([], [13.508648934281444])).toBe(false);
    let steps = 0;
    for (let x = 13.508648934281444; steps < 100; steps++) if (drawn.changed([], [(x += 1e-7)])) break;
    expect(steps).toBeGreaterThan(5);
    expect(steps).toBeLessThan(12);
  });

  it("ignores what isn't drawn: hidden objects and buffer room past the count", () => {
    const drawn = new DrawnState();
    drawn.changed([robot, pieces], view);
    pieces.setMatrixAt(5, new THREE.Matrix4().makeTranslation(1, 0, 0));
    robot.position.x += 1;
    expect(drawn.changed([robot, pieces], view)).toBe(false);
  });
});
