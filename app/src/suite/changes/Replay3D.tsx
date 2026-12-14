import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { sampleAt, track3D, type Track3D } from "./sim3d.ts";
import { invoke, nativeRead } from "../native";
import { DEFAULT_SEASON, type Season } from "../core/seasons.ts";
import { useRobotRepo } from "../robotRepo";
import type { Shaded, WeldPart } from "../core/weld.ts";
import { bundledAssets, modelBytes, type AssetConfig } from "../../three/advantageScope.ts";
import { tagMesh, tagPrint } from "../../three/aprilTags.ts";
import { aim, exposeScene, sceneReport } from "../../three/inspect.ts";

/** Robot and field models: the robot repo's own (tools/sim/advantagescope) and AdvantageScope's asset folders. */
export interface Asset {
  kind: "robot" | "field";
  name: string;
  dir: string;
  config: string;
  models: string[];
  /** Committed in the robot repo (tools/sim/advantagescope): the team's own robot. */
  team?: boolean;
}

/** Where to put the team's robot model so every computer with the code shows it. */
export const ROBOT_MODEL_HINT = "commit the team's AdvantageScope robot model (tools/sim/cad-to-advantagescope.py) to tools/sim/advantagescope in the robot code";

/**
 * The open project's robot model: the one committed in its robot code (`repo`). A model in
 * AdvantageScope's userAssets is whichever robot someone put there (often another of the team's
 * robots), so it stands in only when there is no robot code at all; a project whose code has no
 * model gets none, never another robot's.
 */
export const teamRobot = (list: Asset[], repo: string) =>
  list.find((a) => a.kind === "robot" && a.team) ?? (repo ? undefined : list.find((a) => a.kind === "robot" && a.dir.includes("userAssets")));

const loader = new GLTFLoader();
const models = new Map<string, Promise<THREE.Group>>();
export function model(path: string) {
  if (!models.has(path)) {
    const loading = modelBytes(path).then((bytes) => new Promise<THREE.Group>((done, fail) => loader.parse(bytes, "", (g) => done(g.scene), fail)));
    // A failed load is not remembered: the next replay tries again instead of failing forever.
    loading.catch(() => models.get(path) === loading && models.delete(path));
    models.set(path, loading);
  }
  return models.get(path)!;
}
/** Field models are welded on this grid (metres): every part bigger than this keeps its shape. */
const FIELD_GRID = 0.005;
/**
 * Field parts drawn exactly as modelled, never welded: the AprilTags (FE-00083, on their plates
 * FE-00082). Their cells are 2 cm and their printed "ID" text smaller: on a 5 mm grid they came
 * out as jagged, overlapping blobs that z-fought with the white sheet as the camera moved.
 */
export const EXACT_PARTS = /APRILTAG|FE-0008[23]/i;
/** The welded field's part holding the field model's staged pieces of one kind (its config `gamePieces` name). */
export const stagedGroupName = (kind: string) => `staged:${kind.toLowerCase()}`;

/** Meshes copied whole into one mesh per material: world-space positions and normals, nothing welded. */
function bake(parts: Map<THREE.Material, { mesh: THREE.Mesh; place: THREE.Matrix4 }[]>) {
  const group = new THREE.Group();
  for (const [material, list] of parts) {
    const positions: number[] = [];
    const normals: number[] = [];
    const index: number[] = [];
    const v = new THREE.Vector3();
    const normalMatrix = new THREE.Matrix3();
    for (const { mesh, place } of list) {
      const g = mesh.geometry as THREE.BufferGeometry;
      const pos = g.getAttribute("position");
      if (!g.getAttribute("normal")) g.computeVertexNormals();
      const nrm = g.getAttribute("normal");
      normalMatrix.getNormalMatrix(place);
      const base = positions.length / 3;
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(place);
        positions.push(v.x, v.y, v.z);
        v.fromBufferAttribute(nrm, i).applyMatrix3(normalMatrix).normalize();
        normals.push(v.x, v.y, v.z);
      }
      if (g.index) for (let i = 0; i < g.index.count; i++) index.push(base + g.index.getX(i));
      else for (let i = 0; i < pos.count; i++) index.push(base + i);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
    geometry.setIndex(index);
    const mesh = new THREE.Mesh(geometry, material.clone());
    mesh.name = material.name;
    group.add(mesh);
  }
  return group;
}

/**
 * Where a modelled AprilTag's printed sheet (an FE-00083 mesh at `place`) faces: its outward normal
 * (away from the middle of its tag) and the centre of its outer face, in the model's frame.
 */
function sheetFace(mesh: THREE.Mesh, place: THREE.Matrix4) {
  let tag: THREE.Object3D = mesh;
  while (tag.parent && !/APRILTAG/i.test(tag.name)) tag = tag.parent;
  const g = mesh.geometry as THREE.BufferGeometry;
  const pos = g.getAttribute("position");
  const at = (i: number) => new THREE.Vector3().fromBufferAttribute(pos, g.index ? g.index.getX(i) : i).applyMatrix4(place);
  const normal = new THREE.Vector3();
  const triangles = (g.index?.count ?? pos.count) / 3;
  for (let t = 0; t < triangles && normal.lengthSq() < 1e-12; t++) {
    const [a, b, c] = [at(3 * t), at(3 * t + 1), at(3 * t + 2)];
    normal.subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
  }
  if (normal.lengthSq() < 1e-12) return undefined;
  normal.normalize();
  const box = new THREE.Box3();
  for (let i = 0; i < pos.count; i++) box.expandByPoint(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(place));
  const centre = box.getCenter(new THREE.Vector3());
  if (centre.clone().sub(new THREE.Box3().setFromObject(tag).getCenter(new THREE.Vector3())).dot(normal) < 0) normal.negate();
  // The outer face: the sheet's farthest point along its normal (a slanted sheet's box is no measure of its thickness).
  let face = -Infinity;
  for (let i = 0; i < pos.count; i++) face = Math.max(face, new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(place).dot(normal));
  return { normal, centre: centre.addScaledVector(normal, face - centre.dot(normal)) };
}

const light = new Map<string, Promise<THREE.Group>>();
/**
 * A season field model, light enough to draw at sim rate on any computer: welded on a 5 mm grid
 * in a worker (the 2026 field: 4.3M triangles in 2,967 meshes becomes 0.76M in one mesh per
 * material) with its sharp edges kept. Parts whose names match `hide` are left out. The AprilTags
 * (EXACT_PARTS) are kept exact, and each kind of staged game piece (`staged`: node names by kind)
 * is its own child (stagedGroupName), exact too, so a view can hide them once the sim logs its own
 * pieces. In AdvantageScope's frame, before the config's rotations. The full model is not kept.
 */
export function fieldModel(path: string, hide?: RegExp, staged: Record<string, string[]> = {}) {
  const key = `${path}|${hide ?? ""}|${JSON.stringify(staged)}`;
  if (!light.has(key)) {
    const making = model(path).then(async (heavy) => {
      heavy.updateMatrixWorld(true);
      const kindOf = new Map<string, string>();
      for (const [kind, names] of Object.entries(staged)) for (const n of names) kindOf.set(THREE.PropertyBinding.sanitizeNodeName(n), kind);
      const groups = new Map<THREE.Material, WeldPart[]>();
      const exact = new Map<THREE.Material, { mesh: THREE.Mesh; place: THREE.Matrix4 }[]>();
      const pieces = new Map<string, Map<THREE.Material, { mesh: THREE.Mesh; place: THREE.Matrix4 }[]>>();
      const v = new THREE.Vector3();
      const spots: THREE.Object3D[] = [];
      const walk = (o: THREE.Object3D, keep?: Map<THREE.Material, { mesh: THREE.Mesh; place: THREE.Matrix4 }[]>) => {
        if (hide?.test(o.name)) return;
        const kind = kindOf.get(o.name);
        if (kind) {
          if (!pieces.has(kind)) pieces.set(kind, new Map());
          keep = pieces.get(kind);
        } else if (!keep && EXACT_PARTS.test(o.name)) keep = exact;
        // Where each modelled AprilTag is: the face of its white sheet (FE-00083_ID<n>; the black pattern is the other mesh), centred on the tag.
        const tag = /FE-00083_ID(\d+)/.exec(o.name);
        const material = o instanceof THREE.Mesh ? (o.material as THREE.MeshStandardMaterial) : undefined;
        if (tag && material?.color && material.color.getHSL({ h: 0, s: 0, l: 0 }).l > 0.5) {
          const face = sheetFace(o as THREE.Mesh, o.matrixWorld);
          if (face) {
            const spot = new THREE.Object3D();
            spot.name = `tagspot:${tag[1]}`;
            spot.position.copy(face.centre);
            spot.userData.normal = face.normal.toArray();
            spots.push(spot);
          }
        }
        if (o instanceof THREE.Mesh && !Array.isArray(o.material)) {
          // An instanced part (EXT_mesh_gpu_instancing) is placed once per copy.
          const copies = o instanceof THREE.InstancedMesh ? o.count : 1;
          for (let c = 0; c < copies; c++) {
            const place = new THREE.Matrix4();
            if (o instanceof THREE.InstancedMesh) o.getMatrixAt(c, place);
            place.premultiply(o.matrixWorld);
            if (keep) {
              const list = keep.get(o.material) ?? [];
              list.push({ mesh: o, place });
              keep.set(o.material, list);
              continue;
            }
            const pos = (o.geometry as THREE.BufferGeometry).getAttribute("position");
            const index = (o.geometry as THREE.BufferGeometry).index?.array;
            const positions = new Float32Array(pos.count * 3);
            for (let i = 0; i < pos.count; i++) v.fromBufferAttribute(pos, i).applyMatrix4(place).toArray(positions, 3 * i);
            const parts = groups.get(o.material) ?? [];
            parts.push({ positions, index: index ? Uint32Array.from(index) : undefined });
            groups.set(o.material, parts);
          }
        }
        for (const child of o.children) walk(child, keep);
      };
      walk(heavy);
      const materials = [...groups.keys()];
      const parts = [...groups.values()];
      const worker = new Worker(new URL("./weld.worker.ts", import.meta.url), { type: "module" });
      const shaded = await new Promise<Shaded[]>((done, fail) => {
        worker.onmessage = (e: MessageEvent<Shaded[]>) => done(e.data);
        worker.onerror = (e) => fail(new Error(`Could not prepare the field model: ${e.message}`));
        worker.postMessage({ groups: parts, grid: FIELD_GRID }, { transfer: parts.flat().flatMap((p) => [p.positions.buffer, ...(p.index ? [p.index.buffer] : [])]) });
      }).finally(() => worker.terminate());
      const root = new THREE.Group();
      shaded.forEach((s, i) => {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(s.positions, 3));
        geometry.setAttribute("normal", new THREE.BufferAttribute(s.normals, 3));
        geometry.setIndex(new THREE.BufferAttribute(s.index, 1));
        const material = materials[i].clone();
        // Welding keeps one face of each thin sheet: draw it from both sides.
        material.side = THREE.DoubleSide;
        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = materials[i].name;
        root.add(mesh);
      });
      const tags = bake(exact);
      tags.name = "apriltags";
      root.add(tags, ...spots);
      for (const [kind, list] of pieces) {
        const group = bake(list);
        group.name = stagedGroupName(kind);
        root.add(group);
      }
      matte(root, true);
      models.delete(path);
      return root;
    });
    making.catch(() => light.get(key) === making && light.delete(key));
    light.set(key, making);
  }
  return light.get(key)!;
}

/** How far a print (tagPrint) stands in front of a modelled tag's sheet: a millimetre, never coplanar with it. */
const TAG_PRINT_LIFT = 0.001;

/** A field in a 3D view: WPILib's axes, centred on the field centre (draw a WPILib pose at p - offset). */
export interface FieldScene {
  root: THREE.Group;
  /** Half the field's length and width: WPILib's blue-corner origin is at -offset. */
  offset: THREE.Vector2;
  /** The field model's staged pieces by kind ("coral", "algae"): shown until the sim logs its own. */
  staged: Map<string, THREE.Object3D>;
}

/**
 * The season's field, ready to add to a scene: the light model (fieldModel) turned by its config,
 * then half a turn about z, as AdvantageScope does for its "wall-blue" fields (their models have the
 * blue wall at +x; WPILib's blue wall is at x = 0), with the config's AprilTags (the 2026 model has
 * plates but no tags). The field's game pieces are left out when the sim logs every one
 * (season.simLogsPieces); otherwise its staged ones are in `staged`.
 */
export async function fieldScene(field: Asset, season: Season): Promise<FieldScene> {
  const config = JSON.parse(field.config) as AssetConfig;
  const stagedNames = Object.fromEntries((config.gamePieces ?? []).filter((g) => g.name && g.stagedObjects?.length).map((g) => [g.name!.toLowerCase(), g.stagedObjects!]));
  const model = (await fieldModel(`${field.dir}/model.glb`, season.simLogsPieces ? season.gamePiece : undefined, season.simLogsPieces ? {} : stagedNames)).clone();
  model.applyQuaternion(rotations(config.rotations));
  if (Array.isArray(config.position)) model.position.set(...(config.position as [number, number, number]));
  const root = new THREE.Group();
  root.name = "field";
  root.rotation.z = Math.PI;
  root.add(model);
  // The field's own modelled tags (2025) get a crack-free print laid just over each one's pattern.
  const up = new THREE.Vector3(0, 0, 1).applyQuaternion(model.quaternion.clone().invert());
  const prints: THREE.Object3D[] = [];
  model.traverse((spot) => {
    const id = /^tagspot:(\d+)$/.exec(spot.name);
    if (!id || !Array.isArray(spot.userData.normal)) return;
    const x = new THREE.Vector3(...(spot.userData.normal as [number, number, number]));
    const z = up.clone().addScaledVector(x, -up.dot(x)).normalize();
    const print = tagPrint(undefined, Number(id[1]));
    print.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, new THREE.Vector3().crossVectors(z, x), z));
    print.position.copy(spot.position).addScaledVector(x, TAG_PRINT_LIFT);
    prints.push(print);
  });
  if (prints.length) model.add(...prints);
  for (const t of config.aprilTags ?? []) {
    const mesh = tagMesh(t.variant, t.id);
    mesh.position.set(...(t.position ?? [0, 0, 0]));
    mesh.quaternion.copy(rotations(t.rotations));
    root.add(mesh);
  }
  const staged = new Map<string, THREE.Object3D>();
  for (const kind of Object.keys(stagedNames)) {
    const group = model.getObjectByName(stagedGroupName(kind));
    if (group) staged.set(kind, group);
  }
  const length = (config.widthInches ?? season.field.length / IN) * IN;
  const width = (config.heightInches ?? season.field.width / IN) * IN;
  return { root, offset: new THREE.Vector2(length / 2, width / 2), staged };
}

const assetLists = new Map<string, Promise<Asset[]>>();
/** The 3D models on this computer, the robot repo's (`repo`) first. */
export const assets = (repo = "") => {
  if (!assetLists.has(repo)) {
    const loading = invoke<Asset[]>("ascope_assets", { repo: repo || null });
    loading.catch(() => assetLists.get(repo) === loading && assetLists.delete(repo));
    assetLists.set(repo, loading);
  }
  return assetLists.get(repo)!;
};

const fetching = new Map<string, Promise<unknown>>();
/**
 * The season's field model: AdvantageScope's copy on this computer, else the one that ships with the
 * app (public/ascope), else the same asset from AdvantageScope's asset release (downloaded once; Mayhem
 * keeps it). `onFetch` hears when it has to download.
 */
export async function seasonField(season: Season, onFetch?: () => void, repo = ""): Promise<{ field: Asset; list: Asset[] }> {
  const find = (list: Asset[]) => list.find((a) => a.kind === "field" && season.advantageScopeField.test(a.name));
  let list = await assets(repo);
  let field = find(list);
  const ours = field ? undefined : find(await bundledAssets().catch(() => []));
  if (ours) return { field: ours, list: [...list, ours] };
  if (!field) {
    onFetch?.();
    const name = season.advantageScopeAsset;
    if (!fetching.has(name)) {
      const loading = invoke("ascope_fetch_field", { name });
      loading.catch(() => fetching.get(name) === loading && fetching.delete(name));
      fetching.set(name, loading);
    }
    await fetching.get(name);
    assetLists.clear();
    list = await assets(repo);
    field = find(list);
  }
  if (!field) throw new Error(`The ${season.year} field model (${season.advantageScopeAsset}) could not be found or downloaded.`);
  return { field, list };
}

export async function loadTrack3D(path: string) {
  return track3D(await nativeRead(path));
}

export const IN = 0.0254;
const axis = (a: string) => (a === "x" ? new THREE.Vector3(1, 0, 0) : a === "y" ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1));
/** AdvantageScope's `rotations` list (applied in order) as one quaternion. */
export const rotations = (list: { axis: string; degrees: number }[] | undefined) =>
  (list ?? []).reduce((q, r) => new THREE.Quaternion().setFromAxisAngle(axis(r.axis), (r.degrees * Math.PI) / 180).multiply(q), new THREE.Quaternion());

/**
 * CAD and field exports come in as polished metal (the 2026 field: metalness 1, roughness 0.2),
 * which reads as glare and black patches. Make them matte, and on the field deepen the mid greys
 * (the carpet) so robots stand out. The field's staged game pieces are hidden: the simulation logs
 * every piece itself (Sim/Fuel), where it really is.
 */
export function matte(root: THREE.Object3D, field: boolean, hide?: RegExp) {
  const seen = new Set<THREE.Material>();
  const hsl = { h: 0, s: 0, l: 0 };
  root.traverse((o) => {
    if (hide && hide.test(o.name)) o.visible = false;
    if (!(o instanceof THREE.Mesh)) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (seen.has(m) || !(m instanceof THREE.MeshStandardMaterial)) continue;
      seen.add(m);
      m.metalness = Math.min(m.metalness, 0.1);
      m.roughness = Math.max(m.roughness, 0.75);
      m.color.getHSL(hsl);
      if (field && hsl.s < 0.08 && hsl.l > 0.2 && hsl.l < 0.6 && !m.transparent) m.color.setHSL(0.62, 0.06, hsl.l * 0.55);
    }
  });
}

/** A game piece model: its parts (geometry in the piece's own frame) and its config transform. */
export interface PieceShape {
  parts: { geometry: THREE.BufferGeometry; material: THREE.Material }[];
  /** The piece model's own transform (its config rotations and position): coral's tube is moved to centre on the pose. */
  base: THREE.Matrix4;
}

/**
 * The season's game piece from the field asset (AdvantageScope's model_N.glb for each entry in
 * `gamePieces`; Fuel in 2026, Coral and Algae in 2025), or a plain ball when the field has no piece
 * by that name.
 */
export async function pieceModel(field: Asset | undefined, name: RegExp): Promise<PieceShape> {
  const config = (field ? JSON.parse(field.config) : {}) as AssetConfig;
  const index = (config.gamePieces ?? []).findIndex((g) => name.test(g.name ?? ""));
  const piece = config.gamePieces?.[index];
  const file = `model_${index}.glb`;
  if (field && piece && field.models.includes(file)) {
    try {
      const scene = await model(`${field.dir}/${file}`);
      scene.updateMatrixWorld(true);
      const parts: PieceShape["parts"] = [];
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh) parts.push({ geometry: (o.geometry as THREE.BufferGeometry).clone().applyMatrix4(o.matrixWorld), material: o.material as THREE.Material });
      });
      matte(scene, false);
      const base = new THREE.Matrix4().compose(new THREE.Vector3(...(piece.position ?? [0, 0, 0])), rotations(piece.rotations), new THREE.Vector3(1, 1, 1));
      if (parts.length) return { parts, base };
    } catch {
      // fall through to a plain ball
    }
  }
  return { parts: [{ geometry: new THREE.SphereGeometry(0.075, 16, 12), material: new THREE.MeshStandardMaterial({ color: 0xf2a20e, roughness: 0.8 }) }], base: new THREE.Matrix4() };
}

/** The pieces a sim logs at one moment. A kind it does not log is undefined (an empty list: it logs none now). */
export interface PiecesFrame {
  /** Sim/Coral (2025): x, y, z, qw, qx, qy, qz per coral, WPILib's Pose3d order; the tube's axis is the pose's x. */
  coral?: Float32Array;
  /** Sim/Algae (2025): x, y, z per algae. */
  algae?: Float32Array;
  /** Sim/Fuel and Sim/FlyingFuel: x, y, z per piece, drawn as the season's piece. Not drawn when coral poses are logged (they repeat them). */
  points?: Float32Array;
}

/** One instanced mesh per part of a piece model, so hundreds of pieces draw in a few calls; grows as needed. */
class PieceKind {
  readonly group = new THREE.Group();
  private meshes: THREE.InstancedMesh[] = [];
  private capacity = 0;
  constructor(private shape: PieceShape, name: string) {
    this.group.name = name;
  }
  private fit(n: number) {
    if (n <= this.capacity) return;
    this.capacity = Math.max(64, 2 ** Math.ceil(Math.log2(n)));
    for (const m of this.meshes) (this.group.remove(m), m.dispose());
    this.meshes = this.shape.parts.map((p) => {
      const m = new THREE.InstancedMesh(p.geometry, p.material, this.capacity);
      m.count = 0;
      m.frustumCulled = false;
      this.group.add(m);
      return m;
    });
  }
  /** Draws `n` pieces, each at `at(i, matrix)` (WPILib field metres; the model's base transform is applied after). */
  draw(n: number, at: (i: number, out: THREE.Matrix4) => void) {
    this.fit(n);
    for (let i = 0; i < n; i++) {
      at(i, place);
      place.multiply(this.shape.base);
      for (const m of this.meshes) m.setMatrixAt(i, place);
    }
    for (const m of this.meshes) {
      m.count = n;
      m.instanceMatrix.needsUpdate = true;
    }
  }
}

const place = new THREE.Matrix4();
const turn = new THREE.Quaternion();
const spot = new THREE.Vector3();
const ONE = new THREE.Vector3(1, 1, 1);

/**
 * The game pieces a sim logs, drawn where it has them every frame: coral at its full pose (so a held
 * one turns with the end effector and a scored one sits along its branch), algae and Fuel at their
 * points. While the sim logs a kind, the field model's own staged pieces of that kind are hidden
 * (they are static: drawn on top they would read as pieces the robot drives through).
 */
export class Pieces {
  readonly group = new THREE.Group();
  private coral?: PieceKind;
  private algae?: PieceKind;
  private points: PieceKind;
  private drawn?: PiecesFrame;
  private pointsKind: string;
  /** `points`: the season's piece (season.gamePiece) and the staged kind it stands for. */
  constructor(
    shapes: { points: PieceShape; pointsKind: string; coral?: PieceShape; algae?: PieceShape },
    private staged: Map<string, THREE.Object3D> = new Map(),
  ) {
    this.group.name = "pieces";
    this.points = new PieceKind(shapes.points, `pieces:${shapes.pointsKind}`);
    this.pointsKind = shapes.pointsKind;
    if (shapes.coral) this.coral = new PieceKind(shapes.coral, "pieces:coral");
    if (shapes.algae) this.algae = new PieceKind(shapes.algae, "pieces:algae");
    for (const k of [this.points, this.coral, this.algae]) if (k) this.group.add(k.group);
  }

  draw(frame: PiecesFrame, offset: THREE.Vector2) {
    if (frame === this.drawn) return;
    this.drawn = frame;
    const posed = !!frame.coral && !!this.coral;
    const coral = posed ? frame.coral! : new Float32Array();
    this.coral?.draw(Math.floor(coral.length / 7), (i, out) => {
      const v = coral;
      const k = i * 7;
      // WPILib's quaternion is w, x, y, z.
      out.compose(spot.set(v[k] - offset.x, v[k + 1] - offset.y, v[k + 2]), turn.set(v[k + 4], v[k + 5], v[k + 6], v[k + 3]).normalize(), ONE);
    });
    const algae = this.algae && frame.algae ? frame.algae : new Float32Array();
    this.algae?.draw(Math.floor(algae.length / 3), (i, out) => out.makeTranslation(algae[3 * i] - offset.x, algae[3 * i + 1] - offset.y, algae[3 * i + 2]));
    const points = posed ? new Float32Array() : (frame.points ?? new Float32Array());
    this.points.draw(Math.floor(points.length / 3), (i, out) => out.makeTranslation(points[3 * i] - offset.x, points[3 * i + 1] - offset.y, points[3 * i + 2]));
    // The field's staged pieces stand in only for kinds the sim does not log.
    const logged = new Set<string>();
    if (posed) logged.add("coral");
    if (this.algae && frame.algae) logged.add("algae");
    if (frame.points && !posed) logged.add(this.pointsKind);
    for (const [kind, group] of this.staged) group.visible = !logged.has(kind);
  }

  /** How many of each kind are drawn now (for tests and the visual check). */
  counts() {
    const n = (k?: PieceKind) => (k ? ((k.group.children[0] as THREE.InstancedMesh | undefined)?.count ?? 0) : 0);
    return { coral: n(this.coral), algae: n(this.algae), points: n(this.points) };
  }
}

/** The shapes a season's pieces are drawn with: coral and algae for 2025, the season's piece for the rest. */
export async function pieceShapes(field: Asset | undefined, season: Season) {
  const config = (field ? JSON.parse(field.config) : {}) as AssetConfig;
  const pointsKind = (config.gamePieces ?? []).find((g) => season.gamePiece.test(g.name ?? ""))?.name?.toLowerCase() ?? "piece";
  const [points, coral, algae] = await Promise.all([
    pieceModel(field, season.gamePiece),
    season.year === 2025 ? pieceModel(field, /^coral$/i) : undefined,
    season.year === 2025 ? pieceModel(field, /^algae$/i) : undefined,
  ]);
  return { points, pointsKind, coral, algae };
}

interface Rig {
  root: THREE.Group;
  components: THREE.Group[];
  /** Every game piece of this run: coral at its poses, algae, Fuel; on the ground, held and in the air. */
  pieces: Pieces;
  /** The robot code's pose estimate, a see-through copy of the robot (AdvantageScope's ghost). */
  estimate?: THREE.Group;
}

type Place = { p: THREE.Vector3; q: THREE.Quaternion };
const slots = new WeakMap<THREE.Object3D, { mesh: THREE.Object3D; cad: Place; zeroed: Place }>();
/**
 * A component of a robot model: its part (`mesh`), where the CAD has it (`cad`: the robot model's
 * own transform) and its zeroed transform (joint at the origin). Starts in its CAD place.
 */
export function articulate(mesh: THREE.Object3D, cad: Place, zeroed: Place) {
  const group = new THREE.Group();
  group.add(mesh);
  slots.set(group, { mesh, cad, zeroed });
  placeComponent(group, undefined);
  return group;
}
/**
 * Puts a robot model's component (robotModel's `components`) at a robot-relative pose, as
 * AdvantageScope does: the part's zeroed transform, then the pose. With no pose (the robot code
 * logs fewer components than the model has, or none yet) the part stays where the CAD has it
 * instead of dropping its joint to the robot's origin on the floor.
 */
export function placeComponent(group: THREE.Object3D, pose: { p: [number, number, number]; q: [number, number, number, number] } | undefined) {
  const slot = slots.get(group);
  if (!slot) return;
  const at = pose ? slot.zeroed : slot.cad;
  slot.mesh.position.copy(at.p);
  slot.mesh.quaternion.copy(at.q);
  if (pose) {
    group.position.set(...pose.p);
    group.quaternion.set(...pose.q);
  } else {
    group.position.set(0, 0, 0);
    group.quaternion.identity();
  }
}

/** A robot (base plus articulated components) from an AdvantageScope robot asset. */
export async function robotModel(asset: Asset) {
  const config = JSON.parse(asset.config);
  const root = new THREE.Group();
  root.name = "robot";
  const holder = new THREE.Group();
  holder.quaternion.copy(rotations(config.rotations));
  if (Array.isArray(config.position)) holder.position.set(...(config.position as [number, number, number]));
  root.add(holder);
  holder.add((await model(`${asset.dir}/model.glb`)).clone(true));
  const parts: THREE.Group[] = [];
  const componentFiles = asset.models.filter((m) => /^model_\d+\.glb$/.test(m)).sort((a, b) => Number(a.slice(6, -4)) - Number(b.slice(6, -4)));
  for (const [i, file] of componentFiles.entries()) {
    const mesh = (await model(`${asset.dir}/${file}`)).clone(true);
    // AdvantageScope: the zeroed rotations and position move the part so its joint sits at the
    // component origin, where a logged pose puts it. With no pose the part keeps its CAD place.
    const zeroed = config.components?.[i]?.zeroedPosition ?? [0, 0, 0];
    const group = articulate(
      mesh,
      { p: holder.position.clone(), q: holder.quaternion.clone() },
      { p: new THREE.Vector3(zeroed[0], zeroed[1], zeroed[2]), q: rotations(config.components?.[i]?.zeroedRotations) },
    );
    group.name = `component:${i}`;
    root.add(group);
    parts.push(group);
  }
  matte(root, false);
  // Keep each mesh's own material; overlay mode swaps the before robot to a see-through ghost.
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) o.userData.solid = o.material;
  });
  return { root, components: parts };
}

const GHOST = new THREE.MeshBasicMaterial({ color: 0x9a92b8, transparent: true, opacity: 0.35, depthWrite: false });
/** AdvantageScope's default ghost colour. */
const ESTIMATE = new THREE.MeshBasicMaterial({ color: 0x2fd36b, transparent: true, opacity: 0.3, depthWrite: false });
function paint(root: THREE.Object3D, material: THREE.Material | undefined) {
  if (root.userData.paint === material) return;
  root.userData.paint = material;
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) o.material = material ?? o.userData.solid;
  });
}
const setGhost = (rig: Rig, ghost: boolean) => paint(rig.root, ghost ? GHOST : undefined);

async function buildRig(asset: Asset, shapes: Awaited<ReturnType<typeof pieceShapes>>, track: Track3D, staged: Map<string, THREE.Object3D>): Promise<Rig> {
  const robot = await robotModel(asset);
  let estimate: THREE.Group | undefined;
  if (track.estimate.length) {
    estimate = (await robotModel(asset)).root;
    paint(estimate, ESTIMATE);
    estimate.renderOrder = 1;
  }
  return { ...robot, pieces: new Pieces(shapes, staged), estimate };
}

/** What a run's log has for its pieces at `t` (nothing before a list's first sample: never the future). */
function framesAt(track: Track3D, t: number) {
  const at = <T extends { t: number }>(list: T[]) => (list.length && t + 1e-6 >= list[0].t ? sampleAt(list, t) : undefined);
  const coral = at(track.coral),
    algae = at(track.algae),
    fuel = at(track.fuel),
    flying = at(track.flying);
  return { coral, algae, fuel, flying };
}
const frames = new WeakMap<Track3D, { key: unknown[]; frame: PiecesFrame }>();
/** The pieces frame for `t`, the same object while the samples it is made of are, so pieces are only rewritten when they change. */
function piecesAt(track: Track3D, t: number): PiecesFrame {
  const f = framesAt(track, t);
  const key = [f.coral, f.algae, f.fuel, f.flying];
  const last = frames.get(track);
  if (last && last.key.every((k, i) => k === key[i])) return last.frame;
  const logs = (list: unknown[]) => list.length > 0;
  const frame: PiecesFrame = {
    coral: logs(track.coral) ? (f.coral?.pose ?? new Float32Array()) : undefined,
    algae: logs(track.algae) ? (f.algae?.xyz ?? new Float32Array()) : undefined,
    points: logs(track.fuel) || logs(track.flying) ? Float32Array.from([...(f.fuel?.xyz ?? []), ...(f.flying?.xyz ?? [])]) : undefined,
  };
  frames.set(track, { key, frame });
  return frame;
}

function pose(rig: Rig, track: Track3D, t: number, offset: THREE.Vector2) {
  const r = sampleAt(track.robot, t);
  if (r) {
    rig.root.position.set(r.p[0] - offset.x, r.p[1] - offset.y, r.p[2]);
    rig.root.quaternion.set(...r.q);
  }
  rig.components.forEach((g, i) => placeComponent(g, track.components[i] && sampleAt(track.components[i], t)));
  const e = rig.estimate && sampleAt(track.estimate, t);
  if (rig.estimate && e) {
    rig.estimate.position.set(e.x - offset.x, e.y - offset.y, 0);
    rig.estimate.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), e.heading);
  }
  rig.pieces.draw(piecesAt(track, t), offset);
}

export type View3D = "side" | "overlay";

/** Before and after runs in 3D on one clock: side by side (same camera) or the old run as a ghost. */
export function Replay3D({
  season = DEFAULT_SEASON,
  logs,
  time,
  view,
  estimate = true,
  onCanvas,
}: {
  /** The game whose field model to load. */
  season?: Season;
  logs: { before?: string; after?: string };
  time: number;
  view: View3D;
  /** Draw the pose estimate as a ghost, as AdvantageScope's 3D Field tab does. */
  estimate?: boolean;
  onCanvas?: (canvas: HTMLCanvasElement | null) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [repo] = useRobotRepo();
  const [status, setStatus] = useState("Loading the 3D field and robot…");
  const state = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    rigs: { before?: Rig; after?: Rig };
    tracks: { before?: Track3D; after?: Track3D };
    offset: THREE.Vector2;
  }>(undefined);
  const timeRef = useRef(time);
  timeRef.current = time;
  const viewRef = useRef(view);
  viewRef.current = view;
  const estimateRef = useRef(estimate);
  estimateRef.current = estimate;
  const key = useMemo(() => `${season.year}|${logs.before}|${logs.after}|${repo}`, [season.year, logs.before, logs.after, repo]);

  useEffect(() => {
    let cancelled = false;
    let frame = 0;
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    renderer.setScissorTest(true);
    el.appendChild(renderer.domElement);
    onCanvas?.(renderer.domElement);
    // A clean, matte look (like simfrc): soft even light, no glare, colours kept true.
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1.0;
    const scene = new THREE.Scene();
    // CAD and field materials are physically based: without something to reflect they render black.
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.35;
    // A dark arena around a lit field.
    scene.background = new THREE.Color(0x15161b);
    scene.fog = new THREE.Fog(0x15161b, 28, 60);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x3c3f4a, 1.9));
    const sun = new THREE.DirectionalLight(0xffffff, 1.35);
    sun.position.set(3, -5, 12);
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0xdfe6ff, 0.45);
    fill.position.set(-6, 5, 8);
    scene.add(fill);
    THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 200);
    camera.up.set(0, 0, 1);
    camera.position.set(-6, -6, 5);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    // A still picture is not drawn again: that kept the GPU busy for as long as a replay was open.
    // It is out of date when the models load, the camera moves, the canvas changes size or its GPU
    // context comes back; and when the replay's time or view changes (`shown`).
    let stale = true;
    let shown = "";
    const refresh = () => {
      stale = true;
    };
    controls.addEventListener("change", refresh);
    renderer.domElement.addEventListener("webglcontextrestored", refresh);
    state.current = { renderer, scene, camera, controls, rigs: {}, tracks: {}, offset: new THREE.Vector2() };
    let frames = 0;
    exposeScene(renderer.domElement, {
      report: () => sceneReport(scene, state.current!.offset, frames),
      look: (eye, at) => {
        aim(camera, controls.target, state.current!.offset, eye, at);
        stale = true;
      },
    });

    (async () => {
      try {
        const [{ field, list }, before, after] = await Promise.all([
          seasonField(season, () => !cancelled && setStatus(`Downloading the ${season.year} field model…`), repo),
          logs.before ? loadTrack3D(logs.before) : undefined,
          logs.after ? loadTrack3D(logs.after) : undefined,
        ]);
        if (cancelled) return;
        // The project's own robot, else a stock one from AdvantageScope (never another of the team's robots).
        const robot = teamRobot(list, repo) ?? list.find((a) => a.kind === "robot" && !a.team && !a.dir.includes("userAssets"));
        if (!robot) throw new Error(`To see 3D replays, ${ROBOT_MODEL_HINT}.`);
        if (!before && !after) throw new Error("These runs did not log a 3D robot pose (/RealOutputs/Sim/RobotPose).");
        const fieldView = await fieldScene(field, season);
        const offset = fieldView.offset;
        state.current!.offset = offset;
        scene.add(fieldView.root);
        refresh();
        state.current!.tracks = { before, after };
        // Each run draws the pieces it logs (2025: coral at their poses, algae); the field's own
        // staged pieces stand in for any kind it does not log.
        const shapes = await pieceShapes(field, season);
        for (const [side, track] of [["before", before], ["after", after]] as const) {
          if (!track) continue;
          const rig = await buildRig(robot, shapes, track, fieldView.staged);
          if (cancelled) return;
          scene.add(rig.root, rig.pieces.group);
          if (rig.estimate) scene.add(rig.estimate);
          state.current!.rigs[side] = rig;
          refresh();
        }
        // Start above the robot, looking at it from the middle of the field (never from inside a wall).
        // Where it is now, not where it spawned: opened mid-replay, or after the auto moved it to its
        // start pose, the spawn spot can be across the field and the robot would be out of view.
        const lead = (after ?? before)!;
        const start = sampleAt(lead.robot, timeRef.current) ?? lead.robot[0];
        const at = new THREE.Vector3(start.p[0] - offset.x, start.p[1] - offset.y, 0.4);
        const toCenter = new THREE.Vector3(-at.x, -at.y * 0.4, 0).normalize();
        controls.target.copy(at);
        camera.position.set(at.x + toCenter.x * 3.6, at.y + toCenter.y * 3.6, 3.4);
        refresh();
        setStatus("");
      } catch (e) {
        setStatus(String(e instanceof Error ? e.message : e));
      }
    })();

    let followed: THREE.Vector3 | undefined;
    const render = () => {
      frame = requestAnimationFrame(render);
      const s = state.current!;
      const w = el.clientWidth,
        h = el.clientHeight;
      if (renderer.domElement.width !== Math.floor(w * renderer.getPixelRatio()) || renderer.domElement.height !== Math.floor(h * renderer.getPixelRatio())) {
        renderer.setSize(w, h, false);
        stale = true;
      }
      const t = timeRef.current;
      if (s.rigs.before && s.tracks.before) pose(s.rigs.before, s.tracks.before, t, s.offset);
      if (s.rigs.after && s.tracks.after) pose(s.rigs.after, s.tracks.after, t, s.offset);
      // Follow the robot: move the camera with it, keeping the angle the person chose.
      const lead = s.rigs.after?.root ?? s.rigs.before?.root;
      if (lead) {
        const now = lead.position.clone().setZ(0.4);
        if (followed) {
          const delta = now.clone().sub(followed);
          camera.position.add(delta);
          controls.target.add(delta);
        }
        followed = now;
      }
      controls.update();
      const picture = `${t}|${viewRef.current}|${estimateRef.current}`;
      if (!stale && picture === shown) return;
      stale = false;
      shown = picture;
      const side = viewRef.current === "side" && s.rigs.before && s.rigs.after;
      // Each run's own pieces and pose estimate; overlaid, only the after run's (the before
      // robot is the ghost there, and two sets of pieces in one place would read as one jumble).
      const show = (rig: Rig | undefined, on: boolean, extras = on) => {
        if (!rig) return;
        rig.root.visible = on;
        rig.pieces.group.visible = extras;
        if (rig.estimate) rig.estimate.visible = extras && estimateRef.current;
      };
      if (side) {
        camera.aspect = w / 2 / h;
        camera.updateProjectionMatrix();
        for (const [i, which] of (["before", "after"] as const).entries()) {
          show(s.rigs.before, which === "before");
          show(s.rigs.after, which === "after");
          setGhost(s.rigs.before!, false);
          renderer.setViewport((i * w) / 2, 0, w / 2, h);
          renderer.setScissor((i * w) / 2, 0, w / 2, h);
          renderer.render(scene, camera);
        }
      } else {
        show(s.rigs.before, true, !s.rigs.after);
        show(s.rigs.after, true);
        if (s.rigs.before) setGhost(s.rigs.before, !!s.rigs.after);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setViewport(0, 0, w, h);
        renderer.setScissor(0, 0, w, h);
        renderer.render(scene, camera);
      }
      frames++;
    };
    render();
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      controls.dispose();
      scene.environment?.dispose();
      pmrem.dispose();
      renderer.dispose();
      // Give the GL context back now: WebKit allows only a few at once, and a context left for
      // garbage collection counts against the next replay's.
      renderer.forceContextLoss();
      el.removeChild(renderer.domElement);
      onCanvas?.(null);
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="mx-replay-3d" ref={host} aria-label="3D replay (drag to orbit, scroll to zoom)">
      {status && <p className="mx-replay-3d-status">{status}</p>}
      {view === "side" && logs.before && logs.after && !status && (
        <>
          <span className="mx-replay-3d-tag is-left">Before</span>
          <span className="mx-replay-3d-tag is-right">After</span>
        </>
      )}
    </div>
  );
}
