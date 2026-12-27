#pragma once
// Field coordinate frames (framework-free C++17).
//
// WPILib 2026 and earlier put (0, 0) at the blue alliance wall's corner with +X toward red. WPILib
// 2027 puts it at the field center with +X toward BLUE: the same field turned half a turn. Mayhem's
// 2025 and 2026 autos and simulated fields use the blue corner. On a robot that keeps its pose in the
// 2027 frame, convert at the edges:
//
//   constexpr mayhem::FieldFrame field{16.541, 8.0692};
//   mayhem::PoseDriver driver{[&] { return field.SwapPose(RobotPoseCentered()); },
//                             [&] { return field.SwapVelocity(FieldVelocityCentered()); },
//                             [&](mayhem::Velocity v) { Drive(field.SwapVelocity(v)); }, ...};
//
// A half turn undoes itself, so each function converts either way. For an auto drawn in the centered
// frame, pass fieldLength = fieldWidth = 0 to AllianceRoutine: Flip is then (x, y) to (-x, -y).
#include "mayhem/pose_controller.hpp"
#include <cmath>

namespace mayhem {
struct FieldFrame {
  double length;  // along X, meters
  double width;   // along Y, meters

  /** A pose in the blue-corner frame to the centered frame, or back. */
  Pose SwapPose(Pose p) const {
    constexpr double kPi = 3.14159265358979323846;
    p.x = length / 2 - p.x;
    p.y = width / 2 - p.y;
    p.heading = std::remainder(p.heading + kPi, 2 * kPi);
    return p;
  }
  /** A field-relative velocity in either frame to the other (rotation is the same in both). */
  static Velocity SwapVelocity(Velocity v) {
    v.vx = -v.vx;
    v.vy = -v.vy;
    return v;
  }
};
}  // namespace mayhem
