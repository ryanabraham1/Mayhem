/** MessagePack values (`msgpack` entries, e.g. AdvantageKit's) decoded to plain values, as AdvantageScope does with
 * @msgpack/msgpack: maps become objects (keys as text), binary becomes bytes, 64-bit integers become numbers and
 * the timestamp extension becomes seconds. Spec: https://github.com/msgpack/msgpack/blob/master/spec.md */

export type MsgpackValue = number | boolean | string | Uint8Array | null | MsgpackValue[] | { [key: string]: MsgpackValue };

const DECODER = new TextDecoder();

export function decodeMsgpack(bytes: Uint8Array): MsgpackValue {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const need = (n: number) => {
    if (at + n > bytes.length) throw new RangeError("msgpack: truncated value");
    const p = at;
    at += n;
    return p;
  };
  const text = (n: number) => {
    const p = need(n);
    return DECODER.decode(bytes.subarray(p, p + n));
  };
  const bin = (n: number) => {
    const p = need(n);
    return bytes.slice(p, p + n);
  };
  const ext = (n: number): MsgpackValue => {
    const type = view.getInt8(need(1));
    const p = need(n);
    if (type === -1) {
      // Timestamp: 32-bit seconds; 30-bit nanoseconds + 34-bit seconds; or 32-bit nanoseconds + 64-bit seconds.
      if (n === 4) return view.getUint32(p);
      if (n === 8) {
        const hi = view.getUint32(p),
          lo = view.getUint32(p + 4);
        return (hi & 3) * 2 ** 32 + lo + (hi >>> 2) / 1e9;
      }
      if (n === 12) return Number(view.getBigInt64(p + 4)) + view.getUint32(p) / 1e9;
    }
    return bytes.slice(p, p + n);
  };
  // Every element takes at least a byte: a count past the end is a corrupt value, not an allocation to try.
  const count = (n: number, per: number) => {
    if (n * per > bytes.length - at) throw new RangeError("msgpack: truncated value");
    return n;
  };
  const array = (n: number, depth: number) => Array.from({ length: count(n, 1) }, () => value(depth + 1));
  const map = (n: number, depth: number) => {
    count(n, 2);
    const out: { [key: string]: MsgpackValue } = {};
    for (let i = 0; i < n; i++) {
      const key = value(depth + 1);
      out[typeof key === "string" ? key : String(key)] = value(depth + 1);
    }
    return out;
  };
  const value = (depth: number): MsgpackValue => {
    if (depth > 256) throw new Error("msgpack: nesting too deep");
    const b = bytes[need(1)];
    if (b <= 0x7f) return b;
    if (b >= 0xe0) return b - 0x100;
    if (b >= 0xa0 && b <= 0xbf) return text(b & 0x1f);
    if (b >= 0x90 && b <= 0x9f) return array(b & 0x0f, depth);
    if (b >= 0x80 && b <= 0x8f) return map(b & 0x0f, depth);
    switch (b) {
      case 0xc0:
        return null;
      case 0xc2:
        return false;
      case 0xc3:
        return true;
      case 0xc4:
        return bin(view.getUint8(need(1)));
      case 0xc5:
        return bin(view.getUint16(need(2)));
      case 0xc6:
        return bin(view.getUint32(need(4)));
      case 0xc7:
        return ext(view.getUint8(need(1)));
      case 0xc8:
        return ext(view.getUint16(need(2)));
      case 0xc9:
        return ext(view.getUint32(need(4)));
      case 0xca:
        return view.getFloat32(need(4));
      case 0xcb:
        return view.getFloat64(need(8));
      case 0xcc:
        return view.getUint8(need(1));
      case 0xcd:
        return view.getUint16(need(2));
      case 0xce:
        return view.getUint32(need(4));
      case 0xcf:
        return Number(view.getBigUint64(need(8)));
      case 0xd0:
        return view.getInt8(need(1));
      case 0xd1:
        return view.getInt16(need(2));
      case 0xd2:
        return view.getInt32(need(4));
      case 0xd3:
        return Number(view.getBigInt64(need(8)));
      case 0xd4:
        return ext(1);
      case 0xd5:
        return ext(2);
      case 0xd6:
        return ext(4);
      case 0xd7:
        return ext(8);
      case 0xd8:
        return ext(16);
      case 0xd9:
        return text(view.getUint8(need(1)));
      case 0xda:
        return text(view.getUint16(need(2)));
      case 0xdb:
        return text(view.getUint32(need(4)));
      case 0xdc:
        return array(view.getUint16(need(2)), depth);
      case 0xdd:
        return array(view.getUint32(need(4)), depth);
      case 0xde:
        return map(view.getUint16(need(2)), depth);
      case 0xdf:
        return map(view.getUint32(need(4)), depth);
    }
    throw new Error(`msgpack: unknown byte 0x${b.toString(16)}`);
  };
  return value(0);
}
