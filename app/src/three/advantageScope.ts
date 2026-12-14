// AdvantageScope's 3D assets (github.com/Mechanical-Advantage/AdvantageScopeAssets, BSD licence):
// the season field (Field3d_*) and robot models (Robot_*: the team's CAD from AdvantageScope's
// userAssets, or a stock one), as AdvantageScope itself lays them out. Shared by the Changes
// page's 3D replay and Studio's 3D field. The seasons' fields ship with the app, desktop and web
// (scripts/fetch-field-models.mjs → public/ascope), read only when a 3D view needs one. Every model file is fetched and parsed once per app run
// and shared: callers clone it (geometry and materials stay shared, so callers must not dispose
// them; see `ownedByCache`).
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { desktop, invoke } from "../suite/native";
import type { Season } from "../suite/core/seasons.ts";
import { sharedByTags } from "./aprilTags.ts";

/** A robot or field asset folder: its config.json text and the model files in it. */
export interface Asset {
  kind: "robot" | "field";
  name: string;
  dir: string;
  /** The team's own model (its CAD), not a stock one: from the robot repo or AdvantageScope's userAssets. */
  user?: boolean;
  /** Committed in the robot repo (tools/sim/advantagescope). */
  team?: boolean;
  /** Ships with the app (public/ascope). */
  bundled?: boolean;
  config: string;
  models: string[];
}

/** A field or robot model the AdvantageScopeAssets release offers. */
export interface Downloadable {
  name: string;
  /** Download size, bytes. */
  size: number;
}

/** AdvantageScope's config.json for a field or robot (the parts Mayhem reads). */
export interface AssetConfig {
  name?: string;
  rotations?: { axis: string; degrees: number }[];
  position?: [number, number, number];
  widthInches?: number;
  heightInches?: number;
  /** Field: where its logs put (0, 0) (AdvantageScope's field config; "wall-blue" from 2023, "wall-alliance" in 2022). */
  coordinateSystem?: string;
  /** Field: [x, y] of each driver station from the field centre, blue 1-3 then red 1-3 (or red first). */
  driverStations?: [number, number][];
  gamePieces?: { name?: string; rotations?: { axis: string; degrees: number }[]; position?: [number, number, number]; stagedObjects?: string[] }[];
  components?: { zeroedRotations?: { axis: string; degrees: number }[]; zeroedPosition?: [number, number, number] }[];
  /** Field: its AprilTags, from the field centre (AdvantageScope's frame). */
  aprilTags?: { variant?: string; id?: number; rotations?: { axis: string; degrees: number }[]; position?: [number, number, number] }[];
  /** Robot: fixed cameras in robot coordinates; fov is AdvantageScope's (degrees, divided by the aspect for the vertical). */
  cameras?: { name?: string; rotations?: { axis: string; degrees: number }[]; position?: [number, number, number]; resolution?: [number, number]; fov?: number }[];
}

export const parseConfig = (asset: Asset | undefined): AssetConfig => {
  try {
    return asset ? JSON.parse(asset.config) : {};
  } catch {
    return {};
  }
};

/** The field models that ship with the app: index.json and <name>/<model>.gz, next to the page. */
const BUNDLED = `${import.meta.env.BASE_URL}ascope/`;
/** Asset folders (URLs) of the bundled models, whose files are gzipped. */
const bundledDirs = new Set<string>();
let bundledList: Promise<Asset[]> | undefined;
/**
 * The field models built into the app, from its ascope/index.json: `{ assets: [{ kind, name, config,
 * models, gzip }] }` (config: AdvantageScope's config.json). None when the build has none (404).
 */
export function bundledAssets() {
  if (!bundledList) {
    const loading = (async (): Promise<Asset[]> => {
      const root = new URL(BUNDLED, document.baseURI);
      const response = await fetch(new URL("index.json", root), { cache: "no-cache" });
      if (response.status === 404) return [];
      if (!response.ok) throw new Error(`The app's field models could not be listed (${response.status}).`);
      const index = (await response.json()) as { assets?: { kind?: string; name?: string; config?: unknown; models?: string[]; gzip?: boolean }[] };
      return (index.assets ?? []).flatMap((a) => {
        if ((a.kind !== "field" && a.kind !== "robot") || !a.name || !Array.isArray(a.models)) return [];
        const dir = new URL(encodeURIComponent(a.name), root).href;
        if (a.gzip) bundledDirs.add(dir);
        return [{ kind: a.kind, name: a.name, dir, config: typeof a.config === "string" ? a.config : JSON.stringify(a.config ?? {}), models: a.models, bundled: true }];
      });
    })();
    loading.catch(() => bundledList === loading && (bundledList = undefined));
    bundledList = loading;
  }
  return bundledList;
}

type LoadListener = (state: { path: string; received: number; total?: number }) => void;
const loadListeners = new Set<LoadListener>();
/** Hear a bundled model's download progress (on the web it comes over the network). */
export function onModelLoad(listener: LoadListener) {
  loadListeners.add(listener);
  return () => void loadListeners.delete(listener);
}

/** A bundled model file's bytes (`<path>.gz`, inflated), reporting progress at most every 256 KB. */
async function fetchBundled(path: string) {
  const response = await fetch(`${path}.gz`);
  if (!response.ok || !response.body) throw new Error(`Could not load the field model ${path.split("/").slice(-2).join("/")} (${response.status}).`);
  const total = Number(response.headers.get("content-length")) || undefined;
  let received = 0;
  let told = -Infinity;
  const counted = response.body.pipeThrough(
    new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, out) {
        received += chunk.byteLength;
        if (received - told >= 1 << 18) {
          told = received;
          loadListeners.forEach((l) => l({ path, received, total }));
        }
        out.enqueue(chunk);
      },
    }),
  );
  const bytes = await new Response(counted).arrayBuffer();
  // Inflate only gzip data: a host that sends .gz with Content-Encoding: gzip has the browser inflate it already.
  const head = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  if (head[0] !== 0x1f || head[1] !== 0x8b) return bytes;
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

/** A model file's bytes: the app's own (bundled) or, on the desktop, one on this computer. */
export async function modelBytes(path: string): Promise<ArrayBuffer> {
  if (bundledDirs.has(path.slice(0, path.lastIndexOf("/")))) return fetchBundled(path);
  const raw = await invoke<ArrayBuffer | number[]>("ascope_model", { path });
  return raw instanceof ArrayBuffer ? raw : Uint8Array.from(raw).buffer;
}

const loader = new GLTFLoader();
const models = new Map<string, Promise<THREE.Group>>();
/** Geometries and materials that belong to the model cache: a scene being torn down must leave them. */
export const ownedByCache = new WeakSet<object>();

/** One GLB model, loaded once and shared. Clone it before adding it to a scene. */
export function model(path: string) {
  if (!models.has(path)) {
    const loading = modelBytes(path)
      .then((bytes) => new Promise<THREE.Group>((done, fail) => loader.parse(bytes, "", (g) => done(g.scene), fail)))
      .then((scene) => {
        scene.traverse((o) => {
          if (!(o instanceof THREE.Mesh)) return;
          ownedByCache.add(o.geometry);
          for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
            ownedByCache.add(m);
            for (const v of Object.values(m)) if (v instanceof THREE.Texture) ownedByCache.add(v);
          }
        });
        return scene;
      });
    // A failed load is not remembered: the next view tries again instead of failing forever.
    loading.catch(() => models.get(path) === loading && models.delete(path));
    models.set(path, loading);
  }
  return models.get(path)!;
}
/**
 * Drops a model from the cache (the Changes replay keeps only its welded copy of a field). Copies
 * already made keep working; the next caller reads the file again.
 */
export function forget(path: string) {
  models.delete(path);
}

const assetLists = new Map<string, Promise<Asset[]>>();
/**
 * Every field and robot asset: on the desktop, this computer's (the robot repo's, `repo`, then
 * AdvantageScope's folders and Mayhem's downloads) first, then the app's own fields it has no copy
 * of; on the web, the app's own. Kept per robot repo, so another project's robot code is asked again.
 */
export const assets = (repo = "") => {
  if (!assetLists.has(repo)) {
    const local = desktop
      ? invoke<Asset[]>("ascope_assets", { repo: repo || null }).then((list) =>
          // Older desktop builds don't say which are the team's own: AdvantageScope keeps those in userAssets.
          list.map((a) => ({ ...a, user: Boolean(a.team) || (a.user ?? /userAssets/.test(a.dir)) })),
        )
      : Promise.resolve([]);
    const loading: Promise<Asset[]> = Promise.allSettled([local, bundledAssets()]).then(([mine, ours]) => {
      if (mine.status === "rejected" && ours.status === "rejected") throw mine.reason;
      // A list missing a part is not kept: the next 3D view asks again.
      if ((mine.status === "rejected" || ours.status === "rejected") && assetLists.get(repo) === loading) assetLists.delete(repo);
      const have = mine.status === "fulfilled" ? mine.value : [];
      return [...have, ...(ours.status === "fulfilled" ? ours.value.filter((b) => !have.some((a) => a.name === b.name)) : [])];
    });
    loading.catch(() => assetLists.get(repo) === loading && assetLists.delete(repo));
    assetLists.set(repo, loading);
  }
  return assetLists.get(repo)!;
};

let downloadList: Promise<Downloadable[]> | undefined;
/** The models AdvantageScope's asset release offers (asked of GitHub once per run). */
export const downloadables = () => {
  if (!downloadList) {
    const loading = invoke<Downloadable[]>("ascope_downloads", {});
    loading.catch(() => downloadList === loading && (downloadList = undefined));
    downloadList = loading;
  }
  return downloadList;
};

type DownloadListener = (state: { name: string; received?: number; total?: number; done?: boolean; error?: string }) => void;
const downloading = new Map<string, Promise<Asset>>();
const downloadListeners = new Set<DownloadListener>();
/** Hear every download's progress and end (all panes show the same download). */
export function onDownload(listener: DownloadListener) {
  downloadListeners.add(listener);
  return () => void downloadListeners.delete(listener);
}
let progressHooked = false;
/**
 * Downloads one model from AdvantageScope's asset release into Mayhem's folder (the desktop app).
 * One download per model at a time, however many panes ask; the asset list is read again after.
 */
export function downloadAsset(name: string) {
  if (!downloading.has(name)) {
    const emit: DownloadListener = (s) => downloadListeners.forEach((l) => l(s));
    if (!progressHooked && desktop) {
      progressHooked = true;
      void import("@tauri-apps/api/event").then(({ listen }) => listen<{ name: string; received: number; total: number }>("ascope-download", (e) => emit(e.payload)));
    }
    emit({ name, received: 0 });
    const run = invoke<Asset>("ascope_download", { name }).then(
      (asset) => {
        assetLists.clear();
        downloading.delete(name);
        emit({ name, done: true });
        return asset;
      },
      (e) => {
        downloading.delete(name);
        const error = String(e instanceof Error ? e.message : e);
        emit({ name, error });
        throw new Error(error);
      },
    );
    downloading.set(name, run);
  }
  return downloading.get(name)!;
}
export const isDownloading = (name: string) => downloading.has(name);

export const IN = 0.0254;
const axis = (a: string) => (a === "x" ? new THREE.Vector3(1, 0, 0) : a === "y" ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1));
/** AdvantageScope's `rotations` list (applied in order) as one quaternion. */
export const rotations = (list: { axis: string; degrees: number }[] | undefined) =>
  (list ?? []).reduce((q, r) => new THREE.Quaternion().setFromAxisAngle(axis(r.axis), (r.degrees * Math.PI) / 180).multiply(q), new THREE.Quaternion());

const matted = new WeakSet<THREE.Material>();
/**
 * CAD and field exports come in as polished metal (the 2026 field: metalness 1, roughness 0.2),
 * which reads as glare and black patches. Make them matte, and on the field deepen the mid greys
 * (the carpet) so robots stand out. `hide`: nodes (game pieces) to hide. Materials are shared by
 * every copy of a model, so each is changed once.
 */
export function matte(root: THREE.Object3D, field: boolean, hide?: RegExp) {
  const hsl = { h: 0, s: 0, l: 0 };
  root.traverse((o) => {
    if (hide && hide.test(o.name)) o.visible = false;
    if (!(o instanceof THREE.Mesh)) return;
    // glTF lets a mesh leave out its normals (GLTFLoader then shades it flat), but shadows are sampled
    // along the vertex normals: without them nothing shows a shadow in cinematic mode.
    const geometry = o.geometry as THREE.BufferGeometry;
    if (!geometry.attributes.normal && geometry.attributes.position) geometry.computeVertexNormals();
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (matted.has(m) || !(m instanceof THREE.MeshStandardMaterial)) continue;
      matted.add(m);
      m.metalness = Math.min(m.metalness, 0.1);
      m.roughness = Math.max(m.roughness, 0.75);
      m.color.getHSL(hsl);
      if (field && hsl.s < 0.08 && hsl.l > 0.2 && hsl.l < 0.6 && !m.transparent) m.color.setHSL(0.62, 0.06, hsl.l * 0.55);
    }
  });
}

/** The season's field asset: its own (seasonField), else any FRC field. */
export const fieldFor = (list: Asset[], season: Season) => seasonField(list, season) ?? list.find((a) => a.kind === "field" && !/FTC/.test(a.name));
/**
 * Only the season's own field: the asset the season names (WPILib's layout, which the robot code's
 * sim uses), else another version of that season's field. Never just the first match: AdvantageScope
 * keeps 2025's AndyMark field (tags up to 7 cm off WPILib's welded layout) before its welded one.
 */
export const seasonField = (list: Asset[], season: Season) =>
  list.find((a) => a.kind === "field" && a.name === season.advantageScopeAsset) ?? list.find((a) => a.kind === "field" && season.advantageScopeField.test(a.name));
/**
 * The open project's robot model: the one its robot code (`repo`) commits. Only with no robot code
 * does one in AdvantageScope's userAssets stand in: that is whichever robot someone put there.
 */
export const projectRobot = (list: Asset[], repo: string) =>
  list.find((a) => a.kind === "robot" && a.team) ?? (repo ? undefined : list.find((a) => a.kind === "robot" && a.user));

/** Field size in metres (length along x, width along y) from its config, else the season's. */
export function fieldSize(config: AssetConfig, season: Season) {
  return { length: (config.widthInches ?? season.field.length / IN) * IN, width: (config.heightInches ?? season.field.width / IN) * IN };
}

/**
 * The field model, Z up, centred on the field centre with the blue alliance wall at -x: WPILib's
 * field axes moved by `offset`. Callers add the offset to put WPILib's blue-corner origin at 0, 0
 * (or subtract it from poses). AdvantageScope's models (after their config rotations) have the blue
 * wall at +x; AdvantageScope turns its WPILib frame half a turn to match ("wall-blue"), as here.
 */
export async function fieldModel(field: Asset, season: Season, hide?: RegExp) {
  const config = parseConfig(field);
  const raw = (await model(`${field.dir}/model.glb`)).clone(true);
  raw.applyQuaternion(rotations(config.rotations));
  if (Array.isArray(config.position)) raw.position.set(...config.position);
  matte(raw, true, hide);
  const root = new THREE.Group();
  root.rotation.z = Math.PI;
  root.add(raw);
  const size = fieldSize(config, season);
  return { root, config, size, offset: new THREE.Vector2(size.length / 2, size.width / 2) };
}

/** Field nodes that are its staged game pieces (config `gamePieces[].stagedObjects`). */
export function stagedPieces(field: THREE.Object3D, config: AssetConfig) {
  const staged = new Set((config.gamePieces ?? []).flatMap((g) => g.stagedObjects ?? []).map((n) => THREE.PropertyBinding.sanitizeNodeName(n)));
  const out: THREE.Object3D[] = [];
  if (staged.size) field.traverse((o) => void (staged.has(o.name) && out.push(o)));
  return out;
}

/** A game piece model: its parts (geometry in the model's frame) and its config transform. */
export interface PieceShape {
  parts: { geometry: THREE.BufferGeometry; material: THREE.Material }[];
  base: THREE.Matrix4;
}

/** The game pieces the field asset offers (its config's `gamePieces`, e.g. 2025's Coral and Algae), by name. */
export const gamePieceNames = (config: AssetConfig) => (config.gamePieces ?? []).map((g, i) => g.name ?? `Game piece ${i + 1}`);

/**
 * A game piece from the field asset (AdvantageScope's model_N.glb for each entry in `gamePieces`;
 * Fuel in 2026, Algae or Coral in 2025): the first whose name matches `name` (a string: that exact
 * name), else the first; or a plain ball when the field has none.
 */
export async function pieceModel(field: Asset | undefined, name: RegExp | string): Promise<PieceShape> {
  const config = parseConfig(field);
  const names = gamePieceNames(config);
  const index = Math.max(0, typeof name === "string" ? names.indexOf(name) : names.findIndex((n) => name.test(n)));
  const piece = config.gamePieces?.[index];
  const file = `model_${index}.glb`;
  if (field && piece && field.models.includes(file)) {
    try {
      const scene = await model(`${field.dir}/${file}`);
      scene.updateMatrixWorld(true);
      matte(scene, false);
      const parts: PieceShape["parts"] = [];
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh) parts.push({ geometry: (o.geometry as THREE.BufferGeometry).clone().applyMatrix4(o.matrixWorld), material: o.material as THREE.Material });
      });
      const base = new THREE.Matrix4().compose(new THREE.Vector3(...(piece.position ?? [0, 0, 0])), rotations(piece.rotations), new THREE.Vector3(1, 1, 1));
      if (parts.length) return { parts, base };
    } catch {
      // fall through to a plain ball
    }
  }
  return { parts: [{ geometry: new THREE.SphereGeometry(0.075, 16, 12), material: new THREE.MeshStandardMaterial({ color: 0xf2a20e, roughness: 0.8 }) }], base: new THREE.Matrix4() };
}

/**
 * A robot (base plus articulated components) from an AdvantageScope robot asset, in the robot's
 * frame (x forward, z up, origin at the centre of the floor).
 */
export async function robotModel(asset: Asset) {
  const config = parseConfig(asset);
  const root = new THREE.Group();
  const holder = new THREE.Group();
  holder.quaternion.copy(rotations(config.rotations));
  if (Array.isArray(config.position)) holder.position.set(...config.position);
  root.add(holder);
  holder.add((await model(`${asset.dir}/model.glb`)).clone(true));
  const parts: THREE.Group[] = [];
  const componentFiles = asset.models.filter((m) => /^model_\d+\.glb$/.test(m)).sort((a, b) => Number(a.slice(6, -4)) - Number(b.slice(6, -4)));
  for (const [i, file] of componentFiles.entries()) {
    const group = new THREE.Group();
    const mesh = (await model(`${asset.dir}/${file}`)).clone(true);
    // AdvantageScope: the zeroed rotations and position move the part so its joint sits at the component origin.
    const zeroed = config.components?.[i]?.zeroedPosition ?? [0, 0, 0];
    mesh.quaternion.copy(rotations(config.components?.[i]?.zeroedRotations));
    mesh.position.set(zeroed[0], zeroed[1], zeroed[2]);
    group.add(mesh);
    root.add(group);
    parts.push(group);
  }
  matte(root, false);
  return { root, components: parts };
}

// Not in userData: Object3D.clone() copies userData through JSON, which would serialize materials.
const painted = new WeakMap<THREE.Object3D, THREE.Material | undefined>();
const solid = new WeakMap<THREE.Mesh, THREE.Material | THREE.Material[]>();
/** Paints every mesh under `root` with `material`, or back to its own materials (undefined). */
export function paint(root: THREE.Object3D, material: THREE.Material | undefined) {
  if (painted.get(root) === material) return;
  painted.set(root, material);
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    if (!solid.has(o)) solid.set(o, o.material);
    o.material = material ?? solid.get(o)!;
  });
}

/** Disposes what `root` owns: geometry, materials and textures that are not the model cache's. */
export function disposeOwned(root: THREE.Object3D) {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.geometry && !ownedByCache.has(m.geometry) && !sharedByTags(m.geometry)) m.geometry.dispose();
    const mats = m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : [];
    for (const mat of mats) if (!ownedByCache.has(mat) && !sharedByTags(mat)) mat.dispose();
  });
}
