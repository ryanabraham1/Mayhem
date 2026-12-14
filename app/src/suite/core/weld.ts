/**
 * Mesh simplification for the 3D views: weld every vertex onto a grid (vertex clustering,
 * Rossignac-Borrel) and drop the triangles that collapse. On a CAD field at 1 cm this keeps every
 * shape a person can see from the driver station and drops rivet holes, chamfers, fastener
 * threads and the inside of sheet metal: the 2026 field goes from 4.3M triangles to 0.47M.
 */

/** One mesh: positions (x, y, z) already in the shared frame, and its triangles (or none: a soup). */
export interface WeldPart {
  positions: Float32Array;
  index?: Uint32Array | Uint16Array;
}

export interface Welded {
  positions: Float32Array;
  index: Uint32Array;
}

/** Cells per axis: ±(SPAN/2) cells around the origin, packed into one exact number. */
const SPAN = 1 << 17;

/**
 * Every part merged into one mesh, welded on a `grid` (metres). A vertex keeps the position of the
 * first vertex in its cell, so most stay exact. Triangles that collapse, and the second copy of
 * any triangle (the two faces of a sheet), are dropped.
 */
export function weld(parts: WeldPart[], grid: number): Welded {
  const cells = new Map<number, number>();
  const positions: number[] = [];
  const index: number[] = [];
  const faces = new Map<number, number | number[]>();
  const cell = (x: number) => Math.min(SPAN - 1, Math.max(0, Math.round(x / grid) + SPAN / 2));
  for (const part of parts) {
    const p = part.positions;
    const ids = new Uint32Array(p.length / 3);
    for (let i = 0; i < ids.length; i++) {
      const [x, y, z] = [p[3 * i], p[3 * i + 1], p[3 * i + 2]];
      const key = (cell(x) * SPAN + cell(y)) * SPAN + cell(z);
      let id = cells.get(key);
      if (id === undefined) {
        id = positions.length / 3;
        cells.set(key, id);
        positions.push(x, y, z);
      }
      ids[i] = id;
    }
    const n = part.index ? part.index.length : ids.length;
    for (let t = 0; t + 2 < n; t += 3) {
      const at = (k: number) => ids[part.index ? part.index[t + k] : t + k];
      const [a, b, c] = [at(0), at(1), at(2)];
      if (a === b || b === c || a === c) continue;
      // The same three vertices in any order and winding are one triangle.
      const [lo, mid, hi] = [a, b, c].sort((u, v) => u - v);
      const key = lo * 0x4000000 + mid;
      const seen = faces.get(key);
      if (seen === hi || (Array.isArray(seen) && seen.includes(hi))) continue;
      faces.set(key, seen === undefined ? hi : Array.isArray(seen) ? [...seen, hi] : [seen, hi]);
      index.push(a, b, c);
    }
  }
  return { positions: Float32Array.from(positions), index: Uint32Array.from(index) };
}

export interface Shaded {
  positions: Float32Array;
  normals: Float32Array;
  index: Uint32Array;
}

/**
 * Normals for a welded mesh that keep its look: smooth across gentle curves (a tube, the hub's
 * funnel), sharp where faces meet at more than `creaseDegrees` (a box's edges). A vertex is split
 * once per sharp side, so the mesh stays indexed.
 */
export function creased({ positions: p, index }: Welded, creaseDegrees = 30): Shaded {
  const faces = index.length / 3;
  const vertices = p.length / 3;
  // Each face's normal: its length is twice the face's area, so bigger faces count for more.
  const fn = new Float32Array(faces * 3);
  for (let f = 0; f < faces; f++) {
    const [a, b, c] = [index[3 * f] * 3, index[3 * f + 1] * 3, index[3 * f + 2] * 3];
    const [ux, uy, uz] = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
    const [vx, vy, vz] = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    fn[3 * f] = uy * vz - uz * vy;
    fn[3 * f + 1] = uz * vx - ux * vz;
    fn[3 * f + 2] = ux * vy - uy * vx;
  }
  // The faces around each vertex (compressed rows).
  const start = new Uint32Array(vertices + 1);
  for (const v of index) start[v + 1]++;
  for (let v = 0; v < vertices; v++) start[v + 1] += start[v];
  const fill = start.slice(0, vertices);
  const around = new Uint32Array(index.length);
  for (let i = 0; i < index.length; i++) around[fill[index[i]]++] = i;

  const cos = Math.cos((creaseDegrees * Math.PI) / 180);
  const unit = (f: number) => {
    const l = Math.hypot(fn[3 * f], fn[3 * f + 1], fn[3 * f + 2]) || 1;
    return [fn[3 * f] / l, fn[3 * f + 1] / l, fn[3 * f + 2] / l];
  };
  const outP: number[] = [];
  const outN: number[] = [];
  const outIndex = new Uint32Array(index.length);
  for (let v = 0; v < vertices; v++) {
    // Group the corners at this vertex by which way their faces point; each group is one vertex.
    const groups: { ref: number[]; sum: number[]; id: number }[] = [];
    for (let k = start[v]; k < start[v + 1]; k++) {
      const corner = around[k];
      const f = (corner / 3) | 0;
      const n = unit(f);
      let g = groups.find(({ ref }) => ref[0] * n[0] + ref[1] * n[1] + ref[2] * n[2] >= cos);
      if (!g) {
        g = { ref: n, sum: [0, 0, 0], id: outP.length / 3 };
        groups.push(g);
        outP.push(p[3 * v], p[3 * v + 1], p[3 * v + 2]);
        outN.push(0, 0, 0);
      }
      g.sum[0] += fn[3 * f];
      g.sum[1] += fn[3 * f + 1];
      g.sum[2] += fn[3 * f + 2];
      outIndex[corner] = g.id;
    }
    for (const g of groups) {
      const l = Math.hypot(g.sum[0], g.sum[1], g.sum[2]) || 1;
      for (let k = 0; k < 3; k++) outN[3 * g.id + k] = g.sum[k] / l;
    }
  }
  return { positions: Float32Array.from(outP), normals: Float32Array.from(outN), index: outIndex };
}
