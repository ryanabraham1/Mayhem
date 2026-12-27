/** Logs in the formats new in 2027, built in code: a WPILib 2027 robot's (joysticks numbered from 0, POVs as direction
 * bits, Mechanism2d roots as one `position`), AdvantageKit 2027's joysticks, and the FIRST Driver Station's own log. */
import { encodeValue } from "../src/studio/core/live.ts";
import { WPILogWriter } from "../src/studio/core/logwriter.ts";
import { BOOL, INT32, MESSAGE, OPTIONAL, PB, REPEATED, STRING, UINT32, field, file, message } from "./decoderFixtures.ts";

const us = (seconds: number) => Math.round(seconds * 1e6);
type Samples = [t: number, value: number | boolean | string | number[] | boolean[] | string[]][];

function add(w: WPILogWriter, name: string, type: string, samples: Samples, metadata = "") {
  const e = w.entry(name, type, metadata);
  for (const [t, v] of samples) w.bytes(e, us(t), encodeValue(type, v)!, false);
}

/** An Xbox-style pad as WPILib 2027 logs it: A held from 1 s, D-pad up and right from 2 s, the right stick pushed. */
export function wpilib2027Log(): ArrayBuffer {
  const w = new WPILogWriter("wpilib 2027", 1 << 16);
  add(w, "DS:opMode", "string", [[0, "Teleop"]]);
  add(w, "DS:enabled", "boolean", [[0, false], [1, true], [8, false]]);
  const buttons = (...on: number[]) => Array.from({ length: 21 }, (_, i) => on.includes(i));
  add(w, "DS:joystick0/buttons", "boolean[]", [[0, buttons()], [1, buttons(0)], [2, buttons(0, 11, 14)]]);
  add(w, "DS:joystick0/axes", "float[]", [[0, [0, 0, 0, 0, 0, 0]], [2, [0, 0, 0.5, -0.25, 0, 1]]]);
  add(w, "DS:joystick0/povs", "int64[]", [[0, [0]], [2, [3]]]);
  const arm = "/Telemetry/Arm";
  add(w, `${arm}/dims`, "double[]", [[0, [3, 2]]]);
  add(w, `${arm}/backgroundColor`, "string", [[0, "#000020"]]);
  add(w, `${arm}/pivot/position`, "double[]", [[0, [1.5, 0.25]], [5, [1, 0.5]]]);
  add(w, `${arm}/pivot/arm/length`, "double", [[0, 1]]);
  add(w, `${arm}/pivot/arm/angle`, "double", [[0, 90], [5, 45]]);
  add(w, `${arm}/pivot/arm/color`, "string", [[0, "#ff8800"]]);
  add(w, `${arm}/pivot/arm/weight`, "double", [[0, 8]]);
  add(w, "/Telemetry/Metadata/GitSHA", "string", [[0, "abc1234"]]);
  add(w, "/Battery", "double", Array.from({ length: 101 }, (_, i) => [i / 10, 12.5 - i / 100] as [number, number]));
  return w.finish();
}

/** A PlayStation-style pad as AdvantageKit 2027 logs it, with one finger on its touchpad. */
export function akit2027Log(): ArrayBuffer {
  const w = new WPILogWriter("akit 2027", 1 << 16);
  const j = "/DriverStation/Joystick0";
  add(w, "/DriverStation/Enabled", "boolean", [[0, true]]);
  add(w, "/DriverStation/RobotMode", "string", [[0, "AUTONOMOUS"], [3, "TELEOPERATED"], [6, "UTILITY"]]);
  add(w, `${j}/ButtonsAvailable`, "int64", [[0, 0b100000000000000000111]]);
  add(w, `${j}/ButtonValues`, "int64", [[0, 0b010]]);
  add(w, `${j}/AxesAvailable`, "int64", [[0, 0b111111]]);
  add(w, `${j}/AxisValues`, "float[]", [[0, [0.5, 0, 0, 0, 0, 0]]]);
  add(w, `${j}/POVsAvailable`, "int64", [[0, 1]]);
  add(w, `${j}/POVValues`, "int64[]", [[0, [12]]]);
  add(w, `${j}/TouchpadCount`, "int64", [[0, 1]]);
  add(w, `${j}/Touchpad/0/FingerCount`, "int64", [[0, 1]]);
  add(w, `${j}/Touchpad/0/Finger/0/Down`, "boolean", [[0, true]]);
  add(w, `${j}/Touchpad/0/Finger/0/X`, "float", [[0, 0.25]]);
  add(w, `${j}/Touchpad/0/Finger/0/Y`, "float", [[0, 0.75]]);
  add(w, "/Battery", "double", [[0, 12], [9, 11]]);
  return w.finish();
}

const CONTROL = file("control.proto", "mrc.proto", [
  message("ProtobufFinger", [field("Down", 1, BOOL), field("X", 2, UINT32), field("Y", 3, UINT32)]),
  message("ProtobufTouchpad", [field("Fingers", 1, MESSAGE, REPEATED, ".mrc.proto.ProtobufFinger")]),
  message("ProtobufJoystick", [
    field("AvailableButtons", 1, UINT32),
    field("Buttons", 2, UINT32),
    field("AvailableAxes", 3, UINT32),
    field("Axes", 4, INT32, REPEATED),
    field("POVCount", 5, UINT32),
    field("POVs", 6, UINT32),
    field("Touchpads", 7, MESSAGE, REPEATED, ".mrc.proto.ProtobufTouchpad"),
  ]),
  message("ProtobufControlData", [field("ControlWord", 1, UINT32), field("Joysticks", 2, MESSAGE, REPEATED, ".mrc.proto.ProtobufJoystick")]),
]);
const CONSOLE = file("console.proto", "mrc.proto", [
  message("ProtobufConsoleLineTimestamp", [field("ConsoleLine", 1, STRING)]),
  message("ProtobufErrorInfo", [field("IsError", 1, BOOL), field("Details", 2, STRING), field("Location", 3, STRING), field("CallStack", 4, STRING)]),
  message("ProtobufErrorInfoTimestamp", [field("ErrorInfo", 1, MESSAGE, OPTIONAL, ".mrc.proto.ProtobufErrorInfo")]),
]);

/** The FIRST Driver Station's log: disabled, auto from 1 s, disabled at 4 s, teleop from 5 s to 9 s, with battery, CPU,
 * an alert raised twice, console output and one controller. */
export function driverStation2027Log(): ArrayBuffer {
  const w = new WPILogWriter("driver station 2027", 1 << 16);
  for (const [name, bytes] of [["control.proto", CONTROL], ["console.proto", CONSOLE]] as const) w.bytes(w.entry(`DS:/.schema/proto:${name}`, "proto:FileDescriptorProto"), 0, bytes, false);
  const word = (enabled: boolean, mode: number) => (enabled ? 1 : 0) | (mode << 1) | (1 << 4) | (1 << 5) | (4 << 8);
  const control = w.entry("DS:/Dscomm/Control/Robot/ControlData", "proto:mrc.proto.ProtobufControlData");
  const send = (t: number, enabled: boolean, mode: number, buttons = 0) => {
    const finger = new PB().bool(1, true).int(2, 32768).int(3, 16384);
    const joystick = new PB().int(1, 0b1111111).int(2, buttons).int(3, 0b111111);
    for (const axis of [16384, 0, 0, 0, 0, 32767]) joystick.int(4, axis);
    joystick.int(5, 1).int(6, 2).message(7, new PB().message(1, finger));
    w.bytes(control, us(t), new PB().int(1, word(enabled, mode)).message(2, joystick).done(), false);
  };
  send(0, false, 1);
  send(1, true, 1);
  send(4, false, 2);
  send(5, true, 2, 1);
  send(9, false, 2);
  const every = (f: (t: number) => number): Samples => Array.from({ length: 101 }, (_, i) => [i / 10, f(i / 10)] as [number, number]);
  add(w, "DS:/Dscomm/Status/Power/Battery", "float", every((t) => 12.6 - (t > 5 ? Math.sin(t) : 0)));
  add(w, "DS:/Dscomm/Status/Resources/CPU", "float", every((t) => 35 + 10 * Math.sin(t)));
  add(w, "DS:/Dscomm/Status/Timing/PacketTime", "float", every((t) => 2 + Math.cos(t)));
  add(w, "DS:/Dscomm/Status/Power/ChannelCurrents/0", "float", every((t) => (t > 5 ? 20 : 0)));
  add(w, "DS:/Dscomm/Status/DriverStation/RobotState/state", "string", [[0, "Disabled"], [1, "Autonomous"], [4, "Disabled"], [5, "Teleoperated"], [9, "Disabled"]]);
  const alert = "DS:/Dscomm/Alerts/Robot/0/brownout";
  add(w, `${alert}/active`, "int64", [[0, 0], [6, 1], [7, 0], [8, 1]]);
  add(w, `${alert}/text`, "string", [[6.05, "Battery voltage low"]]);
  add(w, "DS:/Dscomm/Alerts/Joysticks/1/missing/active", "int64", [[0, 1], [2, 0]]);
  add(w, "DS:/Dscomm/Alerts/Joysticks/1/missing/text", "string", [[0, "Joystick 1 is not connected"]]);
  w.bytes(w.entry("DS:/Dscomm/Console/ConsoleLine", "proto:mrc.proto.ProtobufConsoleLineTimestamp"), us(0.5), new PB().string(1, "Robot program starting").done(), false);
  const info = new PB().bool(1, true).string(2, "Loop overrun").string(3, "Robot.cpp:42");
  w.bytes(w.entry("DS:/Dscomm/Console/ErrorInfo", "proto:mrc.proto.ProtobufErrorInfoTimestamp"), us(6), new PB().message(1, info).done(), false);
  return w.finish();
}
