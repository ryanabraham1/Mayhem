import { useEffect, useRef, useState, type MutableRefObject } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { fieldModel, hidden, IN, pieceMesh, pieceModel, ROBOT_MODEL_HINT, robotModel, rotations, seasonField, teamRobot } from "../changes/Replay3D";
import { useRobotRepo } from "../robotRepo";
import type { LiveScene } from "../core/review/livesim.ts";
import type { Season } from "../core/seasons.ts";
import { Button, Segmented } from "../ui";

export type InsetView = "quarter" | "side" | "top";
const BLUE = 0x2f6fde;
const RED = 0xd8433f;

/**
 * A stand-in until the team's CAD robot is added to AdvantageScope (tools/sim/cad-to-advantagescope.py):
 * frame, bumpers in the alliance colour, and an arrow on its front.
 */
function standIn(red: boolean) {
  const root = new THREE.Group();
  const frame = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.66, 0.16), new THREE.MeshStandardMaterial({ color: 0x3a3d44, roughness: 0.7 }));
  frame.position.z = 0.16;
  const bumpers = new THREE.Mesh(
    new THREE.ExtrudeGeometry(
      Object.assign(new THREE.Shape([new THREE.Vector2(-0.42, -0.42), new THREE.Vector2(0.42, -0.42), new THREE.Vector2(0.42, 0.42), new THREE.Vector2(-0.42, 0.42)]), {
        holes: [new THREE.Path([new THREE.Vector2(-0.33, -0.33), new THREE.Vector2(-0.33, 0.33), new THREE.Vector2(0.33, 0.33), new THREE.Vector2(0.33, -0.33)])],
      }),
      { depth: 0.13, bevelEnabled: false },
    ),
    new THREE.MeshStandardMaterial({ color: red ? RED : BLUE, roughness: 0.85 }),
  );
  bumpers.position.z = 0.03;
  const front = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.2, 3), new THREE.MeshStandardMaterial({ color: 0xf5f6f8, roughness: 0.6 }));
  front.rotation.z = -Math.PI / 2;
  front.position.set(0.2, 0, 0.26);
  root.add(frame, bumpers, front);
  return root;
}

/** Where the inset's camera sits, in the robot's own frame (x forward, y left, z up). */
const INSET: Record<InsetView, [number, number, number]> = { quarter: [1.5, 1.2, 1.0], side: [0, 1.9, 0.45], top: [0.01, 0, 2.3] };

/**
 * The live sim in 3D: the whole field with the robot on it (drag to orbit, scroll to zoom; the
 * camera follows the robot), and an inset that shows just the robot, close up, turning with it.
 * Uses the team's CAD robot and the season's field from AdvantageScope when they are installed.
 */
export function Live3D({
  scene: live,
  pose,
  season,
  red,
  speed,
  onFlat,
}: {
  scene: MutableRefObject<LiveScene>;
  /** The 2D pose, for robots that don't log a 3D one (Sim/RobotPose). */
  pose?: { x: number; y: number; heading: number };
  season: Season;
  red: boolean;
  /** How fast the sim runs against real time: below 1 the view draws less, so the sim keeps up. */
  speed: number;
  /** Switches to the 2D view. */
  onFlat: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [repo] = useRobotRepo();
  const frame = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState("Loading the field model…");
  const [isStandIn, setStandIn] = useState(false);
  /** The sim can't keep up even with the view at its lowest quality. */
  const [struggling, setStruggling] = useState(false);
  const [inset, setInset] = useState<InsetView>("quarter");
  const insetRef = useRef(inset);
  insetRef.current = inset;
  const poseRef = useRef(pose);
  poseRef.current = pose;
  const speedRef = useRef(speed);
  speedRef.current = speed;

  useEffect(() => {
    let cancelled = false;
    let raf = 0;
    const el = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      setStatus("This computer can't draw 3D (no WebGL). Switch to 2D.");
      return;
    }
    // Quality steps, best first: pixel ratio and the shortest time between frames (ms).
    const steps = [
      [Math.min(1.5, window.devicePixelRatio), 0],
      [1, 33],
      [0.75, 50],
      [0.5, 100],
      [0.5, 250],
    ];
    let quality = 0;
    let judged = performance.now();
    let lastDraw = 0;
    renderer.setPixelRatio(steps[0][0]);
    renderer.setScissorTest(true);
    renderer.toneMapping = THREE.NeutralToneMapping;
    el.prepend(renderer.domElement);
    const world = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    world.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    world.environmentIntensity = 0.35;
    const arena = new THREE.Color(0x15161b);
    const studio = new THREE.Color(0x23252c);
    const fog = new THREE.Fog(0x15161b, 28, 60);
    world.fog = fog;
    world.add(new THREE.HemisphereLight(0xffffff, 0x3c3f4a, 1.9));
    const sun = new THREE.DirectionalLight(0xffffff, 1.35);
    sun.position.set(3, -5, 12);
    world.add(sun);
    THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 200);
    camera.up.set(0, 0, 1);
    camera.position.set(-7, -7, 6);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    const close = new THREE.PerspectiveCamera(40, 4 / 3, 0.02, 50);
    close.up.set(0, 0, 1);
    // The inset's floor: a grid under the robot, so its motion reads without the field around it.
    const grid = new THREE.GridHelper(4, 16, 0x5a5f6b, 0x363a43);
    grid.rotation.x = Math.PI / 2;
    world.add(grid);

    const offset = new THREE.Vector2(season.field.length / 2, season.field.width / 2);
    let fieldRoot: THREE.Object3D | undefined;
    let robot: { root: THREE.Group; components: THREE.Group[] } | undefined;
    let pieces: ReturnType<typeof pieceMesh> | undefined;

    (async () => {
      try {
        const { field, list } = await seasonField(season, () => !cancelled && setStatus(`Downloading the ${season.year} field model…`), repo);
        const config = JSON.parse(field.config);
        offset.set(((config.widthInches ?? season.field.length / IN) * IN) / 2, ((config.heightInches ?? season.field.width / IN) * IN) / 2);
        const m = (await fieldModel(`${field.dir}/model.glb`, hidden(season))).clone();
        m.applyQuaternion(rotations(config.rotations));
        if (Array.isArray(config.position)) m.position.set(...(config.position as [number, number, number]));
        fieldRoot = m;
        // The team's robot: the robot repo's own, or one in AdvantageScope's userAssets (another team's robot would mislead).
        const team = teamRobot(list);
        robot = team ? await robotModel(team) : { root: standIn(red), components: [] };
        pieces = pieceMesh(await pieceModel(field, season.gamePiece), 1500);
        if (cancelled) return;
        world.add(fieldRoot, robot.root, ...pieces.meshes);
        setStandIn(!team);
        setStatus("");
      } catch (e) {
        if (!cancelled) setStatus(`${e instanceof Error ? e.message : String(e)} Switch to 2D to keep driving.`);
      }
    })();

    const place = new THREE.Matrix4();
    const yaw = new THREE.Quaternion();
    const eye = new THREE.Vector3();
    let followed: THREE.Vector3 | undefined;
    let drawnPieces: Float32Array | undefined;
    let dirty = true;
    let drawn: unknown[] = [];
    controls.addEventListener("change", () => (dirty = true));
    const render = () => {
      raf = requestAnimationFrame(render);
      // Every 2 s: a sim falling behind real time takes a step down in quality; one that has kept
      // up for 20 s takes a step back up.
      const t = performance.now();
      const slow = speedRef.current < 0.9;
      if (t - judged > (slow ? 2000 : 20000)) {
        judged = t;
        const next = slow ? Math.min(steps.length - 1, quality + 1) : Math.max(0, quality - 1);
        setStruggling(slow && quality === steps.length - 1);
        if (next !== quality) {
          quality = next;
          renderer.setPixelRatio(steps[quality][0]);
          dirty = true;
        }
      }
      if (t - lastDraw < steps[quality][1]) return;
      const w = el.clientWidth,
        h = el.clientHeight;
      if (!w || !h) return;
      if (renderer.domElement.width !== Math.floor(w * renderer.getPixelRatio()) || renderer.domElement.height !== Math.floor(h * renderer.getPixelRatio())) {
        renderer.setSize(w, h, false);
        dirty = true;
      }
      // Draw only when something changed (a sim tick, the camera, the inset, the size): the field
      // model is large, and drawing it every frame would take the time the sim needs.
      controls.update();
      const s = live.current;
      const p2 = poseRef.current;
      const frameBox = frame.current?.getBoundingClientRect();
      const inputs = [s, p2, robot, insetRef.current, frameBox?.width, frameBox?.height, frameBox?.left, frameBox?.top];
      if (!dirty && inputs.every((v, i) => v === drawn[i])) return;
      dirty = false;
      lastDraw = t;
      drawn = inputs;
      if (robot) {
        if (s.robot) {
          robot.root.position.set(s.robot.p[0] - offset.x, s.robot.p[1] - offset.y, s.robot.p[2]);
          robot.root.quaternion.set(...s.robot.q);
        } else if (p2) {
          robot.root.position.set(p2.x - offset.x, p2.y - offset.y, 0);
          robot.root.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), p2.heading);
        }
        s.components.forEach((c, i) => {
          const g = robot!.components[i];
          if (!g) return;
          g.position.set(...c.p);
          g.quaternion.set(...c.q);
        });
        // Follow the robot, keeping the angle the person chose.
        const now = robot.root.position.clone().setZ(0.4);
        if (followed) {
          const delta = now.clone().sub(followed);
          camera.position.add(delta);
          controls.target.add(delta);
        } else {
          controls.target.copy(now);
          camera.position.set(now.x - 4.5 * Math.sign(now.x || 1), now.y - 4.5, 4.2);
        }
        followed = now;
      }
      if (pieces && s.pieces !== drawnPieces) {
        drawnPieces = s.pieces;
        let n = 0;
        const xyz = s.pieces;
        for (let i = 0; i + 2 < xyz.length; i += 3, n++) {
          place.makeTranslation(xyz[i] - offset.x, xyz[i + 1] - offset.y, xyz[i + 2]).multiply(pieces.base);
          for (const m of pieces.meshes) if (n < m.instanceMatrix.count) m.setMatrixAt(n, place);
        }
        for (const m of pieces.meshes) {
          m.count = Math.min(n, m.instanceMatrix.count);
          m.instanceMatrix.needsUpdate = true;
        }
      }
      // The field.
      grid.visible = false;
      world.background = arena;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setViewport(0, 0, w, h);
      renderer.setScissor(0, 0, w, h);
      renderer.render(world, camera);
      // The robot alone, in the inset's frame (drawn by the page over this spot).
      const box = frameBox;
      const at = el.getBoundingClientRect();
      if (!robot || !box || !box.width) return;
      const [x, y, bw, bh] = [box.left - at.left, at.bottom - box.bottom, box.width, box.height];
      if (fieldRoot) fieldRoot.visible = false;
      if (pieces) for (const m of pieces.meshes) m.visible = false;
      grid.visible = true;
      grid.position.set(robot.root.position.x, robot.root.position.y, 0.001);
      world.background = studio;
      world.fog = null;
      yaw.setFromAxisAngle(new THREE.Vector3(0, 0, 1), new THREE.Euler().setFromQuaternion(robot.root.quaternion, "ZYX").z);
      eye.set(...INSET[insetRef.current]).applyQuaternion(yaw).add(robot.root.position);
      close.position.copy(eye);
      close.lookAt(robot.root.position.x, robot.root.position.y, robot.root.position.z + 0.3);
      close.aspect = bw / bh;
      close.updateProjectionMatrix();
      renderer.setViewport(x, y, bw, bh);
      renderer.setScissor(x, y, bw, bh);
      renderer.render(world, close);
      if (fieldRoot) fieldRoot.visible = true;
      if (pieces) for (const m of pieces.meshes) m.visible = true;
      world.fog = fog;
    };
    render();
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      controls.dispose();
      world.environment?.dispose();
      pmrem.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [season, red, live, repo]);

  return (
    <div className="mx-live-3d" ref={host} role="region" aria-label="Field in 3D" title="Drag to orbit, scroll to zoom">
      {status && <p className="mx-live-3d-status">{status}</p>}
      <div className="mx-live-inset" ref={frame} role="group" aria-label="Robot close-up">
        <span className="mx-live-inset-label">Robot</span>
        <Segmented
          label="Robot camera"
          value={inset}
          onChange={setInset}
          options={[
            { value: "quarter", label: "3/4" },
            { value: "side", label: "Side" },
            { value: "top", label: "Top" },
          ]}
        />
      </div>
      {struggling && (
        <div className="mx-live-3d-slow" role="status">
          <span>This computer draws 3D too slowly to keep the sim at full speed.</span>
          <Button size="sm" variant="primary" onClick={onFlat}>
            Switch to 2D
          </Button>
        </div>
      )}
      {isStandIn && <span className="mx-live-3d-note">Stand-in robot: to see the real one, {ROBOT_MODEL_HINT}.</span>}
    </div>
  );
}
