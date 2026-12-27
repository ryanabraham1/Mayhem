// The adapter headers against real WPILib and Phoenix 6, built for 2026 and 2027 by run.sh: every
// adapter compiles, links and does its job on both.
#include "mayhem/field_frame.hpp"
#include "mayhem/networktables_observer.hpp"
#include "mayhem/sim/phoenix6_robot.hpp"
#include "mayhem/sim/wpilib_apriltag.hpp"
#include "mayhem/sim/wpilib_sim.hpp"
#include "mayhem/wpilib.hpp"
#include "mayhem/wpilib_log.hpp"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

#if MAYHEM_WPILIB_2027
#include <wpi/datalog/DataLogWriter.hpp>
#include <wpi/fields/fields.hpp>
#include <wpi/hal/HAL.h>
#include <wpi/util/Logger.hpp>
#include <wpi/util/raw_ostream.hpp>
#include <wpi/util/timestamp.hpp>
#else
#include <hal/HAL.h>
#include <wpi/DataLogWriter.h>
#include <wpi/Logger.h>
#include <wpi/raw_ostream.h>
#include <wpi/timestamp.h>
#endif

#define CHECK(x)                                                        \
  do {                                                                  \
    if (!(x)) {                                                         \
      std::fprintf(stderr, "%s:%d: failed: %s\n", __FILE__, __LINE__, #x); \
      std::exit(1);                                                     \
    }                                                                   \
  } while (0)
#define NEAR(a, b, tol) CHECK(std::abs((a) - (b)) <= (tol))

namespace units = mayhem::wpilib::units;
namespace math = mayhem::wpilib::math;
using mayhem::sim::Vec3;
constexpr double kPi = 3.14159265358979323846;

void Geometry() {
  const auto p = mayhem::sim::ToPose3d(mayhem::sim::Pose3{1, 2, 3, 0.1, 0.2, 0.3});
  NEAR(p.X().value(), 1, 1e-9);
  NEAR(p.Rotation().Z().value(), 0.3, 1e-9);
  const auto back = mayhem::sim::FromPose3d(p);
  NEAR(mayhem::sim::ToPose3d(back).Rotation().Y().value(), 0.2, 1e-9);
  CHECK(mayhem::sim::ToPoses(std::vector<Vec3>{{1, 2, 3}}).size() == 1);
}

// Tag 18 is on the blue reef's face toward the blue wall: (3.6576, 4.0259) in the blue-corner frame.
void AprilTags() {
#if MAYHEM_WPILIB_2027
  auto layout = wpi::fields::GetField(wpi::fields::FieldId::FRC_2025_REEFSCAPE_WELDED);
  const mayhem::FieldFrame frame{layout.GetLength().value(), layout.GetWidth().value()};
  const auto centered = *layout.GetTagPose(18);
  layout.SetOrigin(wpi::fields::Field::OriginPosition::BLUE_ALLIANCE_WALL_RIGHT_SIDE);
#else
  const auto layout = frc::AprilTagFieldLayout::LoadField(frc::AprilTagField::k2025ReefscapeWelded);
#endif
  const auto tags = mayhem::sim::ToAprilTags(layout);
  CHECK(tags.size() == 22);
  bool found = false;
  for (const auto& t : tags) {
    if (t.id != 18) continue;
    found = true;
    NEAR(t.pose.position[0], 3.6576, 1e-3);
    NEAR(t.pose.position[1], 4.0259, 1e-3);
#if MAYHEM_WPILIB_2027
    // FieldFrame is WPILib's own change of origin.
    const auto swapped = frame.SwapPose({centered.X().value(), centered.Y().value(), centered.Rotation().Z().value()});
    NEAR(swapped.x, t.pose.position[0], 1e-6);
    NEAR(swapped.y, t.pose.position[1], 1e-6);
    NEAR(std::cos(swapped.heading - layout.GetTagPose(18)->Rotation().Z().value()), 1, 1e-9);
#endif
  }
  CHECK(found);
}

void SteppedClock() {
  mayhem::sim::SteppedTime time;
  CHECK(mayhem::sim::SteppedTime::IsPaused());
  const double before = mayhem::wpilib::Now();
  time.Step(units::second_t{0.02});
  NEAR(mayhem::wpilib::Now() - before, 0.02, 1e-6);
  // Now() is the clock WPILib stamps log entries with (nanoseconds since 2027).
#if MAYHEM_WPILIB_2027
  NEAR(wpi::util::Now() * 1e-9, mayhem::wpilib::Now(), 1e-3);
#else
  NEAR(wpi::Now() * 1e-6, mayhem::wpilib::Now(), 1e-3);
#endif
}

void Observers() {
  std::vector<uint8_t> bytes;
  {
#if MAYHEM_WPILIB_2027
    wpi::util::Logger logger;
    wpi::log::DataLogWriter log{logger, std::make_unique<wpi::util::raw_uvector_ostream>(bytes)};
#else
    wpi::Logger logger;
    wpi::log::DataLogWriter log{logger, std::make_unique<wpi::raw_uvector_ostream>(bytes)};
#endif
    mayhem::WpiLogObserver file{log, "Shooter"};
    file.Describe("{\"id\":\"Shooter\"}");
    file.RegisterGuard("ready", "atSpeed");
    file.Enter("Shooter", "Spinup", 1);
    file.Guard("Shooter", "ready", "atSpeed", true, 1.5);
    file.Transition("Shooter", "ready", "Spinup", "Fire", 2);
    log.Flush();
  }
  const std::string text{bytes.begin(), bytes.end()};
  CHECK(text.find("Mayhem/States/Shooter/state") != std::string::npos);
  CHECK(text.find("Fire") != std::string::npos);
  // The last record is the transition's state, written at 2 s: 2,000,000 us in the file on either year.
  CHECK(text.substr(text.size() - 7) == std::string("\x80\x84\x1e", 3) + "Fire");

  auto nt = mayhem::wpilib::nt::NetworkTableInstance::Create();
  auto state = nt.GetStringTopic("/Mayhem/States/Shooter/state").Subscribe("");
  mayhem::NtStateObserver live{nt, "Shooter"};
  live.Enter("Shooter", "Spinup", 0);
  live.Transition("Shooter", "ready", "Spinup", "Fire", 0);
  CHECK(state.Get() == "Fire");
}

// The command drives a pose that WPILib 2027 would report centered, to a goal on the blue corner.
void DriveToPose() {
  mayhem::sim::SteppedTime time;
  constexpr mayhem::FieldFrame field{16.541, 8.0692};
  mayhem::Pose centered = field.SwapPose({2, 3, 0});
  mayhem::Velocity velocity;
  mayhem::Goal goal;
  goal.pose = {3, 4, 0.5};
  mayhem::DriveToPose command{[&] { return field.SwapPose(centered); },
                              [&] { return field.SwapVelocity(velocity); },
                              [&](mayhem::Velocity v) { velocity = field.SwapVelocity(v); },
                              goal, mayhem::Constraints{}, units::second_t{10}};
  command.Initialize();
  for (int i = 0; i < 500 && !command.IsFinished(); i++) {
    time.Step(units::second_t{0.02});
    command.Execute();
    centered.x += velocity.vx * 0.02;
    centered.y += velocity.vy * 0.02;
    centered.heading += velocity.omega * 0.02;
  }
  CHECK(command.Status() == mayhem::PoseCommandStatus::Reached);
  const auto end = field.SwapPose(centered);
  NEAR(end.x, 3, 0.1);
  NEAR(end.y, 4, 0.1);
}

enum class Mechanism { Flywheel };

void PhoenixMotors() {
  using namespace ctre::phoenix6;
  configs::TalonFXConfiguration config;
  config.Slot0.kP = 0.5;
  config.CurrentLimits.StatorCurrentLimit = units::ampere_t{70};
  config.CurrentLimits.StatorCurrentLimitEnable = true;
  const auto emulated = mayhem::sim::FromPhoenix(config);
  NEAR(emulated.statorLimit, 70, 1e-9);
  NEAR(emulated.slots[0].kP, 0.5, 1e-9);

  hardware::TalonFX talon{1, CANBus{}};
  mayhem::sim::phoenix6::MotorBank<Mechanism> motors;
  motors.Attach(Mechanism::Flywheel, talon, config, mayhem::sim::DcMotor::KrakenX60(), mayhem::sim::DcMotor::KrakenX60Foc());
  talon.SetControl(controls::VoltageOut{units::volt_t{6}});
  motors.ReadControls();
  struct Plant {
    double RotorPosition() const { return 0; }
    double RotorVelocity() const { return 0; }
    void Step(double, double t, double) { torque = t; }
    double torque = 0;
  } plant;
  motors.Step(Mechanism::Flywheel, plant, 0.001, 12);
  CHECK(plant.torque > 0);
  // Held still, the stator limit cuts the 6 V asked for.
  const double volts = motors.LeaderVoltage(Mechanism::Flywheel);
  CHECK(volts > 0 && volts <= 6);
}

void PhoenixSwerve() {
  namespace requests = ctre::phoenix6::swerve::requests;
  mayhem::sim::SwerveParams params;
  params.modulePositions = {{0.3, 0.3}, {0.3, -0.3}, {-0.3, 0.3}, {-0.3, -0.3}};
  mayhem::sim::SwerveSim swerve{params};
  const auto constants = mayhem::sim::swerve::DrivetrainConstants::From(params, 4.5);
  mayhem::sim::SlotGains steer, drive;
  steer.kP = 100;
  steer.kD = 0.5;
  drive.kV = 0.124;
  mayhem::sim::swerve::ConfigureLikePhoenix(swerve, constants, steer, drive, 120);
  mayhem::sim::phoenix6::DrivetrainSim sim{[&]() -> mayhem::sim::SwerveSim& { return swerve; }, constants,
                                           [] { return math::Rotation2d{units::radian_t{kPi}}; }};
  // Field +X whatever way the operator faces: BlueAlliance in Phoenix 26, RedAlliance in 27.
#if MAYHEM_WPILIB_2027
  sim.SetControl(requests::ApplyFieldVelocity{}.WithVelocity({units::meters_per_second_t{1}, {}, {}}));
#else
  sim.SetControl(requests::ApplyFieldSpeeds{}.WithSpeeds({units::meters_per_second_t{1}, {}, {}}));
#endif
  double t = 0;
  for (int i = 0; i < 2000; i++) {
    if (i % 4 == 0) sim.ControlTick(t);
    swerve.Step(0.001, 12);
    t += 0.001;
  }
  const auto& state = sim.State();
  CHECK(state.Pose.X().value() > 1);
  NEAR(state.Pose.Y().value(), 0, 0.05);
#if MAYHEM_WPILIB_2027
  NEAR(state.Velocity.vx.value(), 1, 0.2);
  NEAR(state.ModuleVelocities[0].velocity.value(), 1, 0.2);
#else
  NEAR(state.Speeds.vx.value(), 1, 0.2);
  NEAR(state.ModuleStates[0].speed.value(), 1, 0.2);
#endif
  // The operator's perspective is turned by the operator forward direction (here half a turn).
  auto teleop = *mayhem::sim::FromRequest(static_cast<const requests::SwerveRequest&>(
      requests::FieldCentric{}.WithVelocityX(units::meters_per_second_t{2})));
  CHECK(std::get<mayhem::sim::swerve::FieldCentric>(teleop).forwardPerspective ==
        mayhem::sim::swerve::ForwardPerspective::OperatorPerspective);
  sim.ResetPose(math::Pose2d{units::meter_t{5}, units::meter_t{2}, math::Rotation2d{}});
  NEAR(sim.State().Pose.X().value(), 5, 1e-9);
}

int main() {
#if MAYHEM_WPILIB_2027
  CHECK(HAL_Initialize());
#else
  CHECK(HAL_Initialize(500, 0));
#endif
  Geometry();
  AprilTags();
  SteppedClock();
  Observers();
  DriveToPose();
  PhoenixMotors();
  PhoenixSwerve();
  std::printf("adapters: all passed (MAYHEM_WPILIB_2027=%d)\n", MAYHEM_WPILIB_2027);
  std::fflush(stdout);
  std::_Exit(0);  // Phoenix's threads outlive main's statics
}
