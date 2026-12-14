import { describe, expect, it } from "vitest";
import { knownTag, tagCells, tagCount } from "../src/three/aprilTags.ts";

const bits = (cells: boolean[][], inner: number) =>
  cells
    .slice(2, 2 + inner)
    .flatMap((row) => row.slice(2, 2 + inner))
    .map((w) => (w ? "1" : "0"))
    .join("");

describe("AprilTag patterns", () => {
  it("draws the AprilTag library's codes inside the black border and white margin", () => {
    // tag36h11 id 0 is 0xd5d628584, tag16h5 id 0 is 0x231b (the AprilTag library's first codes).
    expect(BigInt(`0b${bits(tagCells("36h11", 0), 6)}`)).toBe(0xd5d628584n);
    expect(BigInt(`0b${bits(tagCells("16h5", 0), 4)}`)).toBe(0x231bn);
    for (const [family, n] of [["36h11", 10], ["16h5", 8]] as const) {
      const cells = tagCells(family, 3);
      expect(cells).toHaveLength(n);
      for (let i = 0; i < n; i++) {
        expect(cells[0][i] && cells[n - 1][i] && cells[i][0] && cells[i][n - 1]).toBe(true);
        if (i > 0 && i < n - 1) expect(cells[1][i] || cells[n - 2][i] || cells[i][1] || cells[i][n - 2]).toBe(false);
      }
    }
    expect([tagCount("36h11"), tagCount("16h5")]).toEqual([587, 30]);
  });

  it("gives every tag its own picture; a missing or unknown ID has no bits (the 3D field draws AdvantageScope's smiley there)", () => {
    const seen = new Set(Array.from({ length: 587 }, (_, i) => bits(tagCells("36h11", i), 6)));
    expect(seen.size).toBe(587);
    for (const id of [undefined, -1, 587, 2.5]) {
      expect(knownTag("36h11", id)).toBe(false);
      expect(bits(tagCells("36h11", id), 6)).toBe("0".repeat(36));
    }
    expect([knownTag("36h11", 0), knownTag("36h11", 586), knownTag("16h5", 29), knownTag("16h5", 30)]).toEqual([true, true, true, false]);
  });
});
