#pragma once
// Optional WPILib 2026 / 2027 adapter: the DriveToPose command (needs wpilibNewCommands, 2027: Commands v2) and, for
// existing users, the WPILOG observer. Command-free robots include mayhem/pose_driver.hpp and
// mayhem/wpilib_log.hpp instead. Core headers remain framework-independent C++17.
#include "mayhem/pose_driver.hpp"
#include "mayhem/wpilib_log.hpp"
#include "mayhem/wpilib_version.hpp"
#if MAYHEM_WPILIB_2027
#include <wpi/commands2/Command.hpp>
#include <wpi/commands2/CommandHelper.hpp>
#include <wpi/system/Timer.hpp>
#else
#include <frc/Timer.h>
#include <frc2/command/Command.h>
#include <frc2/command/CommandHelper.h>
#endif
#include <functional>

namespace mayhem {
namespace wpilib {
#if MAYHEM_WPILIB_2027
namespace commands = ::wpi::cmd;
using Seconds = ::wpi::units::second_t;
inline double Now() { return ::wpi::Timer::GetMonotonicTimestamp().value(); }
#else
namespace commands = ::frc2;
using Seconds = ::units::second_t;
inline double Now() { return ::frc::Timer::GetFPGATimestamp().value(); }
#endif
}  // namespace wpilib

// PoseDriver as a command: Initialize starts it, Execute updates it, and an interrupt cancels it.
class DriveToPose final : public wpilib::commands::CommandHelper<wpilib::commands::Command, DriveToPose> {
 public:
  DriveToPose(std::function<Pose()> pose, std::function<Velocity()> velocity,
             std::function<void(Velocity)> output, Goal goal, Constraints constraints,
             wpilib::Seconds watchdog, wpilib::commands::Requirements requirements = {})
    : driver_(std::move(pose), std::move(velocity), std::move(output), goal, constraints, watchdog.value()) { AddRequirements(requirements); }
  void Initialize() override {driver_.Start(wpilib::Now());}
  void Execute() override {driver_.Update(wpilib::Now());}
  bool IsFinished() override {return !driver_.Running();}
  void End(bool) override {driver_.Cancel();}
  PoseCommandStatus Status() const {return driver_.Status();}
 private:
  PoseDriver driver_;
};
} // namespace mayhem
