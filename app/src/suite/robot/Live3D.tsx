import { useEffect, useRef, useState, type MutableRefObject } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { fieldScene, pieceShapes, Pieces, placeComponent, ROBOT_MODEL_HINT, robotModel, seasonField, teamRobot } from "../changes/Replay3D";
import { useRobotRepo } from "../robotRepo";
import type { LiveScene } from "../core/review/livesim.ts";
import type { Season } from "../core/seasons.ts";
import { Button, Segmented } from "../ui";
import { aim, exposeScene, FIELD_DEPTH, pickAt, sceneReport } from "../../three/inspect.ts";

export type InsetView = "quarter" | "side" | "top";
const BLUE = 0x2f6fde;
const RED = 0xd8433f;

/**
 * A stand-in until the team's CAD robot is added to AdvantageScope (tools/sim/cad-to-advantagescope.py):
 * frame, bumpers in the alliance colour, an arrow on its front, and four swerve wheels on the carpet
 * and a shadow under it (without them the frame and bumpers, 3-8 cm up, looked like they floated over it).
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
  // Four 4 in swerve wheels in the frame's corners, touching the carpet (the robot's z = 0).
  const wheel = new THREE.CylinderGeometry(0.0508, 0.0508, 0.038, 24);
  const tread = new THREE.MeshStandardMaterial({ color: 0x1b1c20, roughness: 0.9 });
  const wheels = [-1, 1].flatMap((sx) =>
    [-1, 1].map((sy) => {
      const w = new THREE.Mesh(wheel, tread);
      w.position.set(sx * 0.255, sy * 0.255, 0.0508);
      return w;
    }),
  );
  // A soft shadow on the carpet under it (the view draws no shadows): what shows a box is standing on the floor.
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(0.98, 0.98),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 }),
  );
  shadow.position.z = 0.001;
  root.add(frame, bumpers, front, ...wheels, shadow);
  root.name = "robot";
  return root;
}

/** Where the inset's camera sits, in the robot's own frame (x forward, y left, z up). */
const INSET: Record<InsetView, [number, number, number]> = { quarter: [1.5, 1.2, 1.0], side: [0, 1.9, 0.45], top: [0.01, 0, 2.3] };
/** The point on the robot the inset's camera looks at, in the robot's frame. */
const INSET_TARGET: [number, number, number] = [0, 0, 0.3];
type V3 = [number, number, number];
/**
 * The robot close-up's camera: where it is and what it looks at, as offsets from the robot (in the
 * robot's own frame when it turns with the robot, else the field's), and the preset it started from.
 */
export interface InsetCamera {
  view: InsetView;
  eye: V3;
  target: V3;
  /** "robot": the camera turns with the robot. "field": it keeps its direction on the field. */
  frame: "robot" | "field";
}
export const presetInset = (view: InsetView, frame: InsetCamera["frame"] = "robot"): InsetCamera => ({ view, eye: [...INSET[view]], target: [...INSET_TARGET], frame });
/** The closest the close-up comes to what it looks at, and the farthest (metres). */
export const INSET_ZOOM = { min: 0.7, max: 6 };
/** The lowest the close-up's camera goes: above the carpet. */
export const INSET_FLOOR = 0.05;
/** Keeps a close-up camera sensible: looking at the robot (not far off or under the carpet), its eye above the carpet, at a distance it can zoom to. */
export function clampInset(c: InsetCamera): InsetCamera {
  const target = new THREE.Vector3(...c.target);
  const flat = Math.hypot(target.x, target.y);
  if (flat > 1.5) target.multiplyScalar(1.5 / flat);
  target.z = Math.max(0, Math.min(1.5, target.z));
  const eye = new THREE.Vector3(...c.eye);
  const look = eye.clone().sub(target);
  const d = look.length() || 1;
  look.multiplyScalar(Math.max(INSET_ZOOM.min, Math.min(INSET_ZOOM.max, d)) / d);
  eye.copy(target).add(look);
  // Never inside the robot, wherever it was panned to: at least INSET_ZOOM.min from the robot's middle.
  const centre = new THREE.Vector3(...INSET_TARGET);
  const out = eye.clone().sub(centre);
  if (out.length() < INSET_ZOOM.min) eye.copy(centre).add(out.lengthSq() ? out.setLength(INSET_ZOOM.min) : new THREE.Vector3(INSET_ZOOM.min, 0, 0));
  eye.z = Math.max(INSET_FLOOR, eye.z);
  return { ...c, eye: eye.toArray() as V3, target: target.toArray() as V3 };
}
const insetKey = (repo: string) => `mayhem.live-inset.${repo || "default"}`;
/** The close-up camera chosen for this robot code (the open project's), kept across restarts. */
export function savedInset(repo: string): InsetCamera {
  try {
    const c = JSON.parse(localStorage.getItem(insetKey(repo)) ?? "null") as InsetCamera | null;
    if (c && c.view in INSET && (c.frame === "robot" || c.frame === "field") && [...c.eye, ...c.target].every(Number.isFinite) && c.eye.length === 3 && c.target.length === 3) return clampInset(c);
  } catch {
    // a bad saved camera: start from the preset
  }
  return presetInset("quarter");
}
const saveInset = (repo: string, c: InsetCamera) => {
  try {
    localStorage.setItem(insetKey(repo), JSON.stringify(c));
  } catch {
    // storage full or off: the camera is still used, just not kept
  }
};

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
  const [initialInset] = useState(() => savedInset(repo));
  const [inset, setInset] = useState<InsetView>(initialInset.view);
  const insetRef = useRef(inset);
  insetRef.current = inset;
  /** The close-up's camera: turned by hand (drag to orbit, right-drag or two fingers to pan, scroll or pinch to zoom), kept per robot code. */
  const insetCamera = useRef<InsetCamera>(initialInset);
  const [turnsWithRobot, setTurnsWithRobot] = useState(insetCamera.current.frame === "robot");
  const surface = useRef<HTMLDivElement>(null);
  /** Tells the drawing loop the close-up's camera changed (set by it). */
  const insetChanged = useRef<(c: InsetCamera) => void>(() => {});
  const setInsetCamera = (c: InsetCamera) => {
    insetCamera.current = clampInset(c);
    saveInset(repo, insetCamera.current);
    insetChanged.current(insetCamera.current);
  };
  /** The robot's heading as last drawn, to turn the close-up's camera between the robot's frame and the field's. */
  const robotYaw = useRef(new THREE.Quaternion());
  const toggleTurn = () => {
    const c = insetCamera.current;
    const turn = c.frame === "robot" ? robotYaw.current : robotYaw.current.clone().invert();
    const move = (v: V3) => new THREE.Vector3(...v).applyQuaternion(turn).toArray() as V3;
    setInsetCamera({ ...c, eye: move(c.eye), target: move(c.target), frame: c.frame === "robot" ? "field" : "robot" });
    setTurnsWithRobot(c.frame !== "robot");
  };
  const pickInset = (v: InsetView) => {
    setInset(v);
    setInsetCamera(presetInset(v, insetCamera.current.frame));
  };
  // Another project's robot code: its own close-up camera.
  useEffect(() => {
    const c = savedInset(repo);
    insetCamera.current = c;
    setInset(c.view);
    setTurnsWithRobot(c.frame === "robot");
    insetChanged.current(c);
  }, [repo]);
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
    // Quality steps, best first: pixel ratio and the shortest time between frames (ms). Fewer frames
    // before fewer pixels: below one pixel per screen pixel, bolts and edges turn to speckle that
    // crawls as the camera moves, and AprilTags lose their cells.
    const steps = [
      [Math.min(1.5, window.devicePixelRatio), 0],
      [1, 33],
      [1, 66],
      [1, 125],
      [0.75, 250],
    ];
    let quality = 0;
    let qualityChanges = 0;
    let judged = performance.now();
    let lastDraw = 0;
    let measureDraw = false;
    let resumeAt = 0;
    renderer.setPixelRatio(steps[0][0]);
    renderer.setScissorTest(true);
    renderer.toneMapping = THREE.NeutralToneMapping;
    el.prepend(renderer.domElement);
    let frames = 0;
    exposeScene(renderer.domElement, {
      report: () => ({ ...sceneReport(world, offset, frames), quality: { step: quality, changes: qualityChanges } }),
      look: (eye, at) => {
        aim(camera, controls.target, offset, eye, at);
        dirty = true;
      },
      pick: (x, y) => pickAt(world, camera, renderer.domElement, offset, x, y),
      cameras: () => ({
        main: [camera.position.x + offset.x, camera.position.y + offset.y, camera.position.z],
        inset: insetDrawn ? [insetDrawn.x + offset.x, insetDrawn.y + offset.y, insetDrawn.z] : undefined,
      }),
      get scene() {
        return world;
      },
    });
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
    const camera = new THREE.PerspectiveCamera(45, 1, FIELD_DEPTH.near, FIELD_DEPTH.far);
    camera.up.set(0, 0, 1);
    camera.position.set(-7, -7, 6);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.minDistance = FIELD_DEPTH.minDistance;
    // The close-up is never nearer than INSET_ZOOM.min to the robot nor farther than INSET_ZOOM.max.
    const close = new THREE.PerspectiveCamera(40, 4 / 3, 0.05, 20);
    close.up.set(0, 0, 1);
    // The close-up's own orbit controls (the field view's kind), on its surface: the person moves its
    // camera with them; each drawing then puts the camera back with the robot, at the chosen angle.
    const insetControls = new OrbitControls(close, surface.current ?? renderer.domElement);
    insetControls.enableDamping = false;
    insetControls.minDistance = INSET_ZOOM.min;
    insetControls.maxDistance = INSET_ZOOM.max;
    insetControls.screenSpacePanning = true;
    /** The drawing is placing the camera (not the person). */
    let placing = false;
    const robotTurn = new THREE.Quaternion();
    const robotAt = new THREE.Vector3();
    let insetVersion = 0;
    insetChanged.current = () => void insetVersion++;
    insetControls.addEventListener("change", () => {
      if (placing) return;
      const back = robotTurn.clone().invert();
      insetCamera.current = clampInset({
        ...insetCamera.current,
        eye: close.position.clone().sub(robotAt).applyQuaternion(back).toArray() as V3,
        target: insetControls.target.clone().sub(robotAt).applyQuaternion(back).toArray() as V3,
      });
      insetVersion++;
    });
    insetControls.addEventListener("end", () => saveInset(repo, insetCamera.current));
    // The inset's floor: a grid under the robot, so its motion reads without the field around it.
    const grid = new THREE.GridHelper(4, 16, 0x5a5f6b, 0x363a43);
    grid.rotation.x = Math.PI / 2;
    world.add(grid);

    const offset = new THREE.Vector2(season.field.length / 2, season.field.width / 2);
    let fieldRoot: THREE.Object3D | undefined;
    let robot: { root: THREE.Group; components: THREE.Group[] } | undefined;
    let pieces: Pieces | undefined;
    // Draw only when something changed (see render).
    let dirty = true;

    (async () => {
      try {
        const { field, list } = await seasonField(season, () => !cancelled && setStatus(`Downloading the ${season.year} field model…`), repo);
        const view = await fieldScene(field, season);
        offset.copy(view.offset);
        fieldRoot = view.root;
        // The open project's robot: the one its robot code commits (another robot would mislead).
        const team = teamRobot(list, repo);
        robot = team ? await robotModel(team) : { root: standIn(red), components: [] };
        // The pieces the robot code logs, where it has them each tick (the field's staged ones only stand in for kinds it doesn't log).
        pieces = new Pieces(await pieceShapes(field, season), view.staged);
        if (cancelled) return;
        world.add(fieldRoot, robot.root, pieces.group);
        dirty = true;
        setStandIn(!team);
        setStatus("");
      } catch (e) {
        if (!cancelled) setStatus(`${e instanceof Error ? e.message : String(e)} Switch to 2D to keep driving.`);
      }
    })();

    const yaw = new THREE.Quaternion();
    let followed: THREE.Vector3 | undefined;
    let drawn: unknown[] = [];
    /** Where the inset's camera was last drawn from. */
    let insetDrawn: THREE.Vector3 | undefined;
    controls.addEventListener("change", () => (dirty = true));
    const render = () => {
      raf = requestAnimationFrame(render);
      // Every 2 s: a sim falling behind real time takes a step down in quality; one that has kept
      // up for 20 s takes a step back up.
      const t = performance.now();
      // With software WebGL even one field render can stall the UI for several
      // probe ticks. Give the probe a turn before drawing again, even when the
      // frame-rate cap expired during the stall itself.
      if (measureDraw) {
        measureDraw = false;
        const delay = t - lastDraw;
        if (delay > 100) resumeAt = t + Math.min(250, delay);
      }
      const slow = speedRef.current < 0.9;
      if (t - judged > (slow ? 2000 : 20000)) {
        judged = t;
        const next = slow ? Math.min(steps.length - 1, quality + 1) : Math.max(0, quality - 1);
        setStruggling(slow && quality === steps.length - 1);
        if (next !== quality) {
          quality = next;
          qualityChanges++;
          dirty = true;
        }
      }
      if (t < resumeAt || t - lastDraw < steps[quality][1]) return;
      const w = el.clientWidth,
        h = el.clientHeight;
      if (!w || !h) return;
      // Resizing clears WebGL's drawing buffer. Do it only on a frame we will paint,
      // never before returning early to give the simulator time to catch up.
      if (renderer.getPixelRatio() !== steps[quality][0]) renderer.setPixelRatio(steps[quality][0]);
      if (renderer.domElement.width !== Math.floor(w * renderer.getPixelRatio()) || renderer.domElement.height !== Math.floor(h * renderer.getPixelRatio())) {
        renderer.setSize(w, h, false);
        dirty = true;
      }
      // Draw only when something changed (a sim tick, the camera, the inset, the size): the field
      // model is large, and drawing it every frame would take the time the sim needs.
      controls.update();
      const s = live.current;
      const p2 = s.robot ? undefined : poseRef.current;
      const frameBox = frame.current?.getBoundingClientRect();
      const inputs = [s, p2?.x, p2?.y, p2?.heading, robot, insetRef.current, insetVersion, frameBox?.width, frameBox?.height, frameBox?.left, frameBox?.top];
      if (!dirty && inputs.every((v, i) => v === drawn[i])) return;
      dirty = false;
      lastDraw = t;
      measureDraw = true;
      drawn = inputs;
      if (robot) {
        if (s.robot) {
          robot.root.position.set(s.robot.p[0] - offset.x, s.robot.p[1] - offset.y, s.robot.p[2]);
          robot.root.quaternion.set(...s.robot.q);
        } else if (p2) {
          robot.root.position.set(p2.x - offset.x, p2.y - offset.y, 0);
          robot.root.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), p2.heading);
        }
        robot.components.forEach((g, i) => placeComponent(g, s.components[i]));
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
      pieces?.draw(s, offset);
      pieces?.setFuelDetail(quality > 0);
      // The field.
      grid.visible = false;
      world.background = arena;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setViewport(0, 0, w, h);
      renderer.setScissor(0, 0, w, h);
      renderer.render(world, camera);
      frames++;
      // The robot alone, in the inset's frame (drawn by the page over this spot).
      const box = frameBox;
      const at = el.getBoundingClientRect();
      if (!robot || !box || !box.width) return;
      const [x, y, bw, bh] = [box.left - at.left, at.bottom - box.bottom, box.width, box.height];
      if (fieldRoot) fieldRoot.visible = false;
      if (pieces) pieces.group.visible = false;
      grid.visible = true;
      grid.position.set(robot.root.position.x, robot.root.position.y, 0.001);
      world.background = studio;
      world.fog = null;
      yaw.setFromAxisAngle(new THREE.Vector3(0, 0, 1), new THREE.Euler().setFromQuaternion(robot.root.quaternion, "ZYX").z);
      robotYaw.current.copy(yaw);
      robotTurn.copy(insetCamera.current.frame === "robot" ? yaw : new THREE.Quaternion());
      robotAt.copy(robot.root.position);
      placing = true;
      insetControls.target.set(...insetCamera.current.target).applyQuaternion(robotTurn).add(robotAt);
      close.position.set(...insetCamera.current.eye).applyQuaternion(robotTurn).add(robotAt);
      insetControls.update();
      placing = false;
      insetDrawn = close.position.clone();
      close.aspect = bw / bh;
      close.updateProjectionMatrix();
      renderer.setViewport(x, y, bw, bh);
      renderer.setScissor(x, y, bw, bh);
      // The field pass just updated the entire scene. Only the inset grid moved.
      grid.updateMatrixWorld();
      world.matrixWorldAutoUpdate = false;
      renderer.render(world, close);
      world.matrixWorldAutoUpdate = true;
      if (fieldRoot) fieldRoot.visible = true;
      if (pieces) pieces.group.visible = true;
      world.fog = fog;
    };
    render();
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      controls.dispose();
      insetControls.dispose();
      insetChanged.current = () => {};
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
        <div
          className="mx-live-inset-surface"
          ref={surface}
          role="img"
          aria-label="Robot close-up camera"
          title="Drag to orbit, right-drag or two fingers to pan, scroll or pinch to zoom, double-click to reset"
          onDoubleClick={() => setInsetCamera(presetInset(insetCamera.current.view, insetCamera.current.frame))}
          onPointerDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
        />
        <span className="mx-live-inset-label">Robot</span>
        <button type="button" className="mx-live-inset-turn" aria-pressed={turnsWithRobot} onClick={toggleTurn} title="On: the camera turns with the robot. Off: it keeps its direction on the field.">
          Turns with robot
        </button>
        <Segmented
          label="Robot camera"
          value={inset}
          onChange={pickInset}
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
