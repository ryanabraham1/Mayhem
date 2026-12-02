#!/usr/bin/env node
/**
 * Generate lib-cpp/include/mayhem/games/rebuilt2026_hub_mesh.hpp: the 2026 REBUILT HUB's
 * collision surfaces for FUEL, from the official FE-2026 field CAD as AdvantageScope ships it
 * (Field3d_2026FRCFieldV2/model.glb: metres, Y up, origin at the field centre, blue at -x).
 *
 *   node scripts/rebuilt2026-cad.mjs [path/to/model.glb]
 *
 * Without a path it reads AdvantageScope's downloaded copy (macOS / Linux / Windows app data).
 * Output frame: hub-local FIELD axes for the blue HUB (x toward the NEUTRAL ZONE, y left, z up),
 * origin on the carpet at the HUB centre. The red HUB is the same turned 180 degrees about z.
 *
 * Every panel, ramp, funnel and FUEL-counter part a ball can touch is kept; vertices are
 * clustered on a 1 cm grid (Rossignac-Borrel), which folds each sheet's two faces into one
 * surface (all a two-sided collider needs) and drops rivet holes, PEM nuts and chamfers.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "lib-cpp/include/mayhem/games/rebuilt2026_hub_mesh.hpp");
const ASSET = "Field3d_2026FRCFieldV2/model.glb";
const DEFAULTS = [
  join(homedir(), "Library/Application Support/AdvantageScope/autoAssets", ASSET),
  join(homedir(), ".config/AdvantageScope/autoAssets", ASSET),
  join(process.env.APPDATA ?? "", "AdvantageScope/autoAssets", ASSET),
];
const SRC = process.argv[2] ?? DEFAULTS.find((p) => existsSync(p));
if (!SRC || !existsSync(SRC)) {
  console.error(`No field model. Pass the path to AdvantageScope's ${ASSET}.`);
  process.exit(1);
}

const FIELD_LENGTH = 16.541, FIELD_WIDTH = 8.069;
// The HUB centre: the middle of the HUB BASE (GE-26301-01) in the CAD, 4.6256 m from the blue
// ALLIANCE WALL on the field's centre line (the AprilTag layout agrees).
const HUB = { x: 4.6256, y: 4.0345 };
const GRID = 0.01;

// The parts a FUEL can touch, by part-name prefix (whole subtrees: sheet + its hardware).
const PARTS = [
  "GE-26305: Hub Side Panel",
  "GE-26308: Hub Front Panel, Top",
  "GE-26328: Hub Front Panel, Bottom",
  "GE-26306: Hub Rear Panel, Bottom",
  "GE-26309: Hub Front Diffuser",
  "GE-26310: Hub Rear Diffuser",
  "GE-26311: Hub Side Diffuser",
  "GE-26304: Hub Roof Panel",
  "GE-26303-01: Hub Roof Riser, Right",
  "GE-26313-01: Hub Roof Riser, Left",
  "GE-26329: Hub Funnel Side",
  "GE-26315-01: Hub Funnel Base",
  "GE-26331: Hub Internal Wall",
  "GE-26333: Hub Ramp, Large",
  "GE-26332: Hub Ramp, Small",
  "GE-26316-01: Hub Ramp Angle",
  "GE-26312-01: Hub Crossbar",
  // The FUEL counter (GE-264xx): plates, lane dividers, deflectors, inlet funnels, gearbox cover.
  // Its driven 2 in wheels are not colliders: the game drives balls along the lanes instead.
  "GE-26401: Counter Side Plate",
  "GE-26402: Top Plate",
  "GE-26403: Bottom Plate",
  "GE-26404: Counter Middle Divider",
  "GE-26405: Ball Deflector",
  "GE-26407-01: Inlet Funnel",
  "GE-26417: Gearbox Cover",
];
const NET = "GE-26318: Hub Net (Aesthetic)";
const WHEEL = "2in Tread";

// --- glb -----------------------------------------------------------------------------------
const data = readFileSync(SRC);
const jsonLength = data.readUInt32LE(12);
const doc = JSON.parse(data.subarray(20, 20 + jsonLength).toString("utf8"));
const binStart = 20 + jsonLength + 8;
const TYPES = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
function accessor(i) {
  const a = doc.accessors[i];
  const view = doc.bufferViews[a.bufferView];
  const Type = TYPES[a.componentType];
  const n = COMPONENTS[a.type];
  const offset = binStart + (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const stride = view.byteStride ?? Type.BYTES_PER_ELEMENT * n;
  const out = new Float64Array(a.count * n);
  for (let k = 0; k < a.count; k++)
    for (let c = 0; c < n; c++) {
      const at = offset + k * stride + c * Type.BYTES_PER_ELEMENT;
      out[k * n + c] =
        Type === Float32Array ? data.readFloatLE(at) : Type === Uint32Array ? data.readUInt32LE(at) : Type === Uint16Array ? data.readUInt16LE(at) : data.readUInt8(at);
    }
  return out;
}
function local(node) {
  if (node.matrix) return node.matrix.slice();
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];
  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  // Column-major 4x4: T * R * S.
  return [
    (1 - 2 * (y * y + z * z)) * sx, (2 * (x * y + z * w)) * sx, (2 * (x * z - y * w)) * sx, 0,
    (2 * (x * y - z * w)) * sy, (1 - 2 * (x * x + z * z)) * sy, (2 * (y * z + x * w)) * sy, 0,
    (2 * (x * z + y * w)) * sz, (2 * (y * z - x * w)) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}
function multiply(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
const world = new Map();
(function walk(list, parent) {
  for (const i of list) {
    const m = multiply(parent, local(doc.nodes[i]));
    world.set(i, m);
    walk(doc.nodes[i].children ?? [], m);
  }
})(doc.scenes[doc.scene ?? 0].nodes, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/** Field-frame triangles (flat [x,y,z]*3 per triangle) of node i and everything under it. */
function subtreeTriangles(i, out = []) {
  const node = doc.nodes[i];
  if (node.mesh !== undefined) {
    const m = world.get(i);
    for (const p of doc.meshes[node.mesh].primitives) {
      const pos = accessor(p.attributes.POSITION);
      const count = pos.length / 3;
      const idx = p.indices !== undefined ? accessor(p.indices) : Float64Array.from({ length: count }, (_, k) => k);
      const field = new Float64Array(count * 3);
      for (let k = 0; k < count; k++) {
        const x = pos[3 * k], y = pos[3 * k + 1], z = pos[3 * k + 2];
        const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
        const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
        const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
        // CAD (Y up, origin at the field centre) -> field frame (Z up, origin at the blue wall's right corner).
        field[3 * k] = wx + FIELD_LENGTH / 2;
        field[3 * k + 1] = FIELD_WIDTH / 2 - wz;
        field[3 * k + 2] = wy;
      }
      for (let t = 0; t < idx.length; t += 3) out.push([0, 1, 2].map((c) => [...field.subarray(3 * idx[t + c], 3 * idx[t + c] + 3)]));
    }
  }
  for (const c of node.children ?? []) subtreeTriangles(c, out);
  return out;
}
const named = (prefix) => doc.nodes.map((n, i) => [n.name ?? "", i]).filter(([n]) => n.startsWith(prefix)).map(([, i]) => i);
/** The blue HUB's copy: hub-local coordinates. */
function blueHub(prefix) {
  const out = [];
  for (const i of named(prefix)) {
    const tris = subtreeTriangles(i);
    if (!tris.length) continue;
    const cx = tris.reduce((s, t) => s + t[0][0], 0) / tris.length;
    if (cx > FIELD_LENGTH / 2) continue;
    for (const t of tris) out.push(t.map(([x, y, z]) => [x - HUB.x, y - HUB.y, z]));
  }
  return out;
}

// --- weld ----------------------------------------------------------------------------------
const vertices = [];
const index = new Map();
const triangles = [];
const seen = new Set();
const perPart = [];
for (const prefix of PARTS) {
  let n = 0;
  for (const t of blueHub(prefix)) {
    const ids = t.map(([x, y, z]) => {
      const key = `${Math.round(x / GRID)},${Math.round(y / GRID)},${Math.round(z / GRID)}`;
      if (!index.has(key)) {
        index.set(key, vertices.length);
        // The cluster's representative: its first vertex, to 0.1 mm.
        vertices.push([x, y, z].map((v) => Math.round(v * 1e4) / 1e4));
      }
      return index.get(key);
    });
    if (ids[0] === ids[1] || ids[1] === ids[2] || ids[0] === ids[2]) continue;
    const key = [...ids].sort((a, b) => a - b).join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    triangles.push(ids);
    n++;
  }
  perPart.push(`${prefix}: ${n}`);
}
if (vertices.length > 65535) throw new Error(`${vertices.length} vertices do not fit 16-bit indices`);

// The aesthetic net: least-squares plane through its vertices, as a rectangle.
const netPts = blueHub(NET).flat();
const mean = [0, 1, 2].map((k) => netPts.reduce((s, p) => s + p[k], 0) / netPts.length);
// The net hangs in a plane containing the y axis: fit z = a + b x over x-z.
let sxx = 0, sxz = 0;
for (const [x, , z] of netPts) { sxx += (x - mean[0]) ** 2; sxz += (x - mean[0]) * (z - mean[2]); }
// Steep: regress x on z instead.
let szz = 0;
for (const [, , z] of netPts) szz += (z - mean[2]) ** 2;
const dxdz = sxz / szz;
const along = (p) => p[2];
const zMin = Math.min(...netPts.map(along)), zMax = Math.max(...netPts.map(along));
const yMin = Math.min(...netPts.map((p) => p[1])), yMax = Math.max(...netPts.map((p) => p[1]));
const xAt = (z) => mean[0] + dxdz * (z - mean[2]);

// Counter wheels: the lane drive. Each tread's centre; the lanes run down the bottom plate.
const wheels = named(WHEEL)
  .map((i) => subtreeTriangles(i))
  .filter((t) => t.length && t[0][0][0] < FIELD_LENGTH / 2)
  .map((tris) => {
    const pts = tris.flat();
    return [0, 1, 2].map((k) => (Math.min(...pts.map((p) => p[k])) + Math.max(...pts.map((p) => p[k]))) / 2 - (k === 0 ? HUB.x : k === 1 ? HUB.y : 0));
  });
const wx = wheels.map((w) => w[0]), wz = wheels.map((w) => w[2]);

const f = (v) => (Math.abs(v) < 5e-5 ? "0" : v.toFixed(4).replace(/0+$/, "").replace(/\.$/, ""));
const lines = [];
lines.push("#pragma once");
lines.push("// GENERATED by scripts/rebuilt2026-cad.mjs from the official FE-2026 REBUILT field CAD");
lines.push("// (AdvantageScope Field3d_2026FRCFieldV2). Do not edit; rerun the script.");
lines.push("//");
lines.push("// The blue HUB's FUEL collision surfaces in its hub-local frame: field axes (x toward the");
lines.push("// NEUTRAL ZONE, y left, z up), origin on the carpet at the HUB centre. The red HUB is the same");
lines.push("// turned 180 degrees about z. Vertices clustered on a 1 cm grid (sheets fold to one surface).");
for (const p of perPart) lines.push(`//   ${p}`);
lines.push("#include <cstdint>");
lines.push("");
lines.push("namespace mayhem::games::rebuilt2026::cad {");
lines.push("");
lines.push(`inline constexpr int kHubVertexCount = ${vertices.length};`);
lines.push(`inline constexpr int kHubTriangleCount = ${triangles.length};`);
lines.push("inline constexpr float kHubVertices[] = {");
for (let i = 0; i < vertices.length; i += 6) lines.push("    " + vertices.slice(i, i + 6).map((v) => v.map(f).join(", ")).join(", ") + ",");
lines.push("};");
lines.push("inline constexpr std::uint16_t kHubIndices[] = {");
for (let i = 0; i < triangles.length; i += 10) lines.push("    " + triangles.slice(i, i + 10).map((t) => t.join(", ")).join(", ") + ",");
lines.push("};");
lines.push("");
lines.push("/** GE-26318 aesthetic net on the NEUTRAL ZONE side: a plane through x = netX0 + netSlope (z - netZ0). */");
lines.push(`inline constexpr double kNetX0 = ${f(xAt(zMin))}, kNetZ0 = ${f(zMin)}, kNetZ1 = ${f(zMax)};`);
lines.push(`inline constexpr double kNetSlope = ${f(dxdz)};  // dx/dz`);
lines.push(`inline constexpr double kNetY0 = ${f(yMin)}, kNetY1 = ${f(yMax)};`);
lines.push("");
lines.push("/** FUEL counter: centres of its 2 in treaded wheels along the lanes (x, z), hub-local. */");
lines.push(`inline constexpr double kCounterWheelX0 = ${f(Math.min(...wx))}, kCounterWheelX1 = ${f(Math.max(...wx))};`);
lines.push(`inline constexpr double kCounterWheelZ0 = ${f(Math.min(...wz))}, kCounterWheelZ1 = ${f(Math.max(...wz))};`);
lines.push("");
lines.push("}  // namespace mayhem::games::rebuilt2026::cad");
writeFileSync(OUT, lines.join("\n") + "\n");
console.log(`${triangles.length} triangles, ${vertices.length} vertices -> ${OUT}`);
for (const p of perPart) console.log("  " + p);
console.log("net", xAt(zMin).toFixed(4), zMin.toFixed(4), zMax.toFixed(4), dxdz.toFixed(4), yMin.toFixed(4), yMax.toFixed(4));
console.log("wheels", wheels.length, Math.min(...wx).toFixed(4), Math.max(...wx).toFixed(4), Math.min(...wz).toFixed(4), Math.max(...wz).toFixed(4));
