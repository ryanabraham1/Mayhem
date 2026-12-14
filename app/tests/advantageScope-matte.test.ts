import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { matte } from "../src/three/advantageScope.ts";
import { axesField, evergreenField, STANDARD_LENGTH, STANDARD_WIDTH } from "../src/three/builtinFields.ts";

describe("AdvantageScope models in Studio's 3D field", () => {
  it("gives a mesh with no normals (allowed in glTF) normals, so cinematic mode can shadow it", () => {
    const geometry = new THREE.BoxGeometry(1, 1, 1).deleteAttribute("normal");
    const root = new THREE.Group().add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial()));
    matte(root, true);
    expect(geometry.attributes.normal).toBeDefined();
    expect(geometry.attributes.normal.count).toBe(geometry.attributes.position.count);
  });

  it("builds AdvantageScope's Evergreen field: a carpet that takes shadows and walls that cast them", () => {
    const field = evergreenField(true);
    const meshes: THREE.Mesh[] = [];
    field.traverse((o) => o instanceof THREE.Mesh && meshes.push(o));
    const carpet = meshes.find((m) => m.name === "carpet")!;
    expect(carpet.castShadow).toBe(false);
    expect(carpet.receiveShadow).toBe(true);
    expect(meshes.filter((m) => m.castShadow).length).toBeGreaterThan(40);
    const box = new THREE.Box3().setFromObject(field);
    expect(box.max.x - box.min.x).toBeCloseTo(STANDARD_LENGTH + 4, 1);
    // Alliance stations stand 78 in tall.
    expect(box.max.z).toBeCloseTo(78 * 0.0254 + 0.02, 3); // the top rail, its tube on top
  });

  it("puts the Axes field's axes at the coordinate system's origin", () => {
    const at = (system: Parameters<typeof axesField>[1]) =>
      axesField(false, system)
        .children.filter((c) => !(c instanceof THREE.Line))
        .map((c) => [c.position.x, c.position.y, Math.round((c.rotation.z / Math.PI) * 2) / 2]);
    expect(at("center-red")).toEqual([[0, 0, 0]]);
    // The blue wall's corner (the field-centre frame has the blue wall at +x), x pointing back down the field.
    expect(at("wall-blue")).toEqual([[STANDARD_LENGTH / 2, STANDARD_WIDTH / 2, 1]]);
    expect(at("wall-alliance")).toHaveLength(2);
    expect(at("center-rotated")).toEqual([[0, 0, -0.5]]);
  });
});
