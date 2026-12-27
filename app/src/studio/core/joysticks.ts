/** The driver's controllers as logs record them: WPILib and AdvantageKit up to 2026 (buttons from 1, POVs as angles),
 * and from 2027 WPILib, AdvantageKit and the FIRST Driver Station itself, which number inputs the way SDL does (buttons
 * from 0, POVs as a set of directions) and add touchpads. */
import { CONTROL_DATA, entryNamed } from "./dscomm.ts";
import type { LogData } from "./source.ts";

export interface TouchPoint {
  /** 0 to 1 across and down the touchpad. */
  x: number;
  y: number;
  down: boolean;
}

export interface JoystickState {
  /** How the inputs are numbered: "ni" (the driver station up to 2026) or "sdl" (2027). */
  mapping: "ni" | "sdl";
  /** The number of the first button: 1 up to 2026, 0 from 2027. */
  firstButton: 0 | 1;
  /** Undefined where the controller has no such button. */
  buttons: (boolean | undefined)[];
  axes: number[];
  /** Angles in degrees clockwise from up, -1 when released. */
  povs: number[];
  touchpads: TouchPoint[][];
}

export interface JoystickSource {
  kind: "wpilib" | "akit" | "akit2027" | "ds";
  mapping: JoystickState["mapping"];
  /** The names before each value's own. */
  base: string;
  /** The entry whose records say when the inputs changed. */
  times: string;
  port: number;
  name?: string;
}

/** Where a log keeps driver station joystick `port`, or null. */
export function joystickSource(log: LogData, port: number): JoystickSource | null {
  for (const folder of ["/DriverStation", "/AdvantageKit/DriverStation", "NT:/AdvantageKit/DriverStation"]) {
    const e = entryNamed(log, `${folder}/Joystick${port}/AxisValues`) ?? entryNamed(log, `${folder}/Joystick${port}/ButtonValues`);
    if (!e) continue;
    const base = e.key.slice(0, e.key.lastIndexOf("/") + 1);
    const sdl = !!log.entry(`${base}ButtonsAvailable`);
    const name = log.entry(`${base}Name`)?.key;
    return { kind: sdl ? "akit2027" : "akit", mapping: sdl ? "sdl" : "ni", base, times: e.key, port, name };
  }
  const own = entryNamed(log, `DS:joystick${port}/axes`) ?? entryNamed(log, `DS:joystick${port}/buttons`);
  if (own) {
    const base = own.key.slice(0, own.key.lastIndexOf("/") + 1);
    // WPILib 2027 logs the operator mode beside the joysticks; earlier years have none.
    const sdl = !!log.entry(`${base.slice(0, -`joystick${port}/`.length)}opMode`);
    return { kind: "wpilib", mapping: sdl ? "sdl" : "ni", base, times: own.key, port };
  }
  const control = entryNamed(log, CONTROL_DATA);
  return control ? { kind: "ds", mapping: "sdl", base: `${control.key}#Joysticks/${port}`, times: control.key, port } : null;
}

/** The angle of a set of POV directions (1 up, 2 right, 4 down, 8 left), or -1 for none. */
export function povAngle(bits: number): number {
  const x = (bits & 2 ? 1 : 0) - (bits & 8 ? 1 : 0),
    y = (bits & 1 ? 1 : 0) - (bits & 4 ? 1 : 0);
  return x || y ? (Math.round((Math.atan2(x, y) * 180) / Math.PI) + 360) % 360 : -1;
}

const numbers = (v: unknown): number[] => (Array.isArray(v) ? v.map(Number) : []);
const number = (v: unknown): number => (typeof v === "number" || typeof v === "bigint" ? Number(v) : 0);
/** A 64-bit set of buttons, as one number or as its two halves. */
function bitset(v: unknown): bigint {
  if (typeof v === "number" || typeof v === "bigint") return BigInt.asUintN(64, BigInt(v));
  if (v && typeof v === "object") {
    const { high, low } = v as { high?: number; low?: number };
    return (BigInt(number(high) >>> 0) << 32n) | BigInt(number(low) >>> 0);
  }
  return 0n;
}
/** The values of `bits` that `available` has, by number. */
function available(bits: bigint, has: bigint): (boolean | undefined)[] {
  const n = has.toString(2).length;
  return has ? Array.from({ length: n }, (_, i) => ((has >> BigInt(i)) & 1n ? ((bits >> BigInt(i)) & 1n) === 1n : undefined)) : [];
}

export function joystickState(log: LogData, src: JoystickSource, time: number): JoystickState {
  const at = (name: string): unknown => log.valueAt(src.base + name, time);
  const base = { mapping: src.mapping, firstButton: src.mapping === "sdl" ? 0 : 1, touchpads: [] } as Pick<JoystickState, "mapping" | "firstButton" | "touchpads">;
  switch (src.kind) {
    case "wpilib": {
      const buttons = at("buttons");
      const povs = numbers(at("povs"));
      return { ...base, buttons: Array.isArray(buttons) ? buttons.map(Boolean) : [], axes: numbers(at("axes")), povs: src.mapping === "sdl" ? povs.map(povAngle) : povs };
    }
    case "akit": {
      const raw = at("ButtonValues");
      const count = at("ButtonCount");
      const n = typeof count === "number" ? count : 12;
      return { ...base, buttons: raw === undefined ? [] : available(bitset(raw), (1n << BigInt(n)) - 1n), axes: numbers(at("AxisValues")), povs: numbers(at("POVs")) };
    }
    case "akit2027": {
      const axes = number(at("AxesAvailable")),
        povs = number(at("POVsAvailable"));
      const touchpads = Array.from({ length: Math.min(2, number(at("TouchpadCount"))) }, (_, t) =>
        Array.from({ length: Math.min(2, number(at(`Touchpad/${t}/FingerCount`))) }, (_, f) => {
          const finger = `Touchpad/${t}/Finger/${f}/`;
          return { x: number(at(`${finger}X`)), y: number(at(`${finger}Y`)), down: at(`${finger}Down`) === true };
        }),
      );
      return {
        ...base,
        touchpads,
        buttons: available(bitset(at("ButtonValues")), bitset(at("ButtonsAvailable"))),
        axes: numbers(at("AxisValues")).map((v, i) => ((axes >> i) & 1 ? v : 0)),
        povs: numbers(at("POVValues")).flatMap((v, i) => ((povs >> i) & 1 ? [povAngle(v)] : [])),
      };
    }
    case "ds": {
      const j = (log.valueAt(src.base, time) ?? {}) as Record<string, unknown>;
      const has = number(j.AvailableAxes),
        povs = number(j.POVs);
      const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []).slice(0, 2);
      return {
        ...base,
        touchpads: list(j.Touchpads).map((pad) => list(pad.Fingers).map((f) => ({ x: number(f.X) / 65535, y: number(f.Y) / 65535, down: f.Down === true }))),
        buttons: available(bitset(j.Buttons), bitset(j.AvailableButtons)),
        axes: numbers(j.Axes).map((v, i) => ((has >> i) & 1 ? v / 32768 : 0)),
        povs: Array.from({ length: Math.min(8, number(j.POVCount)) }, (_, i) => povAngle((povs >>> (4 * i)) & 15)),
      };
    }
  }
}
