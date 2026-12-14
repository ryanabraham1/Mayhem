#!/usr/bin/env node
/**
 * A small copy of a team's AdvantageScope robot model for the visual check (app/e2e/sim-visual.spec.ts):
 * each model*.glb welded on a grid (app/src/suite/core/weld.ts) into one mesh per material, frames and
 * config.json unchanged, so its parts sit and move exactly as the real model's do.
 *
 *   node scripts/make-robot-fixture.mjs <Robot_X folder> <out folder> [grid metres, default 0.006]
 */
import "./suite-imports.mjs";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(new URL("../app/package.json", import.meta.url));
const THREE = await import(require.resolve("three"));
const { GLTFLoader } = await import(require.resolve("three/examples/jsm/loaders/GLTFLoader.js"));
const { weld, creased } = await import("../app/src/suite/core/weld.ts");

const [from, out, grid = "0.006"] = process.argv.slice(2);
if (!from || !out) throw new Error("usage: make-robot-fixture.mjs <Robot_X folder> <out folder> [grid]");
mkdirSync(out, { recursive: true });
copyFileSync(join(from, "config.json"), join(out, "config.json"));

/** A GLB with one node and mesh per material: positions, normals, indices and the material's colour. */
function glb(parts) {
  const chunks = [];
  let length = 0;
  const view = (array, target) => {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    chunks.push(bytes);
    const v = { buffer: 0, byteOffset: length, byteLength: bytes.byteLength, target };
    length += bytes.byteLength;
    while (length % 4) (chunks.push(new Uint8Array(1)), length++);
    return v;
  };
  const json = { asset: { version: "2.0", generator: "Mayhem make-robot-fixture" }, scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], materials: [], accessors: [], bufferViews: [], buffers: [] };
  for (const { positions, normals, index, color, metalness, roughness, opacity, name } of parts) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i++) (min[i % 3] = Math.min(min[i % 3], positions[i])), (max[i % 3] = Math.max(max[i % 3], positions[i]));
    const at = (v) => (json.bufferViews.push(v), json.bufferViews.length - 1);
    const acc = (a) => (json.accessors.push(a), json.accessors.length - 1);
    const p = acc({ bufferView: at(view(positions, 34962)), componentType: 5126, count: positions.length / 3, type: "VEC3", min, max });
    const n = acc({ bufferView: at(view(normals, 34962)), componentType: 5126, count: normals.length / 3, type: "VEC3" });
    const ix = acc({ bufferView: at(view(index, 34963)), componentType: 5125, count: index.length, type: "SCALAR" });
    json.materials.push({ name, pbrMetallicRoughness: { baseColorFactor: [...color, opacity], metallicFactor: metalness, roughnessFactor: roughness }, ...(opacity < 1 ? { alphaMode: "BLEND" } : {}) });
    json.meshes.push({ primitives: [{ attributes: { POSITION: p, NORMAL: n }, indices: ix, material: json.materials.length - 1 }] });
    json.nodes.push({ mesh: json.meshes.length - 1, name });
    json.scene = 0;
    json.scenes[0].nodes.push(json.nodes.length - 1);
  }
  json.buffers.push({ byteLength: length });
  let text = new TextEncoder().encode(JSON.stringify(json));
  const pad = (4 - (text.length % 4)) % 4;
  text = Uint8Array.from([...text, ...Array(pad).fill(0x20)]);
  const total = 12 + 8 + text.length + 8 + length;
  const head = new DataView(new ArrayBuffer(12 + 8));
  head.setUint32(0, 0x46546c67, true), head.setUint32(4, 2, true), head.setUint32(8, total, true);
  head.setUint32(12, text.length, true), head.setUint32(16, 0x4e4f534a, true);
  const binHead = new DataView(new ArrayBuffer(8));
  binHead.setUint32(0, length, true), binHead.setUint32(4, 0x004e4942, true);
  return Buffer.concat([Buffer.from(head.buffer), Buffer.from(text), Buffer.from(binHead.buffer), ...chunks.map((c) => Buffer.from(c))]);
}

for (const file of readdirSync(from).filter((f) => /^model(_\d+)?\.glb$/.test(f))) {
  const bytes = readFileSync(join(from, file));
  const scene = await new Promise((done, fail) => new GLTFLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), "", (g) => done(g.scene), fail));
  scene.updateMatrixWorld(true);
  const groups = new Map();
  const v = new THREE.Vector3();
  scene.traverse((o) => {
    if (!o.isMesh || Array.isArray(o.material)) return;
    const pos = o.geometry.getAttribute("position");
    const positions = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld).toArray(positions, 3 * i);
    const list = groups.get(o.material) ?? [];
    list.push({ positions, index: o.geometry.index ? Uint32Array.from(o.geometry.index.array) : undefined });
    groups.set(o.material, list);
  });
  const parts = [...groups].map(([m, list]) => {
    const s = creased(weld(list, Number(grid)));
    return { ...s, color: m.color.toArray(), metalness: m.metalness ?? 0, roughness: m.roughness ?? 1, opacity: m.opacity ?? 1, name: m.name };
  });
  const data = glb(parts.filter((p) => p.index.length));
  writeFileSync(join(out, file), data);
  console.log(`${file}: ${(bytes.length / 1e6).toFixed(1)} MB -> ${(data.length / 1e6).toFixed(2)} MB`);
}
