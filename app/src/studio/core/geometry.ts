/** Reads robot geometry out of logged values, whatever way it was logged: WPILib structs (Pose2d, Pose3d,
 * Translation2d, SwerveModuleState and their arrays) or the legacy number arrays ([x, y, rot] per pose,
 * [angle, speed] per module) that older AdvantageKit and dashboards use. */

export interface Pose2 {
  x: number;
  y: number;
  /** Radians. */
  rot: number;
}
export interface Pose3 {
  x: number;
  y: number;
  z: number;
  /** Quaternion w, x, y, z. */
  q: [number, number, number, number];
}
export interface ModuleState {
  /** Meters per second; 0 for a module position. */
  speed: number;
  /** Radians. */
  angle: number;
  /** A SwerveModulePosition: its distance is not a speed, so only the module's angle is drawn. */
  angleOnly?: boolean;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

function rotation2(v: unknown): number | undefined {
  if (!isObj(v)) return num(v);
  return num(v.value) ?? num(v.radians);
}

function quaternion(v: unknown): [number, number, number, number] | undefined {
  if (!isObj(v)) return undefined;
  const q = isObj(v.q) ? v.q : v;
  const w = num(q.w),
    x = num(q.x),
    y = num(q.y),
    z = num(q.z);
  return w === undefined || x === undefined || y === undefined || z === undefined ? undefined : [w, x, y, z];
}

export function yawOf(q: [number, number, number, number]) {
  const [w, x, y, z] = q;
  return Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
}

function pose2Of(v: unknown): Pose2 | undefined {
  if (!isObj(v)) return undefined;
  if (isObj(v.translation)) {
    const t = v.translation;
    const x = num(t.x),
      y = num(t.y);
    if (x === undefined || y === undefined) return undefined;
    const r = rotation2(v.rotation);
    if (r !== undefined) return { x, y, rot: r };
    const q = quaternion(v.rotation);
    return { x, y, rot: q ? yawOf(q) : 0 };
  }
  const x = num(v.x),
    y = num(v.y);
  if (x === undefined || y === undefined) return undefined;
  return { x, y, rot: rotation2(v.rotation) ?? num(v.heading) ?? 0 };
}

/** A WPILib Trajectory (its protobuf or struct form): the poses of its states. */
const trajectoryPoses = (v: unknown): unknown[] | undefined => (isObj(v) && Array.isArray(v.states) ? v.states.map((s) => (isObj(s) ? s.pose : undefined)) : undefined);

/** Every 2D pose in a value: one pose, an array of poses, a Trajectory's states, or a number array of
 * [x, y, rot] triples. */
export function poses2(value: unknown, type = ""): Pose2[] {
  if (value === undefined || value === null) return [];
  const states = trajectoryPoses(value);
  if (states) return poses2(states);
  if (Array.isArray(value)) {
    if (value.length && typeof value[0] === "number") {
      const out: Pose2[] = [];
      const deg = /deg/i.test(type);
      // [x, y] pairs for Translation2d-style arrays, [x, y, rot] otherwise.
      const stride = value.length % 3 === 0 ? 3 : 2;
      for (let i = 0; i + stride <= value.length; i += stride)
        out.push({ x: value[i] as number, y: value[i + 1] as number, rot: stride === 3 ? (value[i + 2] as number) * (deg ? Math.PI / 180 : 1) : 0 });
      return out;
    }
    return value.flatMap((v) => (pose2Of(v) ? [pose2Of(v)!] : []));
  }
  const p = pose2Of(value);
  return p ? [p] : [];
}

/** Every 3D pose in a value. 2D poses are lifted to the floor. */
export function poses3(value: unknown): Pose3[] {
  const states = trajectoryPoses(value);
  if (states) return poses3(states);
  const one = (v: unknown): Pose3 | undefined => {
    if (!isObj(v)) return undefined;
    const t = isObj(v.translation) ? v.translation : v;
    const x = num(t.x),
      y = num(t.y);
    if (x === undefined || y === undefined) return undefined;
    const z = num(t.z) ?? 0;
    const q = quaternion(v.rotation);
    if (q) return { x, y, z, q };
    // Choreo's SwerveSample/DifferentialSample carry their yaw as `heading` (radians), not a rotation.
    const yaw = rotation2(v.rotation) ?? num(v.heading) ?? 0;
    return { x, y, z, q: [Math.cos(yaw / 2), 0, 0, Math.sin(yaw / 2)] };
  };
  if (Array.isArray(value)) {
    if (value.length && typeof value[0] === "number") {
      const nums = value as number[];
      if (nums.length % 7 === 0) {
        const out: Pose3[] = [];
        for (let i = 0; i < nums.length; i += 7) out.push({ x: nums[i], y: nums[i + 1], z: nums[i + 2], q: [nums[i + 3], nums[i + 4], nums[i + 5], nums[i + 6]] });
        return out;
      }
      return poses2(value).map((p) => ({ x: p.x, y: p.y, z: 0, q: [Math.cos(p.rot / 2), 0, 0, Math.sin(p.rot / 2)] }));
    }
    return value.flatMap((v) => (one(v) ? [one(v)!] : []));
  }
  const p = one(value);
  return p ? [p] : [];
}

/** Swerve module states: SwerveModuleState (or SwerveModuleVelocity) structs, or [angle, speed] number pairs
 * (degrees when the signal name says so). SwerveModulePosition structs give their angles only (`angleOnly`):
 * a distance driven is not a speed. */
export function moduleStates(value: unknown, name = ""): ModuleState[] {
  if (!Array.isArray(value)) return [];
  if (value.length && typeof value[0] === "number") {
    const out: ModuleState[] = [];
    const deg = /deg/i.test(name);
    for (let i = 0; i + 1 < value.length; i += 2) out.push({ angle: (value[i] as number) * (deg ? Math.PI / 180 : 1), speed: value[i + 1] as number });
    return out;
  }
  return value.flatMap((v) => {
    if (!isObj(v)) return [];
    // SwerveModuleState (speed), 2027's SwerveModuleVelocity (velocity), SwerveModulePosition (distance).
    const speed = num(v.speed) ?? num(v.velocity);
    const angle = rotation2(v.angle);
    if (angle === undefined) return [];
    if (speed !== undefined) return [{ speed, angle }];
    return num(v.distance) === undefined ? [] : [{ speed: 0, angle, angleOnly: true }];
  });
}

/** Chassis speeds from a ChassisSpeeds struct or [vx, vy, omega]. */
export function chassisSpeeds(value: unknown): { vx: number; vy: number; omega: number } | undefined {
  if (Array.isArray(value) && value.length >= 3 && typeof value[0] === "number") return { vx: value[0] as number, vy: value[1] as number, omega: value[2] as number };
  if (isObj(value)) {
    const vx = num(value.vx),
      vy = num(value.vy),
      omega = num(value.omega);
    if (vx !== undefined && vy !== undefined && omega !== undefined) return { vx, vy, omega };
  }
  return undefined;
}
