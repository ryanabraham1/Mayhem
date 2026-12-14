import { describe, expect, it } from "vitest";
import { creased, weld } from "../src/suite/core/weld.ts";

const soup = (...tris: number[][]) => ({ positions: Float32Array.from(tris.flat()) });

describe("weld", () => {
  it("merges vertices in one grid cell, across parts", () => {
    const a = soup([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const b = soup([1.004, 0, 0, 1, 1, 0, 0, 1.003, 0]);
    const out = weld([a, b], 0.01);
    expect(out.positions.length / 3).toBe(4);
    expect(Array.from(out.index)).toEqual([0, 1, 2, 1, 3, 2]);
  });

  it("drops triangles smaller than the grid and the second face of a sheet", () => {
    const tiny = [0, 0, 0, 0.002, 0, 0, 0, 0.002, 0];
    const front = [0, 0, 0, 1, 0, 0, 0, 1, 0];
    const back = [0, 0, 0.001, 0, 1, 0.001, 1, 0, 0.001];
    const out = weld([soup(tiny, front, back)], 0.01);
    expect(out.index.length).toBe(3);
  });

  it("reads indexed meshes", () => {
    const quad = { positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), index: Uint16Array.from([0, 1, 2, 0, 2, 3]) };
    const out = weld([quad], 0.01);
    expect(Array.from(out.index)).toEqual([0, 1, 2, 0, 2, 3]);
    expect(Array.from(out.positions)).toEqual([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
  });
});

describe("creased", () => {
  // Two triangles of a flat square, and one standing up along its edge.
  const square = { positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 1]), index: Uint32Array.from([0, 1, 2, 0, 2, 3, 1, 4, 2]) };

  it("keeps a flat surface's vertices shared, with one normal", () => {
    const flat = creased({ positions: square.positions, index: square.index.slice(0, 6) });
    expect(flat.positions.length / 3).toBe(4);
    for (let i = 0; i < 4; i++) expect(Array.from(flat.normals.slice(3 * i, 3 * i + 3))).toEqual([0, 0, 1]);
  });

  it("splits vertices on a sharp edge so both sides stay flat", () => {
    const out = creased(square);
    // Vertices 1 and 2 sit on the 90° edge: one copy for each side.
    expect(out.positions.length / 3).toBe(7);
    const n = (corner: number) => Array.from(out.normals.slice(3 * out.index[corner], 3 * out.index[corner] + 3)).map((x) => Math.round(x * 1000) / 1000 + 0);
    expect(n(1)).toEqual([0, 0, 1]);
    expect(n(6)).toEqual([-1, 0, 0]);
  });
});
