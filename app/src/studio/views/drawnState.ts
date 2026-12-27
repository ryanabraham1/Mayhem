/** What the 3D field last drew, to tell whether drawing again would change the picture. While a robot is live its
 * log grows ten times a second whether or not anything on the field moved, and a frame of the season's field model
 * (4 million triangles) can take a slow GPU, or a CPU drawing WebGL, seconds. */
import * as THREE from "three";

const SAME = 1e-6;

type Lines = THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material>;

export class DrawnState {
  private values: number[] = [];
  private n = 0;
  private same = true;

  private put(v: number) {
    const was = this.values[this.n];
    // A NaN that stays NaN is no change, nor is a micrometre (the orbit controls round differently every frame). The
    // value last drawn is kept, so many small steps still add up to one.
    if (!Object.is(was, v) && !(Math.abs(was - v) < SAME)) {
      this.values[this.n] = v;
      this.same = false;
    }
    this.n++;
  }

  private putAll(values: ArrayLike<number>, count: number) {
    for (let i = 0; i < count; i++) this.put(values[i]);
  }

  private material(m: THREE.Material) {
    const look = m as THREE.Material & { color?: THREE.Color; linewidth?: number };
    this.put(m.id);
    this.put(m.version);
    this.put(m.opacity);
    this.put(look.color?.getHex() ?? -1);
    this.put(look.linewidth ?? -1);
  }

  private object(o: THREE.Object3D) {
    this.put(o.id);
    this.put(o.visible ? 1 : 0);
    if (!o.visible) return;
    if (o.matrixAutoUpdate) {
      this.putAll(o.position.toArray(), 3);
      this.putAll(o.quaternion.toArray(), 4);
      this.putAll(o.scale.toArray(), 3);
    } else this.putAll(o.matrix.elements, 16);
    const mesh = o as THREE.Mesh;
    if (mesh.geometry) {
      this.put(mesh.geometry.id);
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) this.material(m);
    }
    if (o instanceof THREE.InstancedMesh) {
      this.put(o.count);
      this.putAll(o.instanceMatrix.array, o.count * 16);
      if (o.instanceColor) this.putAll(o.instanceColor.array, o.count * 3);
    }
    // Thick lines, whose buffer is rewritten in place.
    const starts = (o as Lines).geometry?.getAttribute?.("instanceStart") as THREE.InterleavedBufferAttribute | undefined;
    if (starts) {
      const count = Math.min(starts.count, (o as Lines).geometry.instanceCount);
      this.put(count);
      this.putAll(starts.data.array, count * starts.data.stride);
    }
    for (const c of o.children) this.object(c);
  }

  /** Whether `objects` (with all they hold) or the `other` numbers differ from the last call's. */
  changed(objects: Iterable<THREE.Object3D>, other: number[]): boolean {
    this.n = 0;
    this.same = true;
    this.putAll(other, other.length);
    for (const o of objects) this.object(o);
    if (this.values.length !== this.n) {
      this.values.length = this.n;
      this.same = false;
    }
    return !this.same;
  }
}
