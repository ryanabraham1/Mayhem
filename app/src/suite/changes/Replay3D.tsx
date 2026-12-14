import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { sampleAt, track3D, type Track3D } from "./sim3d.ts";
import { nativeRead } from "../native";
import { assets, fieldFor, fieldModel, pieceModel, robotModel, paint, stagedPieces, type Asset, type PieceShape } from "../../three/advantageScope.ts";
import { DEFAULT_SEASON, type Season } from "../core/seasons.ts";

export async function loadTrack3D(path: string) {
  return track3D(await nativeRead(path));
}

/** One instanced mesh per part of the game piece model, so hundreds of pieces draw in a few calls. */
interface PieceMesh {
  meshes: THREE.InstancedMesh[];
  /** The piece model's own transform (its config rotations and position). */
  base: THREE.Matrix4;
}

function pieceMesh(shape: PieceShape, capacity: number): PieceMesh {
  const meshes = shape.parts.map((p) => {
    const m = new THREE.InstancedMesh(p.geometry, p.material, Math.max(1, capacity));
    m.count = 0;
    m.frustumCulled = false;
    return m;
  });
  return { meshes, base: shape.base };
}

interface Rig {
  root: THREE.Group;
  components: THREE.Group[];
  /** Every game piece of this run, on the ground and in the air. */
  pieces: PieceMesh;
  /**
   * 2025 runs that log Sim/Coral: coral drawn from its poses (rotation applied) and algae from
   * Sim/Algae. Then Sim/Fuel and Sim/FlyingFuel are not drawn: they repeat these as points.
   */
  posed?: { coral: PieceMesh; algae: PieceMesh };
  /** The robot code's pose estimate, a see-through copy of the robot (AdvantageScope's ghost). */
  estimate?: THREE.Group;
  /** Which samples are drawn now, so pieces are only rewritten when they change. */
  drawn: { fuel?: unknown; flying?: unknown; coral?: unknown; algae?: unknown };
}

const GHOST = new THREE.MeshBasicMaterial({ color: 0x9a92b8, transparent: true, opacity: 0.35, depthWrite: false });
/** AdvantageScope's default ghost colour. */
const ESTIMATE = new THREE.MeshBasicMaterial({ color: 0x2fd36b, transparent: true, opacity: 0.3, depthWrite: false });
const setGhost = (rig: Rig, ghost: boolean) => paint(rig.root, ghost ? GHOST : undefined);

type Shape = PieceShape;
const pieceMeshes = (rig: Rig) => [...rig.pieces.meshes, ...(rig.posed ? [...rig.posed.coral.meshes, ...rig.posed.algae.meshes] : [])];

async function buildRig(asset: Asset, shape: Shape, track: Track3D, posed?: { coral: Shape; algae: Shape }): Promise<Rig> {
  const robot = await robotModel(asset);
  let estimate: THREE.Group | undefined;
  if (track.estimate.length) {
    estimate = (await robotModel(asset)).root;
    paint(estimate, ESTIMATE);
    estimate.renderOrder = 1;
  }
  return {
    ...robot,
    pieces: pieceMesh(shape, posed ? 0 : track.maxPieces),
    posed: posed && { coral: pieceMesh(posed.coral, track.maxCoral), algae: pieceMesh(posed.algae, track.maxAlgae) },
    estimate,
    drawn: {},
  };
}

const place = new THREE.Matrix4();
const turn = new THREE.Quaternion();
const spot = new THREE.Vector3();
const ONE = new THREE.Vector3(1, 1, 1);
function finish(pieces: PieceMesh, n: number) {
  for (const m of pieces.meshes) {
    m.count = Math.min(n, m.instanceMatrix.count);
    m.instanceMatrix.needsUpdate = true;
  }
}
function drawPieces(rig: Rig, track: Track3D, t: number, offset: THREE.Vector2) {
  // Before a list's first sample nothing is known yet: draw none of it rather than the future.
  const at = <T extends { t: number }>(list: T[]) => (list.length && t + 1e-6 >= list[0].t ? sampleAt(list, t) : undefined);
  if (rig.posed) {
    const coral = at(track.coral),
      algae = at(track.algae);
    if (rig.drawn.coral === coral && rig.drawn.algae === algae) return;
    rig.drawn = { coral, algae };
    const { coral: cm, algae: am } = rig.posed;
    const v = coral?.pose ?? new Float32Array();
    let n = 0;
    for (let i = 0; i + 6 < v.length; i += 7, n++) {
      // WPILib's quaternion is w, x, y, z; the model's base transform puts its axis on the pose's x.
      place.compose(spot.set(v[i] - offset.x, v[i + 1] - offset.y, v[i + 2]), turn.set(v[i + 4], v[i + 5], v[i + 6], v[i + 3]).normalize(), ONE).multiply(cm.base);
      for (const m of cm.meshes) if (n < m.instanceMatrix.count) m.setMatrixAt(n, place);
    }
    finish(cm, n);
    const xyz = algae?.xyz ?? new Float32Array();
    n = 0;
    for (let i = 0; i + 2 < xyz.length; i += 3, n++) {
      place.makeTranslation(xyz[i] - offset.x, xyz[i + 1] - offset.y, xyz[i + 2]).multiply(am.base);
      for (const m of am.meshes) if (n < m.instanceMatrix.count) m.setMatrixAt(n, place);
    }
    finish(am, n);
    return;
  }
  const fuel = at(track.fuel),
    flying = at(track.flying);
  if (rig.drawn.fuel === fuel && rig.drawn.flying === flying) return;
  rig.drawn = { fuel, flying };
  let n = 0;
  for (const set of [fuel, flying]) {
    if (!set) continue;
    const xyz = set.xyz;
    for (let i = 0; i + 2 < xyz.length; i += 3) {
      place.makeTranslation(xyz[i] - offset.x, xyz[i + 1] - offset.y, xyz[i + 2]).multiply(rig.pieces.base);
      for (const m of rig.pieces.meshes) if (n < m.instanceMatrix.count) m.setMatrixAt(n, place);
      n++;
    }
  }
  finish(rig.pieces, n);
}

function pose(rig: Rig, track: Track3D, t: number, offset: THREE.Vector2) {
  const r = sampleAt(track.robot, t);
  if (r) {
    rig.root.position.set(r.p[0] - offset.x, r.p[1] - offset.y, r.p[2]);
    rig.root.quaternion.set(...r.q);
  }
  track.components.forEach((list, i) => {
    const c = sampleAt(list, t);
    const g = rig.components[i];
    if (c && g) {
      g.position.set(...c.p);
      g.quaternion.set(...c.q);
    }
  });
  const e = rig.estimate && sampleAt(track.estimate, t);
  if (rig.estimate && e) {
    rig.estimate.position.set(e.x - offset.x, e.y - offset.y, 0);
    rig.estimate.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), e.heading);
  }
  drawPieces(rig, track, t, offset);
}

export type View3D = "side" | "overlay";

/** Before and after runs in 3D on one clock: side by side (same camera) or the old run as a ghost. */
export function Replay3D({
  season = DEFAULT_SEASON,
  logs,
  time,
  view,
  estimate = true,
  onCanvas,
}: {
  /** The game whose field model to load. */
  season?: Season;
  logs: { before?: string; after?: string };
  time: number;
  view: View3D;
  /** Draw the pose estimate as a ghost, as AdvantageScope's 3D Field tab does. */
  estimate?: boolean;
  onCanvas?: (canvas: HTMLCanvasElement | null) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState("Loading the 3D field and robot…");
  const state = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    rigs: { before?: Rig; after?: Rig };
    tracks: { before?: Track3D; after?: Track3D };
    offset: THREE.Vector2;
  }>(undefined);
  const timeRef = useRef(time);
  timeRef.current = time;
  const viewRef = useRef(view);
  viewRef.current = view;
  const estimateRef = useRef(estimate);
  estimateRef.current = estimate;
  const key = useMemo(() => `${season.year}|${logs.before}|${logs.after}`, [season.year, logs.before, logs.after]);

  useEffect(() => {
    let cancelled = false;
    let frame = 0;
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    renderer.setScissorTest(true);
    el.appendChild(renderer.domElement);
    onCanvas?.(renderer.domElement);
    // A clean, matte look (like simfrc): soft even light, no glare, colours kept true.
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1.0;
    const scene = new THREE.Scene();
    // CAD and field materials are physically based: without something to reflect they render black.
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.35;
    // A dark arena around a lit field.
    scene.background = new THREE.Color(0x15161b);
    scene.fog = new THREE.Fog(0x15161b, 28, 60);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x3c3f4a, 1.9));
    const sun = new THREE.DirectionalLight(0xffffff, 1.35);
    sun.position.set(3, -5, 12);
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0xdfe6ff, 0.45);
    fill.position.set(-6, 5, 8);
    scene.add(fill);
    THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 200);
    camera.up.set(0, 0, 1);
    camera.position.set(-6, -6, 5);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    // A still picture is not drawn again: that kept the GPU busy for as long as a replay was open.
    // It is out of date when the models load, the camera moves, the canvas changes size or its GPU
    // context comes back; and when the replay's time or view changes (`shown`).
    let stale = true;
    let shown = "";
    const refresh = () => {
      stale = true;
    };
    controls.addEventListener("change", refresh);
    renderer.domElement.addEventListener("webglcontextrestored", refresh);
    state.current = { renderer, scene, camera, controls, rigs: {}, tracks: {}, offset: new THREE.Vector2() };

    (async () => {
      try {
        const list = await assets();
        const field = fieldFor(list, season);
        const robot = list.find((a) => a.kind === "robot" && a.user) ?? list.find((a) => a.kind === "robot");
        if (!field || !robot) throw new Error("Install AdvantageScope and add the team's robot model (tools/sim/cad-to-advantagescope.py) to see 3D replays.");
        const { root: fieldRoot, config: fieldConfig, offset } = await fieldModel(field, season, season.simLogsPieces ? season.gamePiece : undefined);
        state.current!.offset = offset;
        scene.add(fieldRoot);
        refresh();
        const [before, after] = await Promise.all([logs.before ? loadTrack3D(logs.before) : undefined, logs.after ? loadTrack3D(logs.after) : undefined]);
        if (cancelled) return;
        if (!before && !after) throw new Error("These runs did not log a 3D robot pose (/RealOutputs/Sim/RobotPose).");
        state.current!.tracks = { before, after };
        const shape = await pieceModel(field, season.gamePiece);
        // 2025 runs that log every coral's pose (Sim/Coral) draw coral and algae as they really sit.
        const posedRun = (track?: Track3D) => season.year === 2025 && !!track?.coral.length;
        const posed = posedRun(before) || posedRun(after) ? { coral: await pieceModel(field, /coral/i), algae: await pieceModel(field, /algae/i) } : undefined;
        // Those runs log every piece themselves, so the field's staged ones would be drawn twice.
        if (posed) for (const o of stagedPieces(fieldRoot, fieldConfig)) o.visible = false;
        for (const [side, track] of [["before", before], ["after", after]] as const) {
          if (!track) continue;
          const rig = await buildRig(robot, shape, track, posedRun(track) ? posed : undefined);
          if (cancelled) return;
          scene.add(rig.root, ...pieceMeshes(rig));
          if (rig.estimate) scene.add(rig.estimate);
          state.current!.rigs[side] = rig;
          refresh();
        }
        // Start above the robot, looking at it from the middle of the field (never from inside a wall).
        // Where it is now, not where it spawned: opened mid-replay, or after the auto moved it to its
        // start pose, the spawn spot can be across the field and the robot would be out of view.
        const lead = (after ?? before)!;
        const start = sampleAt(lead.robot, timeRef.current) ?? lead.robot[0];
        const at = new THREE.Vector3(start.p[0] - offset.x, start.p[1] - offset.y, 0.4);
        const toCenter = new THREE.Vector3(-at.x, -at.y * 0.4, 0).normalize();
        controls.target.copy(at);
        camera.position.set(at.x + toCenter.x * 3.6, at.y + toCenter.y * 3.6, 3.4);
        refresh();
        setStatus("");
      } catch (e) {
        setStatus(String(e instanceof Error ? e.message : e));
      }
    })();

    let followed: THREE.Vector3 | undefined;
    const render = () => {
      frame = requestAnimationFrame(render);
      const s = state.current!;
      const w = el.clientWidth,
        h = el.clientHeight;
      if (renderer.domElement.width !== Math.floor(w * renderer.getPixelRatio()) || renderer.domElement.height !== Math.floor(h * renderer.getPixelRatio())) {
        renderer.setSize(w, h, false);
        stale = true;
      }
      const t = timeRef.current;
      if (s.rigs.before && s.tracks.before) pose(s.rigs.before, s.tracks.before, t, s.offset);
      if (s.rigs.after && s.tracks.after) pose(s.rigs.after, s.tracks.after, t, s.offset);
      // Follow the robot: move the camera with it, keeping the angle the person chose.
      const lead = s.rigs.after?.root ?? s.rigs.before?.root;
      if (lead) {
        const now = lead.position.clone().setZ(0.4);
        if (followed) {
          const delta = now.clone().sub(followed);
          camera.position.add(delta);
          controls.target.add(delta);
        }
        followed = now;
      }
      controls.update();
      const picture = `${t}|${viewRef.current}|${estimateRef.current}`;
      if (!stale && picture === shown) return;
      stale = false;
      shown = picture;
      const side = viewRef.current === "side" && s.rigs.before && s.rigs.after;
      // Each run's own pieces and pose estimate; overlaid, only the after run's (the before
      // robot is the ghost there, and two sets of pieces in one place would read as one jumble).
      const show = (rig: Rig | undefined, on: boolean, extras = on) => {
        if (!rig) return;
        rig.root.visible = on;
        for (const m of pieceMeshes(rig)) m.visible = extras;
        if (rig.estimate) rig.estimate.visible = extras && estimateRef.current;
      };
      if (side) {
        camera.aspect = w / 2 / h;
        camera.updateProjectionMatrix();
        for (const [i, which] of (["before", "after"] as const).entries()) {
          show(s.rigs.before, which === "before");
          show(s.rigs.after, which === "after");
          setGhost(s.rigs.before!, false);
          renderer.setViewport((i * w) / 2, 0, w / 2, h);
          renderer.setScissor((i * w) / 2, 0, w / 2, h);
          renderer.render(scene, camera);
        }
      } else {
        show(s.rigs.before, true, !s.rigs.after);
        show(s.rigs.after, true);
        if (s.rigs.before) setGhost(s.rigs.before, !!s.rigs.after);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setViewport(0, 0, w, h);
        renderer.setScissor(0, 0, w, h);
        renderer.render(scene, camera);
      }
    };
    render();
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      controls.dispose();
      scene.environment?.dispose();
      pmrem.dispose();
      renderer.dispose();
      // Give the GL context back now: WebKit allows only a few at once, and a context left for
      // garbage collection counts against the next replay's.
      renderer.forceContextLoss();
      el.removeChild(renderer.domElement);
      onCanvas?.(null);
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="mx-replay-3d" ref={host} aria-label="3D replay (drag to orbit, scroll to zoom)">
      {status && <p className="mx-replay-3d-status">{status}</p>}
      {view === "side" && logs.before && logs.after && !status && (
        <>
          <span className="mx-replay-3d-tag is-left">Before</span>
          <span className="mx-replay-3d-tag is-right">After</span>
        </>
      )}
    </div>
  );
}
