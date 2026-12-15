// AprilTag patterns for the 3D field: each tag's data bits, so a tag draws as the real one (the
// family's black border and white margin around them). Read from AdvantageScope's tag textures
// (www/textures/apriltag-*, BSD-3-Clause, Copyright (c) 2021-2026 Littleton Robotics; the codes are
// the AprilTag library's, BSD-2-Clause, Copyright (c) 2013-2016 The Regents of the University of Michigan).
import * as THREE from "three";

export type TagFamily = "36h11" | "16h5";

/** 36h11: 587 tags, 6x6 data bits each as 9 hex digits, row by row from the top left. */
const CODES_36H11 =
  "d5d628584d97f18b49dd280910ee479e9c98ebcbca822f31dab3ac056a5d08510652e1d422b1dfead265ad047234fe91b863ff962cd5" +
  "43a25329a474b4385f4e9d243e95246149ae5997f5538683bb6c4c6be4a72117e3158eea81da494af858339a748cd51a5fe9f21cc2d7" +
  "a2cabc89cadc58d9ebb16e7dfb0b8c05eb3ad25ef139dd607e1962e4aba30762dde6a3da43d40c6785620be35164c47fa65686d7002a" +
  "6c16605ef6fbf50bb48d06d39dc9f53856b5adf746dc9bc9b084ddd290aa77bd9e28b305e4dd5c454fad2fe6f2181a8151a26be42c2e" +
  "2e10237b8405cd54917742eab1c85e6ac2308d388cdba9f853ea93c41ea2445cf197359414a34a33331eacd15b6c79d2dab73cbb3935" +
  "89c155bd38d6a4619891133675da708d89fbae5ab9585b9558a6d4b98743ab2d6cec68da1506bcaef4becd217a4f95c273f658b649dd" +
  "a76c4b1b7ecf621f561c8a56a573628e92ba53706c0e25e6b3d2317809cfa94e97eead6f5af40604a7492988aded59947125eceaf9ed" +
  "7c1632815c1a0095b4e9e25d52b3a6705419a8333012f4ce5704d0508e60a95877476120a864e950dea45cfce719da047e824d4d5937" +
  "6e079cc9b99f2e11d733aa50429499ff26c750f1d325166e7754ef96ad633ce9a5653993aca30566cc298a790a8be44b65ddc68f354b" +
  "16f7f919b4dde0e826d548cbd9fe0439ceeefd8b1fd1676521bb7bd92375742cab16d40c730c9dd72ad9ba39c2b14493f8752b15651f" +
  "185409cad77ae2c68d94f5af4b50a13bad5561ea437cda022399e2203b163d17bba8f40e95bc9442d41c0b53588e9c6cc810eb549670" +
  "9da3a0b51d832a67a1dcd4350bc4aa05fdd260c7bb44e4b358b96c067299b45b9c89b5fa6975acaea62b8f7afa33567c3d7bac139950" +
  "a5927c62a5c916e6a4260ecb7d529b7bbd9a903205f26ae72270a43d2ec51a782ea5532411a6f34271ca1c4576a40c81aefbddccd730" +
  "0e617561e969317b0f67f781364610912f96b2549fdfc06e5aaa6bb6c475339c56836a4d844e351eb4647f83b40908a04f57f51034c9" +
  "aee537fca5e92494bad445808f428d68b56304d25374b2bc065f6596dc3ea0c4b2ade81707c3fd502e768b5caf17605cf6c182741ee4" +
  "62846097c72b5ebf80263da6e13fa841bcb57e45e8c69653c81fa07443b5e700a5234afd74756f24e157ebf02a82ef4693980d420264" +
  "2aeed3e98b0a1dd4f8b5436be137b7b4b13b1ce80d6d316c08427dee54462dd1f7644cce9c7b5cc92e369138f85d5a66e91485d62f49" +
  "e6e819e94b1f340eb509d198ce2d607174370196b856cf0a6173a512c0e1ec662b82d5cfad154c067ce37788326b0a7b8644c7686694" +
  "5058ff3ecd5e21ea239ff4a76ee9dd9810191bad4d30ac601896d1973439b481ce7431a857a8021d6f9dba96e683a2e4e7c8ea585380" +
  "af6c0e744875b73babda34ca9012ab9727efd39f21b9a8a10b742f5f8952dbaf8da71ab0c25f9df9606f8a5d94e42e63e1ab78409d1b" +
  "792229add5acf8c4552fc29a9b0ea486237bb0c9685a01ad748a4703b4712d5f29216d308dad65e490a2cf09dd0b5f174c6e54f57743" +
  "b9cf54d784a312a88a27babc962b86897111f2ff6c11682274bd8a97023505e52d46edd1585c1f538bddd00e435590b74df729404a1f" +
  "65320855ed3d4b69567ae374f142d7a60e06315cd9b5efd36b4eacf1df7642b55db277268f15ebc19992f8c53162dea2a40928275cab" +
  "69c263cb9a774cca9e266b2110e1b14acbb8624b8a71b1c539406b3086d529b0111dd66e98cd630bf8b9d1ffdc72b2f61e79ed9d672b" +
  "96cdd15f36366c25046ca9df73aa066d60f0e7a4b8add8264647efaa195bf819a3db8244014d2df6a0b63265b72f010de7397e774986" +
  "248affc29fb57dcd110b1a7e4d94bfa2d07d54e5cdf964c15c1c86cd9c61166499380b2a540308d098b63fe66fc81aeb35e86fe0bd5c" +
  "ce2480c2a1ab29ee608048daa15dbfeb2d39567c9858c2b6edc5bc2078fca82adacc22aab92486f4951fac5964691ee6420f63b3e129" +
  "39be7e572da2ce6c7420cf17a5cee55f9b6efb8572726b2c2de548caa9bce92ae9182db374b6e5bd1137b252af51f686881d672f6c02" +
  "654146ce4f944bc825e8327f80976a73fd59f79da4cb4956f8099b7b5f2655cd06b114a6d0697ca5027c390797bc61ed9b2cc12dd19b" +
  "eb7818d2c092fcecda89ded4ea1256a0ba34b6948e6271ef6b10548639294a2eda3780a439ee2af1dcd257edc52d9d6bc22121d3b47d" +
  "37e23f8ad119f31cf62c97f4f09d502abfe010bc3ca7753d7190ef90c3e62a67e9ebf675979ce23d127f0c98e9eafb4ae597ca7fe2bd" +
  "1490ca8f69123387bab3bc738883ea87e3254888964aaa0188a6b9cd383c66640029a3fde1c00ac5c39e6f2b6ede664f622e979a75e8" +
  "7c6b4c86cfd492e0718fbb3511840b4a09b7af80bd6da70e0b25212f5c54d933f4a118d509c1897b9079776eac084b00b173a95ad90e" +
  "28c54409539d457c057a3791a78bb770e22e9a822bd6c68a4b1feda5fd27b3b0c3995b79d1519dff18e7eee359cd3ca50b1b73b8b793" +
  "57aca1c43ec2655277785a2c1b375a07985aa4b01eb69a18a11347db1f28ca3877ec3e2531f6341b81363a3a4c075d8b9ba7ae0792a9" +
  "a83a216517f08f9fb50d0cf73a9b04dcc98ef65c7b0f865ddaf69a2cf9b86b314cb51e25f48027b5b0ec26ea8b44bafd45cb12c7c0c4" +
  "959fd9d82c77c9725a48a22d4628398e8072ec89b05cebb682d4c9e5a86d2ff358f011348556ddcf667584b6e211609439f08488816e" +
  "aaf1a2c46f879898cf8bbe5e2f7101eee363690f69377f5bd93cd9cea4c2bf69550be7062c5b38a60e720335474458b0629ee8d9ed41" +
  "d2f918d7278dc39fd38212636f67450a72a7c4f0cf4c6367bcddcdc1caf8cc6a7f5b853d9d536818b535e021b0a7eb8729e422a67b49" +
  "929e928a648e8aefcca9897393c5eb81d37e1e80287b734770d9032eef8672859266ccb60110bba611dfd284ef447439d1bfece0e599" +
  "9309f370380764d1dd353f1e6a02c1c12dccc1d21b9d7457ee453ed66faf54044831e652cfd49a8489312d41333f097d3ee8c9ebef7a" +
  "a99e29e880e9fab22c4e748f4fbecdee4288abce5f1d0c42f6876c7ed402ea0e5c4242c3d5b2c31ae286863be6160444d945f0f5808e" +
  "ae3d44b2a9f5c5d1098ad9316d73422ba0642fed11d56bea6e3e0404b029eec6deed74353718ce17c55857f5e22edac7b62085d6c512" +
  "d6ca88e0f2b7e1fc69a699d5c1bf05ad74de4cf5fb56d5725e07e172f18a2de1cec5260948534243c2523a4d6935c1b80d1a4d7338a7" +
  "0db1af012e61a9475d05df03f9197ae260bb32d627fefb640f73c245a1ac9c66a2202de157d3e25f25aa9f986e0cc859d8ae3ec6cca8" +
  "54e95e1ae446887b067516732be3817ac8f53e26d938caa81bc235df387ca1b0f3a3b3f2b4bf69677ae21868ed81e1d2d9da0a9ea14c" +
  "8eee297a94740c0559e8b141837ac69e0a3d9ed83a1e15edb55ecb07340fe8150dfbc6bf4f583508acb1fb78bc4025ced2f39791ebec" +
  "53ee388f17d6c0bd2393a995fbe8a41728de2fe70e053ab3db443a1364edb0547b6eeed612e71af0152ff835873a1575dd83feaa3564" +
  "eacf78ba70872b94f8da8ddf9a29aa920d2b1f350ed3618a5e861f2c35b89c33347ac48a7f23e022e2459068fbe83be4b73";
/** 16h5: 30 tags, 4x4 data bits each as 4 hex digits. */
const CODES_16H5 = "231b2ea5346a45b979a67f6bb358e745fe59156d380bf0ab0d8447368c72af10093c93b4a503468fe1375795df421c1de9dc73adad5fd53007caaf2e";

export const tagCount = (family: TagFamily) => (family === "16h5" ? 30 : 587);
/** Whether the family has a tag with this ID (a missing or unknown one draws as a smiley, as in AdvantageScope). */
export const knownTag = (family: TagFamily, id: number | undefined): id is number => id !== undefined && Number.isInteger(id) && id >= 0 && id < tagCount(family);

/** The tag's cells, white = true, margin included (10x10 for 36h11, 8x8 for 16h5); no id: blank. */
export function tagCells(family: TagFamily, id: number | undefined): boolean[][] {
  const inner = family === "16h5" ? 4 : 6;
  const n = inner + 4;
  const hex = family === "16h5" ? 4 : 9;
  const codes = family === "16h5" ? CODES_16H5 : CODES_36H11;
  const code = !knownTag(family, id) ? undefined : BigInt(`0x${codes.slice(id * hex, id * hex + hex)}`);
  const cells: boolean[][] = [];
  for (let y = 0; y < n; y++) {
    const row: boolean[] = [];
    for (let x = 0; x < n; x++) {
      const edge = Math.min(x, y, n - 1 - x, n - 1 - y);
      if (edge === 0) row.push(true);
      else if (edge === 1 || code === undefined) row.push(false);
      else row.push(((code >> BigInt(inner * inner - 1 - ((y - 2) * inner + (x - 2)))) & 1n) === 1n);
    }
    cells.push(row);
  }
  return cells;
}

/**
 * A tag with no ID, as AdvantageScope draws one: the family's white margin and black border, and a
 * white smiley face where the data bits would be. Drawn on a canvas (`px` pixels per tag cell).
 */
export function smileyCanvas(family: TagFamily, px = 32): HTMLCanvasElement {
  const n = family === "16h5" ? 8 : 10;
  const size = n * px;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = "#000";
  ctx.fillRect(px, px, size - 2 * px, size - 2 * px);
  // The face fills the data area (inside the black border's inner cell).
  const c = size / 2;
  const r = ((n - 4) * px) / 2;
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(c, c, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#000";
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(c + side * r * 0.36, c - r * 0.28, r * 0.12, r * 0.18, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = "#000";
  ctx.lineWidth = r * 0.13;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(c, c + r * 0.02, r * 0.56, Math.PI * 0.18, Math.PI * 0.82);
  ctx.stroke();
  return canvas;
}

/** Texels per tag cell: enough for clean square edges up close, and for mipmaps far away. */
export const TEXELS_PER_CELL = 16;

/**
 * The tag as a texture: each cell a block of TEXELS_PER_CELL texels, so it stays a clean square
 * when magnified (nearest), and mipmapped (with anisotropy) so far or slanted tags fade evenly
 * instead of sparkling as the camera moves. A tag with no known ID is a smiley (AdvantageScope's).
 */
export function tagTexture(family: TagFamily, id: number | undefined): THREE.Texture {
  if (!knownTag(family, id)) {
    const smile = new THREE.CanvasTexture(smileyCanvas(family));
    smile.colorSpace = THREE.SRGBColorSpace;
    smile.anisotropy = 4;
    return smile;
  }
  const cells = tagCells(family, id);
  const n = cells.length;
  const size = n * TEXELS_PER_CELL;
  const data = new Uint8Array(size * size * 4);
  // DataTexture rows start at the bottom.
  for (let ty = 0; ty < size; ty++)
    for (let tx = 0; tx < size; tx++) {
      const white = cells[n - 1 - Math.floor(ty / TEXELS_PER_CELL)][Math.floor(tx / TEXELS_PER_CELL)];
      data.set(white ? [255, 255, 255, 255] : [0, 0, 0, 255], (ty * size + tx) * 4);
    }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

export const IN = 0.0254;
/** How far a tag's face stands off its pose (the plate it is printed on): 1 mm, never coplanar with it. */
export const TAG_STANDOFF = 0.001;
const tagGeometries = new Map<string, THREE.BoxGeometry>();
const tagFaces = new Map<string, THREE.MeshStandardMaterial>();
let tagWhite: THREE.MeshStandardMaterial | undefined;
/** A tag variant ("36h11-6.5in", "16h5-6in"): its family and the printed (black square) size in inches. */
export function tagVariant(variant: string | undefined): { family: TagFamily; inches: number } {
  const [family, inches] = (variant ?? "36h11-6.5in").split("-");
  return { family: family === "16h5" ? "16h5" : "36h11", inches: parseFloat(inches) || 6.5 };
}
/**
 * One AprilTag, as AdvantageScope places it: a thin plate whose printed face looks along the pose's
 * +x, standing TAG_STANDOFF in front of the pose so it never z-fights with the field's tag plate.
 * Geometry and materials are shared by every tag of a kind (do not dispose them); `userData.tagId`
 * says which tag it shows (undefined for a missing or unknown ID, drawn as AdvantageScope's smiley).
 */
export function tagMesh(variant: string | undefined, id: number | undefined): THREE.Mesh {
  const { family, inches } = tagVariant(variant);
  const key = `${family}-${inches}`;
  let g = tagGeometries.get(key);
  if (!g) {
    // The printed size is the black square: the whole tag, white margin included, is 10/8 (36h11) or 8/6 (16h5) of it.
    const side = inches * IN * (family === "36h11" ? 10 / 8 : 8 / 6);
    tagGeometries.set(key, (g = new THREE.BoxGeometry(0.004, side, side).translate(-0.002 + TAG_STANDOFF, 0, 0).rotateX(Math.PI / 2)));
  }
  const tagId = knownTag(family, id) ? id : undefined;
  const face = tagFace(family, tagId);
  tagWhite ??= new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8 });
  const mesh = new THREE.Mesh(g, [face, tagWhite, tagWhite, tagWhite, tagWhite, tagWhite]);
  mesh.name = `AprilTag ${tagId ?? ""}`.trim();
  mesh.userData.tagId = tagId;
  return mesh;
}
const tagFace = (family: TagFamily, tagId: number | undefined) => {
  // Every tag without a known ID is the same smiley.
  const faceKey = `${family}|${tagId ?? "smile"}`;
  let face = tagFaces.get(faceKey);
  // Drawn a little toward the camera in depth (polygon offset): a print lies a millimetre over its
  // sheet, and from across the field that is less than the depth buffer can tell apart.
  if (!face) tagFaces.set(faceKey, (face = new THREE.MeshStandardMaterial({ map: tagTexture(family, tagId), roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 })));
  return face;
};
const printGeometries = new Map<string, THREE.PlaneGeometry>();
/**
 * Only a tag's printed square (its black border and data, no white margin), as one flat quad facing
 * +x with the tag's top at +z: laid just over a tag modelled in a field, whose own pattern is
 * hundreds of CAD triangles with hairline cracks between them (the sheet behind shows through as
 * lines). Shared like tagMesh's; `userData.tagId` says which tag it shows.
 */
export function tagPrint(variant: string | undefined, id: number | undefined): THREE.Mesh {
  const { family, inches } = tagVariant(variant);
  const key = `${family}-${inches}`;
  let g = printGeometries.get(key);
  if (!g) {
    // A plane faces +z with its texture's top at +y: turned to face +x, top up (+z), read left to right as seen from the front.
    g = new THREE.PlaneGeometry(inches * IN, inches * IN).rotateY(Math.PI / 2).rotateX(Math.PI / 2);
    const n = family === "36h11" ? 10 : 8;
    const uv = g.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (1 + uv.getX(i) * (n - 2)) / n, (1 + uv.getY(i) * (n - 2)) / n);
    printGeometries.set(key, g);
  }
  const tagId = knownTag(family, id) ? id : undefined;
  const mesh = new THREE.Mesh(g, tagFace(family, tagId));
  mesh.name = `AprilTag ${tagId ?? ""}`.trim();
  mesh.userData.tagId = tagId;
  return mesh;
}
/** True for geometry and materials tagMesh and tagPrint share between tags (a scene being torn down leaves them). */
export const sharedByTags = (o: object) =>
  [...tagGeometries.values()].includes(o as THREE.BoxGeometry) || [...printGeometries.values()].includes(o as THREE.PlaneGeometry) || [...tagFaces.values()].includes(o as THREE.MeshStandardMaterial) || o === tagWhite;
