/** PhotonVision's packed structs (`photonstruct:<type>` entries), a port of AdvantageScope's PhotonStructDecoder
 * (src/shared/log/PhotonStructDecoder.ts). Like WPILib structs but with variable-length arrays (`Type[?] name`,
 * a uint8 count before the elements) and optional fields (`optional Type name`, a bool before the value), and
 * without enums or bit fields. Schemas come from `/.schema/photonstruct:<type>` entries; nested WPILib types
 * (Transform3d, …) use the log's struct schemas.
 * Spec: https://github.com/PhotonVision/photonvision/blob/main/photon-serde/README.md */

export type PhotonValue = number | boolean | string | null | PhotonValue[] | { [field: string]: PhotonValue };

interface Member {
  name: string;
  type: string;
  vla: boolean;
  optional: boolean;
}

const PRIMITIVE_SIZE: Record<string, number> = {
  bool: 1,
  char: 1,
  int8: 1,
  int16: 2,
  int32: 4,
  int64: 8,
  uint8: 1,
  uint16: 2,
  uint32: 4,
  uint64: 8,
  float: 4,
  float32: 4,
  double: 8,
  float64: 8,
};
const DECODER = new TextDecoder();

export class PhotonDecoder {
  private compiled = new Map<string, Member[] | null>();
  private schemas: Record<string, string>;
  private structs: Record<string, string>;

  /** `schemas`: photonstruct schema text by type name; `structs`: WPILib struct schema text by type name. */
  constructor(schemas: Record<string, string>, structs: Record<string, string>) {
    this.schemas = schemas;
    this.structs = structs;
  }

  has(type: string) {
    return !!this.compile(type);
  }

  private compile(name: string, depth = 0): Member[] | null {
    if (this.compiled.has(name)) return this.compiled.get(name)!;
    const text = this.schemas[name] ?? this.structs[name];
    if (text === undefined || depth > 16) return null;
    this.compiled.set(name, null);
    const members: Member[] = [];
    for (let decl of text.split(";").filter((s) => s.length > 0)) {
      decl = decl.trim();
      let optional = false;
      if (decl.startsWith("optional ")) {
        optional = true;
        decl = decl.slice("optional ".length);
      }
      const words = decl.split(" ").filter(Boolean);
      const type = words.shift() ?? "";
      if (!(type in PRIMITIVE_SIZE) && !this.compile(type, depth + 1)) return null;
      const rest = words.join("");
      let member = rest,
        vla = false;
      if (rest.includes("[")) {
        member = rest.slice(0, rest.indexOf("["));
        // Fixed-length arrays are not part of the format (AdvantageScope rejects them too).
        if (rest.slice(rest.indexOf("[") + 1, rest.indexOf("]")) !== "?") return null;
        vla = true;
      }
      if (optional && vla) return null;
      members.push({ name: member, type, vla, optional });
    }
    this.compiled.set(name, members);
    return members;
  }

  /** The value of `bytes` as `type`. Throws when there is no schema for it or the bytes run out. */
  decode(type: string, bytes: Uint8Array): { [field: string]: PhotonValue } {
    if (!this.compile(type)) throw new Error(`No photonstruct schema for ${type}.`);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return this.read(type, bytes, view, 0).value;
  }

  private read(type: string, bytes: Uint8Array, view: DataView, start: number): { value: { [field: string]: PhotonValue }; end: number } {
    const members = this.compile(type);
    if (!members) throw new Error(`No photonstruct schema for ${type}.`);
    const out: { [field: string]: PhotonValue } = {};
    let at = start;
    for (const m of members) {
      let present = true;
      let count: number | null = null;
      if (m.optional) {
        present = primitive("bool", bytes, view, at) as boolean;
        at += 1;
        out[m.name] = null;
      }
      if (m.vla) {
        count = primitive("int8", bytes, view, at) as number;
        at += 1;
      }
      if (!present) continue;
      const size = PRIMITIVE_SIZE[m.type];
      if (size !== undefined) {
        if (count !== null) {
          const items: PhotonValue[] = [];
          for (let i = 0; i < count; i++, at += size) items.push(primitive(m.type, bytes, view, at));
          out[m.name] = items;
          out[`${m.name}/length`] = count;
        } else {
          out[m.name] = primitive(m.type, bytes, view, at);
          at += size;
        }
      } else if (count !== null) {
        const items: PhotonValue[] = [];
        for (let i = 0; i < count; i++) {
          const child = this.read(m.type, bytes, view, at);
          items.push(child.value);
          at = child.end;
        }
        out[m.name] = items;
        out[`${m.name}/length`] = count;
      } else {
        const child = this.read(m.type, bytes, view, at);
        out[m.name] = child.value;
        at = child.end;
      }
    }
    return { value: out, end: at };
  }
}

function primitive(type: string, bytes: Uint8Array, view: DataView, at: number): number | boolean | string {
  if (at + PRIMITIVE_SIZE[type] > bytes.length) throw new RangeError("photonstruct: value runs past the end");
  switch (type) {
    case "bool":
      return view.getUint8(at) > 0;
    case "char":
      // As AdvantageScope reads it: the rest of the value as text.
      return DECODER.decode(bytes.subarray(at));
    case "int8":
      return view.getInt8(at);
    case "int16":
      return view.getInt16(at, true);
    case "int32":
      return view.getInt32(at, true);
    case "int64":
      return Number(view.getBigInt64(at, true));
    case "uint8":
      return view.getUint8(at);
    case "uint16":
      return view.getUint16(at, true);
    case "uint32":
      return view.getUint32(at, true);
    case "uint64":
      return Number(view.getBigUint64(at, true));
    case "float":
    case "float32":
      return view.getFloat32(at, true);
    default:
      return view.getFloat64(at, true);
  }
}
