import { LiveLog, encodeValue } from "../src/studio/core/live.ts";

const us = (s: number) => Math.round(s * 1e6);

/**
 * A 30 s qualification match (2025 MNDU Q12) as AdvantageKit logs it: enabled 3–18 s (auto ends at 18 s, as
 * in tests/fixtures/match-video.webm) and 21–29 s; FMS match info and the clock; a pose, swerve module
 * states and chassis speeds; a camera's target corners (px) and split x/y arrays; real and replay metadata.
 */
export function studioMatchLog(): Buffer {
  const log = new LiveLog("q12.wpilog");
  const e = (name: string, type: string) => log.entry(name, type);
  const enabled = e("/DriverStation/Enabled", "boolean"),
    auto = e("/DriverStation/Autonomous", "boolean");
  const event = e("/DriverStation/EventName", "string"),
    type = e("/DriverStation/MatchType", "int64"),
    number = e("/DriverStation/MatchNumber", "int64");
  const clock = e("/SystemStats/EpochTimeMicros", "int64");
  const pose = e("/RealOutputs/Odometry/Robot", "struct:Pose2d");
  const states = e("/RealOutputs/SwerveStates/Measured", "struct:SwerveModuleState[]");
  const speeds = e("/RealOutputs/SwerveChassisSpeeds/Measured", "struct:ChassisSpeeds");
  const corners = e("/Vision/Camera0/Corners", "struct:Translation2d[]");
  const tx = e("/Vision/Camera0/TX", "double[]"),
    ty = e("/Vision/Camera0/TY", "double[]");
  const volts = e("/SystemStats/BatteryVoltage", "double");
  for (let i = 0; i <= 1500; i++) {
    const s = i / 50,
      t = us(s);
    if (i % 25 === 0) {
      log.append(enabled, t, encodeValue("boolean", (s >= 3 && s < 18) || (s >= 21 && s < 29))!);
      log.append(auto, t, encodeValue("boolean", s < 19)!);
      log.append(event, t, encodeValue("string", "MNDU")!);
      log.append(type, t, encodeValue("int64", 2)!);
      log.append(number, t, encodeValue("int64", 12)!);
      log.append(clock, t, encodeValue("int64", Date.UTC(2025, 2, 8, 15) * 1000 + s * 1e6)!);
    }
    const vx = 2.5 * Math.sin(s / 3),
      vy = 1.2 * Math.cos(s / 4),
      w = 1.5 * Math.sin(s / 2);
    log.append(pose, t, encodeValue("double[]", [3 + 2 * Math.sin(s / 5), 4 + Math.cos(s / 6), s * 0.3])!);
    const modules: number[] = [];
    for (let m = 0; m < 4; m++) modules.push(Math.hypot(vx, vy) + (m % 2 ? 0.4 : -0.4) * w, Math.atan2(vy, vx) + (m < 2 ? 0.2 : -0.2) * w);
    log.append(states, t, encodeValue("double[]", modules)!);
    log.append(speeds, t, encodeValue("double[]", [vx, vy, w])!);
    const cx = 480 + 200 * Math.sin(s / 2),
      cy = 360 + 120 * Math.cos(s / 3);
    log.append(corners, t, encodeValue("double[]", [cx - 60, cy - 40, cx + 60, cy - 40, cx + 60, cy + 40, cx - 60, cy + 40])!);
    log.append(tx, t, encodeValue("double[]", [cx - 250, cx - 220, cx - 190])!);
    log.append(ty, t, encodeValue("double[]", [cy + 200, cy + 230, cy + 200])!);
    log.append(volts, t, encodeValue("double", 12.4 - (s % 10) * 0.08)!);
  }
  const meta: [string, string, string][] = [
    ["GitSHA", "4f2a9c1", "4f2a9c1"],
    ["GitBranch", "main", "tuning-fix"],
    ["BuildDate", "2025-03-08 09:12:44", "2025-03-09 18:03:10"],
  ];
  for (const [k, real, replay] of meta) {
    log.append(e(`/RealMetadata/${k}`, "string"), 0, encodeValue("string", real)!);
    log.append(e(`/ReplayMetadata/${k}`, "string"), 0, encodeValue("string", replay)!);
  }
  log.append(e("/RealMetadata/RobotSerial", "string"), 0, encodeValue("string", "0326F1A9")!);
  return Buffer.from(log.bytes());
}
