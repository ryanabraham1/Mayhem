import { LiveLog, encodeValue } from "../src/studio/core/live.ts";

const FORMULA = (extra: Record<string, unknown> = {}) => JSON.stringify({ source: "DogLog", "doglog.formula": 1, ...extra });

/**
 * A 30 s log as a DogLog robot writes one: entries under /Robot with unit metadata, computed entries logged as
 * formula strings (a number, a condition, a pose, and one with a typo), and faults raised as WPILib alerts.
 */
export function doglogLog(): Uint8Array {
  const log = new LiveLog("doglog.wpilog");
  const setpoint = log.entry("/Robot/Shooter/Setpoint", "double", JSON.stringify({ unit: "rpm" }));
  const measured = log.entry("/Robot/Shooter/Measured", "double", JSON.stringify({ unit: "rpm" }));
  const state = log.entry("/Robot/Shooter/State", "string");
  const x = log.entry("/Robot/Drive/X", "double", JSON.stringify({ unit: "meters" }));
  const y = log.entry("/Robot/Drive/Y", "double", JSON.stringify({ unit: "meters" }));
  const heading = log.entry("/Robot/Drive/HeadingDegrees", "double");
  const battery = log.entry("/Robot/Battery", "double", JSON.stringify({ unit: "volts" }));
  const error = log.entry("/Robot/Shooter/Error", "string", FORMULA());
  const ready = log.entry("/Robot/Shooter/AtSpeed", "string", FORMULA());
  const pose = log.entry("/Robot/Drive/Pose", "string", FORMULA());
  const typo = log.entry("/Robot/Shooter/ErrorPct", "string", FORMULA());
  const errors = log.entry("NT:/SmartDashboard/Alerts/errors", "string[]");
  const warnings = log.entry("NT:/SmartDashboard/Alerts/warnings", "string[]");
  const infos = log.entry("NT:/SmartDashboard/Alerts/infos", "string[]");
  const enabled = log.entry("DS:enabled", "boolean");
  log.append(error, 0, encodeValue("string", "abs(Shooter.Setpoint - Shooter.Measured)")!);
  log.append(ready, 0, encodeValue("string", "abs(Shooter.Setpoint - Shooter.Measured) < 50[rpm]")!);
  log.append(pose, 0, encodeValue("string", "Pose2d(Drive.X, Drive.Y, Drive.HeadingDegrees)")!);
  log.append(typo, 0, encodeValue("string", "Shooter.Error / Shooter.Setpoint *")!);
  for (let i = 0; i <= 1500; i++) {
    const t = i * 20_000;
    const s = t / 1e6;
    // The shooter spins up from 0 to 3000 rpm over the first 10 s, then holds.
    const target = s < 2 ? 0 : 3000;
    log.append(setpoint, t, encodeValue("double", target)!);
    log.append(measured, t, encodeValue("double", s < 2 ? 0 : Math.min(3000, (s - 2) * 375))!);
    log.append(x, t, encodeValue("double", 1 + s * 0.4)!);
    log.append(y, t, encodeValue("double", 4)!);
    log.append(heading, t, encodeValue("double", s * 6)!);
    log.append(battery, t, encodeValue("double", 12.6 - s * 0.03)!);
    if (i % 50 === 0) {
      log.append(state, t, encodeValue("string", s < 2 ? "Idle" : s < 10 ? "SpinUp" : "Ready")!);
      log.append(enabled, t, encodeValue("boolean", s >= 1 && s < 28)!);
      // Faults: a disconnected motor from 5 s to 9 s, low battery from 20 s on, vision ready at the start.
      log.append(errors, t, encodeValue("string[]", s >= 5 && s < 9 ? ["Shooter motor disconnected"] : [])!);
      log.append(warnings, t, encodeValue("string[]", s >= 20 ? ["Battery low"] : [])!);
      log.append(infos, t, encodeValue("string[]", s >= 1 && s < 3 ? ["Vision ready"] : [])!);
    }
  }
  return log.bytes();
}
