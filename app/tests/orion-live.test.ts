import { describe, expect, it } from "vitest";
import { WPILogWriter } from "../src/studio/core/logwriter.ts";
import { indexWPILog } from "../src/studio/core/wpilog.ts";
import { LogData } from "../src/studio/core/source.ts";
import { cameraInfo, cameraNow, decodeObservation, orionCameras, orionSimActive, toRendered, verticalFov } from "../src/studio/core/orion.ts";

/** An orion.obs.v1 observation (orion-vision docs/NT_SCHEMA.md), written field by field. */
function observation(tags: { id: number; used?: boolean; corners: [number, number][] }[], opts: { flags?: number; latencyUs?: number; fps?: number } = {}) {
  const b = new Uint8Array(40 + 100 + 112 * tags.length);
  const v = new DataView(b.buffer);
  v.setUint8(0, 1);
  v.setUint8(1, opts.flags ?? 1);
  v.setUint16(2, tags.length, true);
  v.setUint32(4, 77, true);
  v.setBigInt64(8, 1_234_567n, true);
  v.setUint32(16, opts.latencyUs ?? 12_500, true);
  v.setUint16(24, 1280, true);
  v.setUint16(26, 800, true);
  v.setFloat32(28, opts.fps ?? 50, true);
  tags.forEach((t, i) => {
    const at = 140 + 112 * i;
    v.setInt16(at, t.id, true);
    v.setUint8(at + 3, t.used ? 1 : 0);
    t.corners.forEach(([x, y], c) => (v.setFloat32(at + 8 + c * 8, x, true), v.setFloat32(at + 12 + c * 8, y, true)));
  });
  return b;
}
const QUAD: [number, number][] = [
  [100, 300],
  [200, 300],
  [200, 200],
  [100, 200],
];
const INFO = [1280, 800, 900, 900, 640, 400, 0, 0, 0, 0, 0];

describe("Orion observations (orion.obs.v1)", () => {
  it("reads the header and every tag's id, corners and whether it was used in the pose", () => {
    const o = decodeObservation(observation([{ id: 26, used: true, corners: QUAD }, { id: 9, corners: QUAD }], { flags: 3 }))!;
    expect(o).toMatchObject({ frame: 77, captureUs: 1_234_567, latencyMs: 12.5, width: 1280, height: 800, fps: 50, poseValid: true });
    expect(o.tags.map((t) => [t.id, t.usedInPose])).toEqual([
      [26, true],
      [9, false],
    ]);
    expect(o.tags[0].corners).toEqual(QUAD);
  });

  it("refuses another version, a truncated payload and anything that isn't bytes", () => {
    const other = observation([]);
    other[0] = 2;
    expect(decodeObservation(other)).toBeUndefined();
    expect(decodeObservation(observation([{ id: 1, corners: QUAD }]).slice(0, 200))).toBeUndefined();
    expect(decodeObservation([1, 2, 3])).toBeUndefined();
    expect(decodeObservation(undefined)).toBeUndefined();
  });
});

describe("Orion camera lens", () => {
  it("reads camera_info and its vertical field of view", () => {
    const info = cameraInfo(INFO)!;
    expect(info).toMatchObject({ width: 1280, height: 800, fx: 900, fy: 900, cx: 640, cy: 400 });
    expect(verticalFov(info)).toBeCloseTo((2 * Math.atan(400 / 900) * 180) / Math.PI, 9);
    expect(cameraInfo([1280, 800, 0, 900, 640, 400])).toBeUndefined();
    expect(cameraInfo([1280, 800])).toBeUndefined();
    expect(cameraInfo("x")).toBeUndefined();
  });

  it("places a raw pixel where the rendered pinhole camera draws it", () => {
    // No distortion and the principal point at the centre: unchanged.
    expect(toRendered(cameraInfo(INFO)!, 900, 250)).toEqual([900, 250]);
    // An off-centre principal point moves to the centre; fx ≠ fy draws with fy.
    const shifted = cameraInfo([1280, 800, 1000, 900, 600, 420])!;
    const [x, y] = toRendered(shifted, 600 + 1000 * 0.2, 420 + 900 * 0.1);
    expect(x).toBeCloseTo(640 + 900 * 0.2, 6);
    expect(y).toBeCloseTo(400 + 900 * 0.1, 6);
  });

  it("undoes OpenCV distortion", () => {
    const k1 = -0.2,
      k2 = 0.05;
    const info = cameraInfo([1280, 800, 900, 900, 640, 400, k1, k2, 0, 0, 0])!;
    // An ideal point (0.3, -0.2) distorted by the same model…
    const [x, y] = [0.3, -0.2];
    const r2 = x * x + y * y;
    const radial = 1 + k1 * r2 + k2 * r2 * r2;
    const [u, v] = [640 + 900 * x * radial, 400 + 900 * y * radial];
    // …comes back to where the ideal camera draws it.
    const [rx, ry] = toRendered(info, u, v);
    expect(rx).toBeCloseTo(640 + 900 * x, 3);
    expect(ry).toBeCloseTo(400 + 900 * y, 3);
  });
});

describe("Orion cameras in a log", () => {
  const s = (seconds: number) => seconds * 1e6;
  function simLog() {
    const w = new WPILogWriter("orion test", 1 << 16);
    const active = w.entry("NT:/orion/sim/active", "boolean");
    const status = w.entry("NT:/orion/status/uptime", "double");
    const info = w.entry("NT:/orion/front/camera_info", "double[]");
    const obs = w.entry("NT:/orion/front/observation", "raw");
    const mount = w.entry("NT:/orion/front/sim/robot_to_camera", "double[]");
    const fps = w.entry("NT:/orion/front/fps", "double");
    const backIds = w.entry("NT:/orion/back/tag_ids", "int64[]");
    const recording = w.entry("NT:/orion/side/recording/file", "string");
    w.boolean(active, s(0), false, false);
    w.boolean(active, s(2), true, false);
    w.double(status, s(0), 1, false);
    w.doubles(info, s(0), INFO, false);
    w.doubles(mount, s(0), [0.3, 0, 0.5, 1, 0, 0, 0], false);
    w.double(fps, s(0), 48, false);
    w.bytes(obs, s(1), observation([{ id: 26, corners: QUAD }]), false);
    w.bytes(obs, s(3), observation([]), false);
    w.bytes(backIds, s(1), new Uint8Array(8), false);
    w.string(recording, s(0), "x.mkv", false);
    const buf = w.finish();
    return new LogData("orion.wpilog", buf, indexWPILog(buf));
  }

  it("finds each camera's topics and skips Orion's own (status, sim) and cameras with nothing to show", () => {
    const log = simLog();
    const cams = orionCameras(log);
    expect(cams.map((c) => c.name)).toEqual(["back", "front"]);
    const front = cams.find((c) => c.name === "front")!;
    expect(front).toMatchObject({ observation: "NT:/orion/front/observation", cameraInfo: "NT:/orion/front/camera_info", fps: "NT:/orion/front/fps", mount: "NT:/orion/front/sim/robot_to_camera" });
    expect(orionSimActive(log, 1)).toBe(false);
    expect(orionSimActive(log, 2.5)).toBe(true);
  });

  it("says what a camera saw at a time, and how long ago its latest frame was", () => {
    const log = simLog();
    const front = orionCameras(log).find((c) => c.name === "front")!;
    const at1 = cameraNow(log, front, 1.5);
    expect(at1.tagIds).toEqual([26]);
    expect(at1.fps).toBe(48);
    expect(at1.latencyMs).toBe(12.5);
    expect(at1.age).toBeCloseTo(0.5, 6);
    expect(at1.info?.width).toBe(1280);
    expect(cameraNow(log, front, 3.2).tagIds).toEqual([]);
    expect(cameraNow(log, front, 0.5).observation).toBeUndefined();
  });
});
