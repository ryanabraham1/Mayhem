// What a 3D view really draws, as plain numbers: the visual check (e2e/sim-visual.spec.ts) reads it
// to fail when a game piece is the wrong size or turned wrong, a robot part is not where its logged
// pose puts it, or something sits off the field. Each 3D view's canvas carries it as `mayhem3d`.
import * as THREE from "three";

type V3 = [number, number, number];
/** One drawn game piece: its bounding box centre (WPILib field metres), size along its own x, y, z, and its x axis in the field. */
export interface PieceReport {
  center: V3;
  size: V3;
  axis: V3;
}
export interface SceneReport {
  /** Frames drawn so far. */
  frames: number;
  /** The live view's quality step (0 = best) and how many times it has changed: each change draws again. */
  quality?: { step: number; changes: number };
  /** Drawn pieces by kind ("coral", "algae", "fuel"…), from the views' instanced meshes. */
  pieces: Record<string, PieceReport[]>;
  /** The field model's staged pieces by kind: shown or not. */
  staged: Record<string, boolean>;
  /** The robot: its origin, and each articulated part's joint (component origin) and the box around its meshes, field metres. */
  robot?: { origin: V3; components: { joint: V3; box: { min: V3; max: V3 } }[]; box: { min: V3; max: V3 } };
  /** The field model's box, field metres. */
  field?: { min: V3; max: V3 };
  /** AprilTags drawn as tags (config tags): id, face centre and the way the face looks. */
  tags: { id?: number; center: V3; normal: V3 }[];
  /** AprilTags modelled in the field itself (2025): id and where its pattern is. */
  tagSpots: { id: number; center: V3 }[];
  /** Visible meshes (not the field's, robot's or pieces') and where they are, to catch strays. */
  others: { name: string; min: V3; max: V3 }[];
}

const v = (p: THREE.Vector3, offset: THREE.Vector2): V3 => [p.x + offset.x, p.y + offset.y, p.z];
const boxOf = (o: THREE.Object3D, offset: THREE.Vector2) => {
  const b = new THREE.Box3().setFromObject(o);
  return { min: v(b.min, offset), max: v(b.max, offset) };
};
const visible = (o: THREE.Object3D) => {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
};

/**
 * The report for a scene whose WPILib field origin is at -offset. Pieces are the instanced meshes in
 * groups named "pieces:<kind>" (the first part of each piece), the robot is the object named
 * "robot" with its articulated parts "component:<i>", the field is "field", staged pieces are
 * "staged:<kind>", tags are meshes with userData.tagId.
 */
export function sceneReport(scene: THREE.Scene, offset: THREE.Vector2, frames: number): SceneReport {
  scene.updateMatrixWorld(true);
  const report: SceneReport = { frames, pieces: {}, staged: {}, tags: [], tagSpots: [], others: [] };
  const m = new THREE.Matrix4();
  const box = new THREE.Box3();
  const pos = new THREE.Vector3(),
    quat = new THREE.Quaternion(),
    scale = new THREE.Vector3();
  const owned = new Set<THREE.Object3D>();
  scene.traverse((o) => {
    if (o.name.startsWith("pieces:") && visible(o)) {
      const kind = o.name.slice(7);
      const mesh = o.children.find((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh);
      const list: PieceReport[] = [];
      if (mesh) {
        mesh.geometry.computeBoundingBox();
        const local = mesh.geometry.boundingBox!;
        for (let i = 0; i < mesh.count; i++) {
          mesh.getMatrixAt(i, m);
          m.premultiply(mesh.matrixWorld);
          box.copy(local).applyMatrix4(m);
          m.decompose(pos, quat, scale);
          const size = local.getSize(new THREE.Vector3()).multiply(scale);
          const axis = new THREE.Vector3(1, 0, 0).applyQuaternion(quat);
          list.push({ center: v(local.getCenter(new THREE.Vector3()).applyMatrix4(m), offset), size: [size.x, size.y, size.z], axis: [axis.x, axis.y, axis.z] });
        }
      }
      report.pieces[kind] = list;
      o.traverse((c) => owned.add(c));
    }
    if (o.name.startsWith("staged:")) report.staged[o.name.slice(7)] = visible(o);
    if (o.name === "field") {
      report.field = boxOf(o, offset);
      o.traverse((c) => owned.add(c));
    }
    if (o.name === "robot") {
      const components: NonNullable<SceneReport["robot"]>["components"] = [];
      o.traverse((c) => {
        const i = /^component:(\d+)$/.exec(c.name);
        if (i) components[Number(i[1])] = { joint: v(c.getWorldPosition(new THREE.Vector3()), offset), box: boxOf(c, offset) };
      });
      report.robot = { origin: v(o.getWorldPosition(new THREE.Vector3()), offset), components, box: boxOf(o, offset) };
      o.traverse((c) => owned.add(c));
    }
    const spot = /^tagspot:(\d+)$/.exec(o.name);
    if (spot) report.tagSpots.push({ id: Number(spot[1]), center: v(o.getWorldPosition(new THREE.Vector3()), offset) });
    if (o.userData.tagId !== undefined || o.name.startsWith("AprilTag")) {
      const n = new THREE.Vector3(1, 0, 0).transformDirection(o.matrixWorld);
      report.tags.push({ id: o.userData.tagId, center: v(o.getWorldPosition(new THREE.Vector3()), offset), normal: [n.x, n.y, n.z] });
    }
  });
  scene.traverse((o) => {
    if (owned.has(o) || !(o instanceof THREE.Mesh) || !visible(o)) return;
    if (o instanceof THREE.InstancedMesh) {
      if (!o.count) return;
      o.computeBoundingBox(); // where its instances are now, not when it was last measured
    }
    report.others.push({ name: o.name || o.type, ...boxOf(o, offset) });
  });
  return report;
}

/** What a 3D view's canvas carries for the visual check. */
export interface Inspectable {
  report: () => SceneReport;
  /** Puts the camera at `eye` looking at `target` (WPILib field metres) and redraws. */
  look: (eye: V3, target: V3) => void;
  /** Everything along the line of sight through a pixel of the canvas (CSS pixels from its top left), nearest first. */
  pick?: (x: number, y: number) => Picked[];
  /** Where the view's cameras are (field metres): the main one and the robot close-up's. */
  cameras?: () => { main: V3; inset?: V3 };
  /** The scene itself, for a check to look into (hide a part and see what changes). */
  scene?: THREE.Scene;
}

/** One surface a pixel's line of sight goes through: the mesh (and the named parts it is in), how far, and where (field metres). */
export interface Picked {
  path: string;
  distance: number;
  point: V3;
  /** The normal the surface is shaded with at that point (blended from its vertices), and its triangle's own (field frame). */
  shading?: V3;
  face?: V3;
}

/** The surfaces seen through pixel (x, y) of `canvas`, nearest first: what draws a pixel. */
export function pickAt(scene: THREE.Scene, camera: THREE.Camera, canvas: HTMLCanvasElement, offset: THREE.Vector2, x: number, y: number): Picked[] {
  const rect = canvas.getBoundingClientRect();
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2((x / rect.width) * 2 - 1, 1 - (y / rect.height) * 2), camera);
  // A line is seen through a pixel when it passes within about half a pixel of the line of sight.
  ray.params.Line.threshold = (camera instanceof THREE.PerspectiveCamera ? Math.tan((camera.fov * Math.PI) / 360) * 2 : 1) / rect.height;
  return ray
    .intersectObject(scene, true)
    .filter((h) => visible(h.object))
    .map((h) => {
      const names: string[] = [];
      for (let o: THREE.Object3D | null = h.object; o; o = o.parent) if (o.name) names.unshift(o.name);
      const material = (h.object as THREE.Mesh).material as THREE.Material | undefined;
      // The normal it is shaded with there (its vertices' normals, blended), and its face's own.
      const g = (h.object as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
      const normals = g?.getAttribute("normal");
      let shading: V3 | undefined, face: V3 | undefined;
      if (h.face && normals && h.barycoord) {
        const n = new THREE.Vector3();
        for (const [k, w] of [[h.face.a, h.barycoord.x], [h.face.b, h.barycoord.y], [h.face.c, h.barycoord.z]]) n.addScaledVector(new THREE.Vector3().fromBufferAttribute(normals, k), w);
        n.transformDirection(h.object.matrixWorld);
        shading = [n.x, n.y, n.z];
        const f = h.face.normal.clone().transformDirection(h.object.matrixWorld);
        face = [f.x, f.y, f.z];
      }
      return { path: `${h.object.type}: ${names.join(" / ")}${material && !Array.isArray(material) ? ` [${material.name || material.type}${material.transparent ? ", see-through" : ""}]` : ""}`, distance: h.distance, point: v(h.point, offset), shading, face };
    });
}

/**
 * The depth range of a whole-field view's camera (metres): near enough to look at a tag from 0.3 m, far
 * enough for the field and its stands, and no wider. A 24-bit depth buffer splits it unevenly (most of
 * its precision sits by the near plane), so a smaller near plane costs precision everywhere else:
 * at 0.05 m, faces a fraction of a millimetre apart on a reef 5 m away fought over pixels.
 */
export const FIELD_DEPTH = { near: 0.1, far: 120, minDistance: 0.3 } as const;

/** Hangs the view's report (and a camera to aim) on its canvas: `canvas.mayhem3d`, for the visual check. */
export function exposeScene(canvas: HTMLCanvasElement, view: Inspectable) {
  (canvas as HTMLCanvasElement & { mayhem3d?: Inspectable }).mayhem3d = view;
}

/** Aims an orbit camera (WPILib field metres, the scene's origin at -offset). */
export function aim(camera: THREE.Camera, target: THREE.Vector3, offset: THREE.Vector2, eye: V3, at: V3) {
  camera.position.set(eye[0] - offset.x, eye[1] - offset.y, eye[2]);
  target.set(at[0] - offset.x, at[1] - offset.y, at[2]);
  camera.lookAt(target);
}
