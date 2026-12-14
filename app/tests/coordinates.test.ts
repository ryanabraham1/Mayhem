import { describe, expect, it } from "vitest";
import "../src/studio/store.ts";
import { fieldSystemOf, frameOf, fromBlue, systemFor, toBlue, toBlue3 } from "../src/studio/views/coordinates.ts";
import { renderModeFor } from "../src/studio/views/renderMode.ts";
import type { Pane } from "../src/studio/core/layout.ts";

const L = 16,
  W = 8;
const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 9);
const pane = (origin?: string) => ({ id: "p", kind: "field3d", signals: [], options: origin ? { origin } : {} }) as unknown as Pane;
/** Yaw of a w, x, y, z quaternion. */
const yaw = (q: number[]) => Math.atan2(2 * (q[0] * q[3] + q[1] * q[2]), 1 - 2 * (q[2] ** 2 + q[3] ** 2));

describe("coordinate systems (AdvantageScope's convertFromCoordinateSystem, into the blue-wall frame)", () => {
  it("leaves blue-wall poses alone and moves the others' origins where AdvantageScope puts them", () => {
    const at = (system: Parameters<typeof frameOf>[0], red = false) => toBlue({ x: 1, y: 2, rot: 0 }, frameOf(system, red, L, W));
    expect(at("wall-blue")).toEqual({ x: 1, y: 2, rot: 0 });
    // Field centre, x toward the blue wall.
    const c = at("center-red");
    close(c.x, L / 2 - 1);
    close(c.y, W / 2 - 2);
    close(c.rot, Math.PI);
    // The robot's own alliance wall: blue as blue, red from the red corner looking back.
    expect(at("wall-alliance")).toEqual({ x: 1, y: 2, rot: 0 });
    const r = at("wall-alliance", true);
    close(r.x, L - 1);
    close(r.y, W - 2);
    // FTC: the centre, a quarter turn (AdvantageScope's center-rotated: x' = y, y' = -x, rot - 90°, then to blue-wall).
    const f = at("center-rotated");
    close(f.x, L / 2 - 2);
    close(f.y, W / 2 + 1);
    close(f.rot, Math.PI / 2);
  });

  it("goes back the same way", () => {
    for (const system of ["center-red", "center-rotated", "wall-red"] as const) {
      const fr = frameOf(system, false, L, W);
      const back = fromBlue(toBlue({ x: 3.2, y: -1.5, rot: 0.7 }, fr), fr);
      close(back.x, 3.2);
      close(back.y, -1.5);
      close(back.rot, 0.7);
    }
  });

  it("turns a 3D pose's position and heading, keeping its height and tilt", () => {
    const s = Math.sin(0.3 / 2);
    // Heading 0.3 rad about z.
    const p = toBlue3({ x: 1, y: 2, z: 0.5, q: [Math.cos(0.15), 0, 0, s] as [number, number, number, number] }, frameOf("center-red", false, L, W));
    close(p.x, L / 2 - 1);
    close(p.y, W / 2 - 2);
    close(p.z, 0.5);
    close(yaw(p.q), 0.3 + Math.PI - 2 * Math.PI);
    // A pitched pose stays pitched by the same amount after the turn.
    const pitch = toBlue3({ x: 0, y: 0, z: 0, q: [Math.cos(0.2), 0, Math.sin(0.2), 0] as [number, number, number, number] }, frameOf("center-red", false, L, W));
    close(Math.hypot(...pitch.q), 1);
    close(Math.asin(2 * (pitch.q[0] * pitch.q[2] - pitch.q[3] * pitch.q[1])), 0.4);
  });

  it("picks the pane's own origin, then the preference, then the field's convention", () => {
    expect(systemFor(pane("wall-red"), "center-red", "wall-blue")).toBe("wall-red");
    expect(systemFor(pane("auto"), "center-red", "wall-blue")).toBe("center-red");
    expect(systemFor(pane(), "automatic", "wall-alliance")).toBe("wall-alliance");
  });

  it("reads a field model's convention from its config, else its season's", () => {
    expect(fieldSystemOf({ coordinateSystem: "center-rotated" }, "Field3d_20262027FTCFieldV1")).toBe("center-rotated");
    expect(fieldSystemOf({}, "Field3d_2022FRCFieldV1")).toBe("wall-alliance");
    expect(fieldSystemOf({ coordinateSystem: "bogus" }, "Field3d_2026FRCFieldV2")).toBe("wall-blue");
  });
});

describe("3D rendering mode", () => {
  it("uses the battery mode only on battery, and only when one is set", () => {
    expect(renderModeFor("cinematic", "low-power", true)).toBe("low-power");
    expect(renderModeFor("cinematic", "low-power", false)).toBe("cinematic");
    expect(renderModeFor("standard", "", true)).toBe("standard");
  });
});
