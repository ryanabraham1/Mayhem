#pragma once
// mayhem::sim AprilTag adapter (C++20, WPILib 2026 / 2027): field layouts and camera estimates as WPILib
// types. Separate from wpilib_sim.hpp because it needs WPILib's apriltag library
// (2027: fields).
//
//   auto layout = frc::AprilTagFieldLayout::LoadField(frc::AprilTagField::k2025ReefscapeWelded);
//   mayhem::sim::AprilTagCamera cam(params, mayhem::sim::ToAprilTags(layout));
//   for (const auto& f : cam.Update(now, swerve, &obstacles))
//     if (f.hasEstimate) estimator.AddVisionMeasurement(mayhem::sim::ToPose3d(f.robotPose).ToPose2d(),
//                                                       units::second_t{f.captureTime});
//
// WPILib 2027 replaced AprilTagFieldLayout with wpi::fields::Field, whose default origin is the field
// center. The simulated fields use the blue corner, so set that origin first:
//
//   auto layout = wpi::fields::GetField(wpi::fields::FieldId::FRC_2025_REEFSCAPE_WELDED);
//   layout.SetOrigin(wpi::fields::Field::OriginPosition::BLUE_ALLIANCE_WALL_RIGHT_SIDE);
#include "mayhem/sim/camera.hpp"
#include "mayhem/sim/wpilib_sim.hpp"

#if MAYHEM_WPILIB_2027
#include <wpi/fields/Field.hpp>
#include <wpi/math/geometry/Transform3d.hpp>
#else
#include <frc/apriltag/AprilTagFieldLayout.h>
#include <frc/geometry/Pose3d.h>
#include <frc/geometry/Quaternion.h>
#include <frc/geometry/Transform3d.h>
#endif

#include <vector>

namespace mayhem::wpilib {
#if MAYHEM_WPILIB_2027
using FieldLayout = ::wpi::fields::Field;
#else
using FieldLayout = ::frc::AprilTagFieldLayout;
#endif
}  // namespace mayhem::wpilib

namespace mayhem::sim {

inline wpilib::math::Pose3d ToPose3d(const RigidPose& p) {
  const auto& q = p.orientation;
  return {wpilib::units::meter_t{p.position[0]}, wpilib::units::meter_t{p.position[1]}, wpilib::units::meter_t{p.position[2]},
          wpilib::math::Rotation3d{wpilib::math::Quaternion{q.w, q.x, q.y, q.z}}};
}
inline RigidPose ToRigidPose(const wpilib::math::Pose3d& p) {
  const auto q = p.Rotation().GetQuaternion();
  return {{p.X().value(), p.Y().value(), p.Z().value()}, {q.W(), q.X(), q.Y(), q.Z()}};
}
/** A robot-to-camera Transform3d (as Orion and PhotonVision take it) as a RigidPose. */
inline RigidPose ToRigidPose(const wpilib::math::Transform3d& t) {
  const auto q = t.Rotation().GetQuaternion();
  return {{t.X().value(), t.Y().value(), t.Z().value()}, {q.W(), q.X(), q.Y(), q.Z()}};
}
/** The layout's tags, with its origin applied (GetTagPose). */
inline std::vector<AprilTag> ToAprilTags(const wpilib::FieldLayout& layout) {
  std::vector<AprilTag> out;
  for (const auto& t : layout.GetTags())
    if (const auto pose = layout.GetTagPose(t.ID)) out.push_back({t.ID, ToRigidPose(*pose)});
  return out;
}

}  // namespace mayhem::sim
