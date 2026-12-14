// AdvantageScope's built-in 3D fields (src/shared/renderers/field3d/EvergreenField.ts and AxesField.ts),
// FRC size: a plain carpet, guardrails and alliance stations that fit any season, and an outline with the
// axes of the coordinate system the log is read in. Built in AdvantageScope's field-centre frame (x toward
// the blue wall, the frame its "center-red" coordinate system names), Z up.
import * as THREE from "three";
import type { CoordinateSystem } from "../studio/views/coordinates.ts";

const IN = 0.0254;
/** AdvantageScope's FRC_STANDARD_FIELD_LENGTH and WIDTH: 54 by 27 feet. */
export const STANDARD_LENGTH = 16.4592;
export const STANDARD_WIDTH = 8.2296;
/** One driver station's width (AdvantageScope's ALLIANCE_STATION_WIDTH). */
const STATION_WIDTH = 69 * IN;
/** AdvantageScope's DEFAULT_DRIVER_STATIONS_FRC (blue 1-3, then red 1-3), from the field centre, x toward blue. */
export const DEFAULT_STATIONS: [number, number][] = [
  [STANDARD_LENGTH / 2, -STATION_WIDTH],
  [STANDARD_LENGTH / 2, 0],
  [STANDARD_LENGTH / 2, STATION_WIDTH],
  [-STANDARD_LENGTH / 2, STATION_WIDTH],
  [-STANDARD_LENGTH / 2, 0],
  [-STANDARD_LENGTH / 2, -STATION_WIDTH],
];

/** The built-in fields, by the id a pane keeps (its `field3d` option). */
export const BUILTIN_FIELDS = [
  { id: "evergreen", name: "Evergreen" },
  { id: "axes", name: "Axes" },
] as const;
export type BuiltinField = (typeof BUILTIN_FIELDS)[number]["id"];
export const isBuiltinField = (id: unknown): id is BuiltinField => BUILTIN_FIELDS.some((f) => f.id === id);

/** Shiny in cinematic mode, matte otherwise (AdvantageScope's MATERIAL_SPECULAR and MATERIAL_SHININESS). */
const phong = (cinematic: boolean, color: number, extra: THREE.MeshPhongMaterialParameters = {}) =>
  new THREE.MeshPhongMaterial({ color, specular: cinematic ? 0x666666 : 0x000000, shininess: cinematic ? 100 : 0, ...extra });

/** The Evergreen field: carpet, guardrails with clear panels, and both alliance walls with their stations. */
export function evergreenField(cinematic: boolean) {
  const field = new THREE.Group();
  const L = STANDARD_LENGTH,
    W = STANDARD_WIDTH;
  const blue = 0x6379a6,
    red = 0xa66363;
  const tube = 0.02;
  const rail = 20 * IN;
  const add = <T extends THREE.Object3D>(o: T) => (field.add(o), o);
  const cylinder = (length: number) => new THREE.Mesh(new THREE.CylinderGeometry(tube, tube, length, 12), phong(cinematic, 0xdddddd));

  const carpet = add(new THREE.Mesh(new THREE.PlaneGeometry(L + 4, W + 1), new THREE.MeshPhongMaterial({ color: 0x888888, side: THREE.DoubleSide })));
  carpet.name = "carpet";

  // Guardrails along both sides: two rails, a clear panel and posts every sixteenth of the field.
  for (const y of [-W / 2, W / 2]) {
    for (const z of [0, rail]) {
      const r = add(cylinder(L));
      r.rotateZ(Math.PI / 2);
      r.position.set(0, y, z);
    }
    const panel = add(new THREE.Mesh(new THREE.PlaneGeometry(L, rail), phong(cinematic, 0xffffff, { side: THREE.DoubleSide, opacity: 0.25, transparent: true })));
    panel.rotateX(Math.PI / 2);
    panel.position.set(0, y, rail / 2);
    for (let i = 1; i <= 16; i++) {
      const post = add(cylinder(rail));
      post.rotateX(Math.PI / 2);
      post.position.set(-L / 2 + (i * L) / 16, y, rail / 2);
    }
  }

  // Alliance walls: rails, posts between the stations, coloured fillers, the solid wall, glass and shelves.
  const height = 78 * IN,
    solid = 36.75 * IN,
    shelf = 12.25 * IN;
  const filler = (W - STATION_WIDTH * 3) / 2;
  for (const x of [-L / 2, L / 2]) {
    const color = x < 0 ? red : blue;
    for (const z of [0, solid, height]) add(cylinder(z === solid ? STATION_WIDTH * 3 : W)).position.set(x, 0, z);
    for (const y of [-W / 2, -1.5 * STATION_WIDTH, -0.5 * STATION_WIDTH, 0.5 * STATION_WIDTH, 1.5 * STATION_WIDTH, W / 2]) {
      const post = add(cylinder(height));
      post.rotateX(Math.PI / 2);
      post.position.set(x, y, height / 2);
    }
    for (const y of [-W / 2 + filler / 2, W / 2 - filler / 2]) {
      const f = add(new THREE.Mesh(new THREE.PlaneGeometry(height, filler), phong(cinematic, color, { side: THREE.DoubleSide })));
      f.rotateY(Math.PI / 2);
      f.position.set(x, y, height / 2);
    }
    const wall = add(new THREE.Mesh(new THREE.PlaneGeometry(solid, STATION_WIDTH * 3), phong(cinematic, color, { side: THREE.DoubleSide })));
    wall.rotateY(Math.PI / 2);
    wall.position.set(x, 0, solid / 2);
    const glass = add(new THREE.Mesh(new THREE.PlaneGeometry(height - solid, STATION_WIDTH * 3), phong(cinematic, color, { side: THREE.DoubleSide, opacity: 0.25, transparent: true })));
    glass.rotateY(Math.PI / 2);
    glass.position.set(x, 0, solid + (height - solid) / 2);
    const shelves = add(new THREE.Mesh(new THREE.PlaneGeometry(shelf, STATION_WIDTH * 3), phong(cinematic, color, { side: THREE.DoubleSide })));
    shelves.position.set(x + (shelf / 2) * (x > 0 ? 1 : -1), 0, solid);
  }

  field.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = o !== carpet;
      o.receiveShadow = true;
    }
  });
  return field;
}

/** AdvantageScope's axes: a white ball, then 1 m of x (red), y (green) and z (blue). */
export function axesTemplate(cinematic: boolean) {
  const axes = new THREE.Group();
  const r = 0.02;
  axes.add(new THREE.Mesh(new THREE.SphereGeometry(r, 8, 4), phong(cinematic, 0xffffff)));
  const x = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 1, 8), phong(cinematic, 0xff0000));
  x.position.set(0.5, 0, 0);
  x.rotateZ(Math.PI / 2);
  const y = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 1, 8), phong(cinematic, 0x00ff00));
  y.position.set(0, 0.5, 0);
  const z = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 1, 8), phong(cinematic, 0x2020ff));
  z.position.set(0, 0, 0.5);
  z.rotateX(Math.PI / 2);
  axes.add(x, y, z);
  axes.traverse((o) => {
    o.castShadow = true;
    o.receiveShadow = true;
  });
  return axes;
}

/**
 * The Axes field: the field's outline and the axes of `system` at its origin (both alliance walls'
 * corners for "wall-alliance"), so a person sees where their log's (0, 0) is and which way x points.
 */
export function axesField(cinematic: boolean, system: CoordinateSystem) {
  const field = new THREE.Group();
  const L = STANDARD_LENGTH,
    W = STANDARD_WIDTH;
  const axes = axesTemplate(cinematic);
  field.add(axes);
  if (system === "wall-alliance" || system === "wall-blue") {
    axes.rotation.z = Math.PI;
    axes.position.set(L / 2, W / 2, 0);
  } else if (system === "wall-red") {
    axes.position.set(-L / 2, -W / 2, 0);
  } else if (system === "center-rotated") axes.rotation.z = -Math.PI / 2;
  if (system === "wall-alliance") {
    const red = axes.clone();
    red.rotation.z = 0;
    red.position.set(-L / 2, -W / 2, 0);
    field.add(red);
  }
  const corners = [
    [-L / 2, -W / 2],
    [L / 2, -W / 2],
    [L / 2, W / 2],
    [-L / 2, W / 2],
    [-L / 2, -W / 2],
  ].map(([x, y]) => new THREE.Vector3(x, y, 0));
  field.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(corners), new THREE.LineBasicMaterial({ color: 0x444444 })));
  return field;
}
