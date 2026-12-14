#!/usr/bin/env node
/**
 * The season field models that ship with Mayhem (desktop app and web Studio): AdvantageScope's 3D field
 * assets (github.com/Mechanical-Advantage/AdvantageScopeAssets, BSD 3-Clause, Littleton Robotics),
 * downloaded from its asset release at build time and laid out for the browser:
 *
 *   <out>/index.json          { release, assets: [{ kind, name, config, models, gzip }] }
 *   <out>/<name>/<model>.gz   each model*.glb, gzipped (the 2026 field: 18 MB, 5 MB gzipped)
 *   <out>/LICENSE.txt         AdvantageScope's asset licence
 *
 * The app reads them only when a 3D view needs a field (app/src/three/advantageScope.ts). Each asset is
 * downloaded once: a folder that is already there is kept. Folders of assets no longer wanted are removed.
 *
 *   node scripts/fetch-field-models.mjs                  the seasons' fields (app/src/suite/core/seasons.ts,
 *                                                        `advantageScopeAsset`) into app/public/ascope
 *   node scripts/fetch-field-models.mjs --out <dir> --from-index
 *                                                        the assets <dir>/index.json lists (a copy of this
 *                                                        script fetches the team site's at build time)
 *
 * Vite runs it before every build and dev server (app/vite.config.ts, app/vite.studio.config.ts). It
 * exits non-zero, saying why, when a model can't be downloaded.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync, inflateRawSync } from "node:zlib";

export const RELEASE = "https://github.com/Mechanical-Advantage/AdvantageScopeAssets/releases/download/default-assets-v2/";
const here = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_OUT = resolve(here, "../app/public/ascope");
const SEASONS = resolve(here, "../app/src/suite/core/seasons.ts");
const NAME = /^Field3d_[A-Za-z0-9]+$/;
const MODEL = /^model(_\d+)?\.glb$/;

const LICENSE = `Mayhem's 3D field models (this folder) are AdvantageScope's field assets by Littleton Robotics
(FRC 6328 "Mechanical Advantage"), from the "default-assets-v2" release of
https://github.com/Mechanical-Advantage/AdvantageScopeAssets. Each model*.glb is stored gzipped;
config.json is copied into index.json. Mayhem is not endorsed by Littleton Robotics or AdvantageScope.

Copyright (c) 2021-2026 Littleton Robotics. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

- Redistributions of source code must retain the above copyright
  notice, this list of conditions and the following disclaimer.
- Redistributions in binary form must reproduce the above copyright
  notice, this list of conditions and the following disclaimer in the
  documentation and/or other materials provided with the distribution.
- Neither the name of Littleton Robotics, FRC 6328 ("Mechanical Advantage"),
  AdvantageScope, nor the names of other AdvantageScope contributors may be
  used to endorse or promote products derived from this software without
  specific prior written permission.

THIS SOFTWARE IS PROVIDED BY LITTLETON ROBOTICS AND OTHER ADVANTAGESCOPE
CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT
NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY NONINFRINGEMENT
AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL
LITTLETON ROBOTICS OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT
NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY
OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE,
EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
`;

/** The field assets the seasons name (`advantageScopeAsset: "Field3d_…"` in seasons.ts). */
export function seasonAssets(file = SEASONS) {
  return [...new Set([...readFileSync(file, "utf8").matchAll(/advantageScopeAsset:\s*"([^"]+)"/g)].map((m) => m[1]))];
}

/** The files of a flat zip (stored or deflated), as AdvantageScope publishes its assets. */
function unzip(zip) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("not a zip file");
  const files = new Map();
  for (let i = 0, at = zip.readUInt32LE(end + 16); i < zip.readUInt16LE(end + 10); i++) {
    const [method, packed, nameLength, local] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20), zip.readUInt16LE(at + 28), zip.readUInt32LE(at + 42)];
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    if (name.endsWith("/") || /[\\/]/.test(name) || name.startsWith(".")) continue;
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + packed);
    files.set(name, method === 8 ? inflateRawSync(data) : method === 0 ? data : undefined);
  }
  return files;
}

/** Downloads one asset into <out>/<name>/ (through <name>.partial, so a folder that exists is whole). */
/** The release's zip for one asset, tried up to 4 times: GitHub's release downloads fail now and then. */
async function fetchZip(url) {
  let last;
  for (let attempt = 1; attempt <= 4; attempt++) {
    if (attempt > 1) await new Promise((r) => setTimeout(r, 2000 * 2 ** (attempt - 2)));
    try {
      const reply = await fetch(url, { redirect: "follow" });
      if (reply.ok) return { reply, bytes: Buffer.from(await reply.arrayBuffer()) };
      last = `answered HTTP ${reply.status}`;
      // Not found (or not allowed) won't change on a retry.
      if (reply.status < 500 && reply.status !== 408 && reply.status !== 429) break;
    } catch (e) {
      last = `could not be reached (${e?.cause?.code ?? e?.message ?? e})`;
    }
  }
  throw new Error(`${url} ${last}`);
}

async function download(out, name, log) {
  const url = `${RELEASE}${name}.zip`;
  const { reply, bytes } = await fetchZip(url);
  const files = unzip(bytes);
  const config = files.get("config.json");
  const models = [...files.keys()].filter((f) => MODEL.test(f)).sort();
  if (!config || !models.includes("model.glb")) throw new Error(`${name}.zip has no config.json and model.glb`);
  JSON.parse(config.toString("utf8"));
  const partial = join(out, `${name}.partial`);
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  writeFileSync(join(partial, "config.json"), config);
  for (const m of models) {
    const bytes = files.get(m);
    if (!bytes || bytes.readUInt32LE(0) !== 0x46546c67) throw new Error(`${name}.zip: ${m} is not a GLB model`);
    writeFileSync(join(partial, `${m}.gz`), gzipSync(bytes, { level: 9 }));
  }
  rmSync(join(out, name), { recursive: true, force: true });
  renameSync(partial, join(out, name));
  log(`Field models: downloaded ${name} (${(reply.headers.get("content-length") / 1e6 || 0).toFixed(1)} MB)`);
}

/** The asset in <out>/<name>/ as index.json lists it, or undefined when the folder isn't whole. */
function listed(out, name) {
  const dir = join(out, name);
  if (!existsSync(join(dir, "config.json")) || !existsSync(join(dir, "model.glb.gz"))) return undefined;
  const models = readdirSync(dir)
    .filter((f) => f.endsWith(".gz") && MODEL.test(f.slice(0, -3)))
    .map((f) => f.slice(0, -3))
    .sort();
  return { kind: "field", name, config: JSON.parse(readFileSync(join(dir, "config.json"), "utf8")), models, gzip: true };
}

/**
 * Makes <out> hold exactly `names` (downloading the ones it lacks), with index.json and LICENSE.txt.
 * Throws, naming each asset that failed, when one can't be downloaded.
 */
export async function fetchFieldModels({ out = DEFAULT_OUT, names = seasonAssets(), log = console.log } = {}) {
  for (const name of names) if (!NAME.test(name)) throw new Error(`Field models: ${name} is not an AdvantageScope 3D field asset (Field3d_…).`);
  mkdirSync(out, { recursive: true });
  const failed = [];
  for (const name of names) {
    if (listed(out, name)) continue;
    try {
      await download(out, name, log);
    } catch (e) {
      failed.push(`${name}: ${e?.message ?? e}`);
    }
  }
  if (failed.length) {
    throw new Error(
      `Field models: could not download ${failed.length === 1 ? "a season field" : "season fields"} from AdvantageScope's asset release.\n  ${failed.join("\n  ")}\n` +
        `The app ships these models; connect to the internet and build again (or run node scripts/fetch-field-models.mjs).`,
    );
  }
  for (const entry of readdirSync(out)) if (/^Field3d_/.test(entry) && !names.includes(entry)) rmSync(join(out, entry), { recursive: true, force: true });
  const index = { release: RELEASE, assets: names.map((n) => listed(out, n)) };
  const text = `${JSON.stringify(index)}\n`;
  if (!existsSync(join(out, "index.json")) || readFileSync(join(out, "index.json"), "utf8") !== text) writeFileSync(join(out, "index.json"), text);
  if (!existsSync(join(out, "LICENSE.txt")) || readFileSync(join(out, "LICENSE.txt"), "utf8") !== LICENSE) writeFileSync(join(out, "LICENSE.txt"), LICENSE);
  return index;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--out");
  const out = at >= 0 ? resolve(args[at + 1]) : DEFAULT_OUT;
  const names = args.includes("--from-index") ? JSON.parse(readFileSync(join(out, "index.json"), "utf8")).assets.map((a) => a.name) : seasonAssets();
  fetchFieldModels({ out, names }).then(
    (index) => console.log(`Field models: ${index.assets.map((a) => a.name).join(", ")} in ${out}`),
    (e) => {
      console.error(e.message);
      process.exit(1);
    },
  );
}
