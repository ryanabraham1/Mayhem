import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Pane } from "../core/layout.ts";
import { poses3, type Pose3 } from "../core/geometry.ts";
import { useStudio } from "../store";
import { readTheme } from "./canvas";
import { SignalChips } from "./SignalChips";
import { seasonFor } from "./Field2D";

/** Field coordinates (x along the field, y to the left, z up) to three.js (y up). */
const toThree = (x: number, y: number, z: number) => new THREE.Vector3(x, z, -y);

function buildField(pane: Pane, theme: ReturnType<typeof readTheme>) {
  const season = seasonFor(pane);
  const f = season.field;
  const group = new THREE.Group();
  const carpet = new THREE.Mesh(new THREE.PlaneGeometry(f.length, f.width), new THREE.MeshStandardMaterial({ color: theme.canvas, roughness: 0.95 }));
  carpet.rotation.x = -Math.PI / 2;
  carpet.position.set(f.length / 2, 0, -f.width / 2);
  carpet.receiveShadow = true;
  group.add(carpet);
  const structure = new THREE.MeshStandardMaterial({ color: theme.faint, roughness: 0.6, metalness: 0.05, transparent: true, opacity: 0.9 });
  const blue = new THREE.MeshStandardMaterial({ color: theme.blue, transparent: true, opacity: 0.35 });
  const red = new THREE.MeshStandardMaterial({ color: theme.redAlliance, transparent: true, opacity: 0.35 });
  for (const d of f.decorations ?? []) {
    if ((d.kind === "polygon" || d.kind === "circle") && (d.style === "structure" || d.style === "blue" || d.style === "red")) {
      const shape = new THREE.Shape();
      if (d.kind === "circle") shape.absarc(d.center[0], d.center[1], d.radius, 0, Math.PI * 2, false);
      else d.points.forEach((p, i) => (i ? shape.lineTo(p[0], p[1]) : shape.moveTo(p[0], p[1])));
      const height = d.style === "structure" ? 0.55 : 0.02;
      const geo = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false });
      const mesh = new THREE.Mesh(geo, d.style === "blue" ? blue : d.style === "red" ? red : structure);
      mesh.rotation.x = -Math.PI / 2;
      mesh.castShadow = true;
      group.add(mesh);
    } else if (d.kind === "line" && /tape/i.test(d.style)) {
      const color = d.style === "blueTape" ? theme.blue : d.style === "redTape" ? theme.redAlliance : theme.border;
      const pts = d.points.map((p) => toThree(p[0], p[1], 0.005));
      group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color })));
    }
  }
  // Staged game pieces as one instanced mesh.
  const pieces = (f.decorations ?? []).filter((d) => d.kind === "circle" && (d.style === "fuel" || d.style === "algae"));
  if (pieces.length) {
    const mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshStandardMaterial({ color: pieces[0].style === "fuel" ? "#e3b341" : "#2bb5a0", roughness: 0.7 }), pieces.length);
    const m = new THREE.Matrix4();
    pieces.forEach((d, i) => {
      m.makeScale(d.radius, d.radius, d.radius).setPosition(toThree(d.center[0], d.center[1], d.radius));
      mesh.setMatrixAt(i, m);
    });
    mesh.castShadow = true;
    group.add(mesh);
  }
  // Walls.
  const wall = new THREE.MeshStandardMaterial({ color: theme.border, transparent: true, opacity: 0.35 });
  const wallH = 0.5;
  const walls: [number, number, number, number][] = [
    [f.length / 2, 0, f.length, 0.05],
    [f.length / 2, f.width, f.length, 0.05],
    [0, f.width / 2, 0.05, f.width],
    [f.length, f.width / 2, 0.05, f.width],
  ];
  for (const [x, y, lx, ly] of walls) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(lx, wallH, ly), wall);
    m.position.copy(toThree(x, y, wallH / 2));
    group.add(m);
  }
  return { group, season };
}

function robotMesh(color: string, size: number, ghost: boolean) {
  const g = new THREE.Group();
  const bumperH = 0.13;
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.5, transparent: ghost, opacity: ghost ? 0.35 : 1 });
  const frame = new THREE.MeshStandardMaterial({ color: "#3a3a44", roughness: 0.4, metalness: 0.4, transparent: ghost, opacity: ghost ? 0.3 : 1 });
  const bumper = new THREE.Mesh(new THREE.BoxGeometry(size, bumperH, size), mat);
  bumper.position.y = bumperH / 2 + 0.03;
  bumper.castShadow = true;
  g.add(bumper);
  const body = new THREE.Mesh(new THREE.BoxGeometry(size * 0.8, 0.35, size * 0.8), frame);
  body.position.y = 0.3;
  body.castShadow = true;
  g.add(body);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.2, 12), mat);
  nose.rotation.z = -Math.PI / 2;
  nose.position.set(size * 0.42, 0.52, 0);
  g.add(nose);
  return g;
}

function applyPose(obj: THREE.Object3D, p: Pose3) {
  obj.position.copy(toThree(p.x, p.y, p.z));
  // Field quaternion (w, x, y, z) about field axes, mapped into three's axes.
  const [w, x, y, z] = p.q;
  obj.quaternion.set(x, z, -y, w);
}

export default function Field3D({ pane }: { pane: Pane }) {
  const host = useRef<HTMLDivElement>(null);
  const paneRef = useRef(pane);
  paneRef.current = pane;
  useEffect(() => {
    const el = host.current!;
    const theme = readTheme(el);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.shadowMap.enabled = true;
    el.appendChild(renderer.domElement);
    renderer.domElement.setAttribute("aria-label", "3D field view");
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 200);
    const { group, season } = buildField(paneRef.current, theme);
    scene.add(group);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x666677, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(season.field.length / 2 - 4, 12, -season.field.width / 2 + 6);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -12, right: 12, top: 12, bottom: -12 });
    sun.target.position.set(season.field.length / 2, 0, -season.field.width / 2);
    scene.add(sun, sun.target);
    camera.position.set(season.field.length / 2, 11, 6);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(season.field.length / 2, 0, -season.field.width / 2);
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI / 2 - 0.05;
    controls.update();
    const objects = new Map<string, THREE.Object3D[]>();
    const lines = new Map<string, THREE.Line>();
    let frame = 0;
    const render = () => {
      frame = 0;
      const s = useStudio.getState();
      const p = paneRef.current;
      const seen = new Set<string>();
      let follow: Pose3 | undefined;
      if (s.log)
        for (const sig of p.signals) {
          if (sig.hidden) continue;
          const key = `${sig.id}:${sig.role ?? ""}`;
          seen.add(key);
          const poses = poses3(s.log.valueAt(sig.id, s.time));
          const role = sig.role ?? "robot";
          if (role === "trajectory") {
            let line = lines.get(key);
            if (!line) {
              line = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: sig.color ?? theme.accent }));
              lines.set(key, line);
              scene.add(line);
            }
            line.geometry.setFromPoints(poses.map((q) => toThree(q.x, q.y, q.z + 0.03)));
            continue;
          }
          let list = objects.get(key);
          if (!list) objects.set(key, (list = []));
          while (list.length < poses.length) {
            const obj =
              role === "robot" || role === "ghost"
                ? robotMesh(sig.color ?? theme.accent, Number(p.options?.robotSize ?? 0.9), role === "ghost")
                : new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.15, 0.15), new THREE.MeshStandardMaterial({ color: sig.color ?? theme.accent }));
            scene.add(obj);
            list.push(obj);
          }
          list.forEach((obj, i) => {
            obj.visible = i < poses.length;
            if (i < poses.length) applyPose(obj, poses[i]);
          });
          if (role === "robot" && poses[0] && !follow) follow = poses[0];
        }
      for (const [key, list] of objects)
        if (!seen.has(key)) {
          for (const o of list) scene.remove(o);
          objects.delete(key);
        }
      for (const [key, line] of lines)
        if (!seen.has(key)) {
          scene.remove(line);
          lines.delete(key);
        }
      if (follow && p.options?.camera === "follow") {
        const target = toThree(follow.x, follow.y, 0.3);
        camera.position.add(target.clone().sub(controls.target));
        controls.target.copy(target);
      }
      controls.update();
      renderer.render(scene, camera);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(render);
    };
    const resize = () => {
      const w = el.clientWidth,
        h = el.clientHeight;
      renderer.setSize(w, h, false);
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
      schedule();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    controls.addEventListener("change", schedule);
    const unsubscribe = useStudio.subscribe((s, prev) => {
      if (s.time !== prev.time || s.log !== prev.log || s.workspace !== prev.workspace) schedule();
    });
    resize();
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      unsubscribe();
      controls.dispose();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else mat?.dispose();
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [pane.options?.season]);
  return (
    <div className="st-graph">
      <SignalChips pane={pane} roles />
      <div className="st-graph-plot st-three" ref={host}>
        {!pane.signals.length && <div className="st-empty-hint">Drag Pose2d or Pose3d signals here</div>}
      </div>
    </div>
  );
}
