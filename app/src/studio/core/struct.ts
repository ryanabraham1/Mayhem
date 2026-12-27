/** WPILib struct schemas (`double x;Rotation2d rotation;enum {a=1} int8 mode;uint8 flag:1`) compiled into
 * layouts that decode a payload into a plain object, or read one numeric leaf for graphing.
 * Spec: allwpilib wpiutil/doc/struct.adoc. */

export type StructValue = number | boolean | string | StructObject | StructValue[];
export interface StructObject {
  [field: string]: StructValue;
}

type Read = (view: DataView, bytes: Uint8Array, base: number) => StructValue;
export interface Leaf {
  /** Path below the struct, `rotation/value`, `modules/2/angle`. */
  path: string;
  numeric: boolean;
  read: (view: DataView, bytes: Uint8Array, base: number) => number | boolean | string;
}
export interface StructLayout {
  name: string;
  size: number;
  read: Read;
  leaves: Leaf[];
}

const DECODER = new TextDecoder();
const PRIMITIVES: Record<string, { size: number; kind: "bool" | "char" | "int" | "uint" | "float" }> = {
  bool: { size: 1, kind: "bool" },
  char: { size: 1, kind: "char" },
  int8: { size: 1, kind: "int" },
  int16: { size: 2, kind: "int" },
  int32: { size: 4, kind: "int" },
  int64: { size: 8, kind: "int" },
  uint8: { size: 1, kind: "uint" },
  uint16: { size: 2, kind: "uint" },
  uint32: { size: 4, kind: "uint" },
  uint64: { size: 8, kind: "uint" },
  float: { size: 4, kind: "float" },
  float32: { size: 4, kind: "float" },
  double: { size: 8, kind: "float" },
  float64: { size: 8, kind: "float" },
};

function readInt(view: DataView, at: number, size: number, signed: boolean): number {
  switch (size) {
    case 1:
      return signed ? view.getInt8(at) : view.getUint8(at);
    case 2:
      return signed ? view.getInt16(at, true) : view.getUint16(at, true);
    case 4:
      return signed ? view.getInt32(at, true) : view.getUint32(at, true);
    default:
      return Number(signed ? view.getBigInt64(at, true) : view.getBigUint64(at, true));
  }
}

interface Field {
  name: string;
  size: number;
  read: Read;
  leaves: Leaf[];
}

/** Compiles every schema lazily; unknown or malformed structs give null. */
export function structCompiler(schemas: Record<string, string>) {
  const compiled = new Map<string, StructLayout | null>();
  const compile = (name: string, depth = 0): StructLayout | null => {
    if (compiled.has(name)) return compiled.get(name)!;
    const schema = schemas[name];
    if (schema === undefined || depth > 16) return null;
    compiled.set(name, null);
    const fields: Field[] = [];
    let offset = 0;
    let unit: { at: number; size: number; used: number } | undefined;
    for (const raw of schema.split(";")) {
      const declaration = raw.trim();
      if (!declaration) continue;
      const m = /^(?:(?:enum\s*)?\{([^}]*)\}\s*)?([A-Za-z_]\w*)\s+([A-Za-z_]\w*)\s*(?:\[\s*(\d+)\s*\])?\s*(?::\s*(\d+))?$/.exec(declaration);
      if (!m) return null;
      const [, enumText, type, fieldName, countText, bitsText] = m;
      const names = new Map<number, string>();
      for (const pair of (enumText ?? "").split(",")) {
        const e = /^\s*([A-Za-z_]\w*)\s*=\s*(-?\d+)\s*$/.exec(pair);
        if (e) names.set(Number(e[2]), e[1]);
      }
      const label = (n: number): number | string => (names.size ? (names.get(n) ?? n) : n);
      const prim = PRIMITIVES[type];
      if (bitsText !== undefined && prim && prim.kind !== "float" && prim.kind !== "char") {
        const bits = Number(bitsText);
        // A bool goes into the unit before it if there is room, else starts a uint8.
        const size = prim.kind !== "bool" ? prim.size : unit && unit.used < unit.size * 8 ? unit.size : 1;
        if (!unit || unit.size !== size || unit.used + bits > size * 8) {
          unit = { at: offset, size, used: 0 };
          offset += size;
        }
        const at = unit.at,
          shift = unit.used,
          signed = prim.kind === "int";
        unit.used += bits;
        const read = (view: DataView, _b: Uint8Array, base: number) => {
          const word = size === 8 ? view.getBigUint64(base + at, true) : BigInt(readInt(view, base + at, size, false));
          const one = BigInt(1);
          let value = (word >> BigInt(shift)) & ((one << BigInt(bits)) - one);
          if (signed && bits > 1 && value >> BigInt(bits - 1)) value -= one << BigInt(bits);
          return prim.kind === "bool" ? value !== BigInt(0) : label(Number(value));
        };
        fields.push({ name: fieldName, size: 0, read, leaves: [{ path: fieldName, numeric: !names.size, read: read as Leaf["read"] }] });
        continue;
      }
      unit = undefined;
      const count = countText === undefined ? undefined : Number(countText);
      if (prim?.kind === "char") {
        const at = offset,
          length = count ?? 1;
        const read = (_v: DataView, bytes: Uint8Array, base: number) => {
          const text = bytes.subarray(base + at, base + at + length);
          const zero = text.indexOf(0);
          return DECODER.decode(zero < 0 ? text : text.subarray(0, zero));
        };
        fields.push({ name: fieldName, size: length, read, leaves: [{ path: fieldName, numeric: false, read }] });
        offset += length;
        continue;
      }
      const nested = prim ? undefined : compile(type, depth + 1);
      if (!prim && !nested) return null;
      const size = prim ? prim.size : nested!.size;
      const one = (at: number): { read: Read; leaves: Leaf[] } => {
        if (nested)
          return {
            read: (view, bytes, base) => nested.read(view, bytes, base + at),
            leaves: nested.leaves.map((l) => ({ path: l.path, numeric: l.numeric, read: (view, bytes, base) => l.read(view, bytes, base + at) })),
          };
        if (prim!.kind === "bool") {
          const read = (_v: DataView, bytes: Uint8Array, base: number) => bytes[base + at] !== 0;
          return { read, leaves: [{ path: "", numeric: true, read }] };
        }
        if (prim!.kind === "float") {
          const read = (view: DataView, _b: Uint8Array, base: number) => (size === 8 ? view.getFloat64(base + at, true) : view.getFloat32(base + at, true));
          return { read, leaves: [{ path: "", numeric: true, read }] };
        }
        const signed = prim!.kind === "int";
        const read = (view: DataView, _b: Uint8Array, base: number) => label(readInt(view, base + at, size, signed));
        return { read, leaves: [{ path: "", numeric: !names.size, read }] };
      };
      const join = (prefix: string, path: string) => (path ? `${prefix}/${path}` : prefix);
      if (count === undefined) {
        const f = one(offset);
        fields.push({ name: fieldName, size, read: f.read, leaves: f.leaves.map((l) => ({ ...l, path: join(fieldName, l.path) })) });
      } else {
        const parts = Array.from({ length: count }, (_, i) => one(offset + i * size));
        fields.push({
          name: fieldName,
          size: size * count,
          read: (view, bytes, base) => parts.map((p) => p.read(view, bytes, base)),
          leaves: parts.flatMap((p, i) => p.leaves.map((l) => ({ ...l, path: join(`${fieldName}/${i}`, l.path) }))),
        });
      }
      offset += size * (count ?? 1);
    }
    const layout: StructLayout = {
      name,
      size: offset,
      read: (view, bytes, base) => {
        const out: StructObject = {};
        for (const f of fields) out[f.name] = f.read(view, bytes, base);
        return out;
      },
      leaves: fields.flatMap((f) => f.leaves),
    };
    compiled.set(name, layout);
    return layout;
  };
  return compile;
}

/** Built-in layouts for the common geometry types, used when a log has no schema for them. */
export const BUILTIN_SCHEMAS: Record<string, string> = {
  Rotation2d: "double value",
  Translation2d: "double x;double y",
  Pose2d: "Translation2d translation;Rotation2d rotation",
  Transform2d: "Translation2d translation;Rotation2d rotation",
  Twist2d: "double dx;double dy;double dtheta",
  ChassisSpeeds: "double vx;double vy;double omega",
  ChassisVelocities: "double vx;double vy;double omega",
  SwerveModuleVelocity: "double velocity;Rotation2d angle",
  SwerveModuleState: "double speed;Rotation2d angle",
  SwerveModulePosition: "double distance;Rotation2d angle",
  Translation3d: "double x;double y;double z",
  Quaternion: "double w;double x;double y;double z",
  Rotation3d: "Quaternion q",
  Pose3d: "Translation3d translation;Rotation3d rotation",
  Transform3d: "Translation3d translation;Rotation3d rotation",
  // WPILib 2027's enabled state and mode (DS:controlWord, /DriverStation/ControlWord).
  ControlWord: "uint64 opModeHash:56;enum{unknown=0,autonomous=1,teleoperated=2,utility=3} uint64 robotMode:2;bool enabled:1;bool eStop:1;bool fmsAttached:1;bool dsAttached:1",
};
