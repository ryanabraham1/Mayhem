import { LiveLog, encodeValue } from "../src/studio/core/live.ts";

/**
 * A 20 s log for the analysis views: fields with units (from metadata, struct types and name suffixes), a
 * flywheel setpoint and measurement, WPILib persistent alerts, console text with ANSI colors, and the driver
 * station's enabled/autonomous flags.
 */
export function analysisLog(): Uint8Array {
  const log = new LiveLog("analysis.wpilog");
  const position = log.entry("/Arm/PositionDegrees", "double");
  const velocity = log.entry("/Drive/VelocityRadPerSec", "double");
  const voltage = log.entry("/Battery", "double", JSON.stringify({ unit: "volts" }));
  const speeds = log.entry("/Drive/Speeds", "struct:ChassisSpeeds");
  const setpoint = log.entry("/Shooter/Setpoint", "double");
  const measured = log.entry("/Shooter/Measured", "double");
  const state = log.entry("/Shooter/State", "string");
  const errors = log.entry("NT:/SmartDashboard/Alerts/errors", "string[]");
  const warnings = log.entry("NT:/SmartDashboard/Alerts/warnings", "string[]");
  const infos = log.entry("NT:/SmartDashboard/Alerts/infos", "string[]");
  const messages = log.entry("messages", "string");
  const enabled = log.entry("DS:enabled", "boolean");
  const auto = log.entry("DS:autonomous", "boolean");
  for (let i = 0; i <= 1000; i++) {
    const t = i * 20_000;
    const s = t / 1e6;
    // The arm moves at 9 degrees per second; the drive spins at 2 rad/s.
    log.append(position, t, encodeValue("double", 9 * s)!);
    log.append(velocity, t, encodeValue("double", 2)!);
    log.append(voltage, t, encodeValue("double", 12.5 - s * 0.02)!);
    log.append(speeds, t, encodeValue("double[]", [1.5, 0, 0.5])!);
    log.append(setpoint, t, encodeValue("double", s < 10 ? 30 : 60)!);
    log.append(measured, t, encodeValue("double", (s < 10 ? 30 : 60) - 2)!);
    if (i % 100 === 0) {
      log.append(state, t, encodeValue("string", ["Idle", "SpinUp", "Shoot"][(i / 100) % 3])!);
      log.append(enabled, t, encodeValue("boolean", s >= 1 && s < 19)!);
      log.append(auto, t, encodeValue("boolean", s >= 1 && s < 6)!);
      // An error from 4 s to 12 s; a warning from 6 s on; an info at the start.
      log.append(errors, t, encodeValue("string[]", s >= 4 && s < 12 ? ["Shooter motor disconnected"] : [])!);
      log.append(warnings, t, encodeValue("string[]", s >= 6 ? ["Battery low"] : [])!);
      log.append(infos, t, encodeValue("string[]", s < 3 ? ["Vision ready"] : [])!);
    }
    if (i % 200 === 0) log.append(messages, t, encodeValue("string", i === 400 ? "\u001b[1;31mERROR\u001b[0m Shooter stalled" : i === 600 ? "\u001b[33mWarning:\u001b[0m loop overrun" : `\u001b[32mOK\u001b[0m cycle ${i / 200}`)!);
  }
  return log.bytes();
}
