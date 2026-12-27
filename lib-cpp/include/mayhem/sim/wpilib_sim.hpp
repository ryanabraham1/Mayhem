#pragma once
// mayhem::sim WPILib adapter (C++20, WPILib 2026 / 2027). The only sim header besides phoenix6.hpp that
// includes WPILib: geometry conversions for logging/AdvantageScope and a stepped-time helper.
//
//   mayhem::sim::SteppedTime time;          // pauses the HAL clock (frc::sim::PauseTiming)
//   for (...) { robot loop; time.Step(20_ms); }
//
// SteppedTime advances the WPILib/HAL clock by exactly the step, so a 20 s autonomous runs as
// fast as the CPU allows. Run the physics (1 ms sub-steps) between StepTiming calls.
#include "mayhem/sim/cylinder_pieces.hpp"
#include "mayhem/sim/game_pieces.hpp"
#include "mayhem/sim/swerve.hpp"

#include "mayhem/wpilib_version.hpp"
#if MAYHEM_WPILIB_2027
#include <wpi/math/geometry/Pose2d.hpp>
#include <wpi/math/geometry/Pose3d.hpp>
#include <wpi/math/geometry/Quaternion.hpp>
#include <wpi/math/geometry/Translation3d.hpp>
#include <wpi/simulation/SimHooks.hpp>
#include <wpi/units/time.hpp>
#else
#include <frc/geometry/Pose2d.h>
#include <frc/geometry/Pose3d.h>
#include <frc/geometry/Quaternion.h>
#include <frc/geometry/Translation3d.h>
#include <frc/simulation/SimHooks.h>
#include <units/time.h>
#endif

#include <vector>

namespace mayhem::wpilib {
#if MAYHEM_WPILIB_2027
namespace math = ::wpi::math;
namespace units = ::wpi::units;
namespace sim = ::wpi::sim;
#else
namespace math = ::frc;
namespace units = ::units;
namespace sim = ::frc::sim;
#endif
}  // namespace mayhem::wpilib

namespace mayhem::sim {

inline wpilib::math::Pose2d ToPose2d(const Pose2& p) {
  return {wpilib::units::meter_t{p.x}, wpilib::units::meter_t{p.y}, wpilib::math::Rotation2d{wpilib::units::radian_t{p.yaw}}};
}
inline wpilib::math::Pose3d ToPose3d(const Pose3& p) {
  return {wpilib::units::meter_t{p.x}, wpilib::units::meter_t{p.y}, wpilib::units::meter_t{p.z},
          wpilib::math::Rotation3d{wpilib::units::radian_t{p.roll}, wpilib::units::radian_t{p.pitch}, wpilib::units::radian_t{p.yaw}}};
}
inline wpilib::math::Translation3d ToTranslation3d(const Vec3& v) {
  return {wpilib::units::meter_t{v[0]}, wpilib::units::meter_t{v[1]}, wpilib::units::meter_t{v[2]}};
}
inline std::vector<wpilib::math::Translation3d> ToTranslations(const std::vector<Vec3>& points) {
  std::vector<wpilib::math::Translation3d> out;
  out.reserve(points.size());
  for (const auto& p : points) out.push_back(ToTranslation3d(p));
  return out;
}
/** Pose3d per point (AdvantageScope "Game piece" objects accept Pose3d or Translation3d arrays). */
inline std::vector<wpilib::math::Pose3d> ToPoses(const std::vector<Vec3>& points) {
  std::vector<wpilib::math::Pose3d> out;
  out.reserve(points.size());
  for (const auto& p : points) out.emplace_back(ToTranslation3d(p), wpilib::math::Rotation3d{});
  return out;
}
/** A cylinder piece's pose (its axis is the Pose3d's x axis, as Sim/Coral expects). */
inline wpilib::math::Pose3d ToPose3d(const CylinderPose& p) {
  const auto& q = p.orientation;
  return {ToTranslation3d(p.position), wpilib::math::Rotation3d{wpilib::math::Quaternion{q.w, q.x, q.y, q.z}}};
}
/** Every cylinder piece as a Pose3d[] for AdvantageScope and the Mayhem 3D replay (Sim/Coral). */
inline std::vector<wpilib::math::Pose3d> ToPoses(const std::vector<CylinderPose>& poses) {
  std::vector<wpilib::math::Pose3d> out;
  out.reserve(poses.size());
  for (const auto& p : poses) out.push_back(ToPose3d(p));
  return out;
}
inline CylinderPose FromPose3d(const wpilib::math::Pose3d& p) {
  const auto q = p.Rotation().GetQuaternion();
  return {{p.X().value(), p.Y().value(), p.Z().value()}, {q.W(), q.X(), q.Y(), q.Z()}};
}
inline Pose2 FromPose2d(const wpilib::math::Pose2d& p) { return {p.X().value(), p.Y().value(), p.Rotation().Radians().value()}; }

/** Pauses WPILib's clock on construction and resumes it on destruction; Step advances it. */
class SteppedTime {
 public:
  SteppedTime() { wpilib::sim::PauseTiming(); }
  ~SteppedTime() { wpilib::sim::ResumeTiming(); }
  SteppedTime(const SteppedTime&) = delete;
  SteppedTime& operator=(const SteppedTime&) = delete;
  void Step(wpilib::units::second_t dt) { wpilib::sim::StepTiming(dt); elapsed_ += dt; }
  /** Advance without waiting for notifiers to run (wpilib::sim::StepTimingAsync). */
  void StepAsync(wpilib::units::second_t dt) { wpilib::sim::StepTimingAsync(dt); elapsed_ += dt; }
  wpilib::units::second_t Elapsed() const { return elapsed_; }
  static bool IsPaused() { return wpilib::sim::IsTimingPaused(); }

 private:
  wpilib::units::second_t elapsed_{0};
};

}  // namespace mayhem::sim
