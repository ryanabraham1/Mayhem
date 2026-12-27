# Robot physics simulation (`mayhem::sim`)

A season-agnostic, header-only C++17 physics engine for FRC robots, in
`lib-cpp/include/mayhem/sim/`. It exists so robot code can run on stepped WPILib time
(`frc::sim::PauseTiming` / `StepTiming`) instead of Phoenix's wall-clock device sim: a 20 s
autonomous simulates in well under a second (a swerve with a bump and walls: ~20 ms per 20 s;
plus 500 game pieces: ~0.7 s), so agents can run hundreds of seeded Monte Carlo autos. It is
deterministic: the same inputs and seed give bit-identical results on the same build.

The core headers include only the standard library. Three optional adapters include vendor code:
`wpilib_sim.hpp` (WPILib 2026 in C++20, or 2027 in C++23), `wpilib_apriltag.hpp` (also WPILib's apriltag library) and
`phoenix6.hpp` (Phoenix 6 v26 or v27 + WPILib).
Season-specific things (field layout, piece placement, scoring rules, robot IO wiring) live in
robot code and are built from these primitives.

## Headers

| Header | What it is |
| --- | --- |
| `sim/motor.hpp` | `DcMotor`: linear DC model (R, Kt, Kv, current, torque), published 12 V curves for Kraken X60/X44 (trapezoidal and FOC), Falcon 500 (both), NEO, NEO Vortex, NEO 550, Minion |
| `sim/talonfx.hpp` | `TalonFx`: Phoenix 6 TalonFX firmware emulator (requests, slot gains, Motion Magic, current limits, soft and hardware limits, neutral modes, followers, FOC/trapezoidal curves) and standalone profiles (`profile::Trapezoid`, `profile::Exponential`, S-curve) |
| `sim/canrange.hpp` | `CanRange`: CANrange that measures at its own rate (100 Hz for ShortRange100Hz) with ProximityThreshold/Hysteresis detection; a TalonFx can use it as a remote limit switch |
| `sim/battery.hpp` | `Battery`: open-circuit voltage + internal and wiring resistance, brownout below 6.75 V |
| `sim/mechanisms.hpp` | `Flywheel`, `Arm`, `Elevator` (a linear slide is one at 0 deg), `Roller`: implicit 1-DOF plants with hard stops |
| `sim/field.hpp` | `Terrain` (boxes, ramps, arbitrary-profile bumps), `Obstacles` (perimeter with chamfers, convex prisms with z ranges), `ContactEvent`, 2-D collision geometry |
| `sim/swerve.hpp` | `SwerveSim`: 6-DOF chassis on per-wheel spring contacts, elasto-plastic tires, belly-pan and bumper contacts, obstacles; `CollideRobots` |
| `sim/swerve_requests.hpp` | `swerve::SwerveRequestEmulator`: Phoenix 6 `SwerveRequest` + `SwerveModule` math applied to a `SwerveSim` |
| `sim/game_pieces.hpp` | `GamePieces`: sphere game pieces (flight with drag and Magnus, bounce/roll on terrain, ball-ball, ball-robot, triangle meshes, intakes, goals; optional sleeping for fields of hundreds) |
| `sim/mesh.hpp` | `TriangleMesh`: a static triangle collider (CAD panels, funnels, ramps, chutes) balls hit from either side, binned in an x-y grid; `AddIndexed` takes a generated vertex/index table |
| `sim/cylinder_pieces.hpp` | `CylinderPieces`: rigid cylinder game pieces (2025 coral): 6-DOF, standing/lying/flying/held, carpet friction and rolling, tipping, walls and prisms, bumpers and mechanism colliders, piece-piece, an intake query; ball pieces (2025 algae) in the same solver |
| `sim/mechanism_collision.hpp` | `MechanismBody` (a robot's moving mechanisms as collider shapes on its model's components), `FieldSolids` (every solid a mechanism can touch: prisms, capsules, triangle meshes, game rules), `Blocking` (did a motion push a mechanism into a solid, and which) |
| `sim/camera.hpp` | `AprilTagCamera`: PhotonVision-style AprilTag camera: pinhole projection of each tag's corners, detection limits (field of view, size, distance, view angle, motion blur, occlusion by prisms and robots), corner noise, multi-tag and two-solution single-tag PnP with ambiguity, frame rate and latency |
| `sim/sensors.hpp` | `SampledSignal<T>` (a status signal's update rate and CAN latency) and `GyroModel` (Pigeon2 yaw with scale error, bias drift, bias instability, noise and rate saturation) |
| `sim/rng.hpp` | `Rng`: portable seeded random numbers (`MAYHEM_SIM_SEED`) |
| `sim/wpilib_sim.hpp` | WPILib conversions (`ToPose3d`, `ToTranslations`, `ToPoses` for cylinder pieces, ...) and `SteppedTime` |
| `sim/wpilib_apriltag.hpp` | WPILib AprilTag adapter: `ToAprilTags(AprilTagFieldLayout)`, `ToPose3d` / `ToRigidPose` for camera poses (needs WPILib's apriltag library) |
| `sim/phoenix6.hpp` | Phoenix bridge: `FromPhoenix(TalonFXConfiguration)`, `FromApplied(ControlRequest)`, `FromRequest(SwerveRequest)` |
| `sim/phoenix6_robot.hpp` | Phoenix 6 robot harness (C++20): `MotorBank` (real TalonFX objects on emulators, grouped by mechanism), `DrivetrainSim` (a `SwerveDrivetrain`'s requests and odometry on stepped time), brownout |
| `games/reefscape2025.hpp` | The 2025 REEFSCAPE game: welded field, reef branch pipes, coral and algae, coral station, scoring as the field does it |
| `games/rebuilt2026.hpp` | The 2026 REBUILT game: field from the FE-2026 CAD, the HUB as its CAD mesh with the FUEL counter, scoring at the sensors with active/inactive HUBs and the 3 s grace, the match timeline, OUTPOST (CHUTE, door, CORRAL, HUMAN PLAYER), staging, strays, TOWER |

Vendor them with the other headers (`node scripts/mayhem.mjs vendor <robot> --snapshot ...`
copies `sim/` too) or use the MayhemCpp vendordep.

## Units and conventions

- SI everywhere: metres, kilograms, seconds, radians, newtons. Motor-facing values follow
  Phoenix: positions in rotations, velocities in rotations per second, voltages, amps.
- Field frame: x, y on the carpet, z up; yaw counter-clockwise from +x. Robot frame: x forward,
  y left, z up, origin at the frame centre on the floor (AdvantageScope's robot origin).
  `SwerveSim::Pose()`/`Pose3()` report that origin, not the centre of mass.
- Angles: roll/pitch/yaw follow WPILib `Rotation3d` (right-handed about x, y, z; positive pitch
  is nose down). `GyroYaw()` is continuous (unwrapped) like Pigeon2.
- Time: everything steps at a fixed dt. Use 1 ms (20 sub-steps per 20 ms robot loop); TalonFx
  closed loops then run at the device's 1 kHz. `SwerveSim` integrates internally at a fixed
  shorter sub-step (`Substeps()` per ms, typically 2), so longer Steps are still stable.
- Motor frames: `TalonFx::Step` takes the rotor position/velocity in the device's positive
  direction (after `inverted`) and returns torque in that direction. Wire each plant so positive
  device output moves it positive, as Phoenix users already do with `SimState.Orientation`.
  Followers convert from the leader's frame by themselves (see below).

## Running a robot on it

Per 1 ms (20 per robot loop), in this order:

```cpp
#include <mayhem/sim/battery.hpp>
#include <mayhem/sim/game_pieces.hpp>
#include <mayhem/sim/swerve_requests.hpp>

using namespace mayhem::sim;
const double bus = battery.BusVoltage();  // filtered bus, see below
// 1. Mechanisms: device update, then plant.
double tau = shooterTalon.Step(0.001, bus, flywheel.RotorPosition(), flywheel.RotorVelocity());
flywheel.Step(0.001, tau, shooterTalon.RotorDamping());
// 2. Robot-robot contacts, then drivetrains (they step their own 8 TalonFxs).
CollideRobots(robot, opponent);
robot.Step(0.001, bus, &terrain, &obstacles);
// 3. Game pieces (their reaction forces reach the robots' next Step).
pieces.Step(0.001, &terrain, &obstacles);
// 4. Battery from every device's signed supply current (regeneration is negative and counts).
battery.Step(robot.TotalSupplyCurrent() + shooterTalon.SupplyCurrent() + ..., 0.001);
```

Hand devices `battery.BusVoltage()`, not `Voltage()`. The devices see the bus from the previous
step, and a motor whose output is clamped to the bus draws more current when the bus drops; with
several such motors that explicit loop has a gain above 1, so an unfiltered bus swings between
~12 V and ~4 V every millisecond (it trapped a 4-motor shooter at half speed). `BusVoltage()` is
the terminal voltage low-passed with a 5 ms time constant (wiring inductance and controller bus
capacitance), which keeps the loop stable; `SetBusTimeConstant(seconds)` changes it, 0 disables
it. `Voltage()` stays the unfiltered terminal voltage.

Season code must also do what the roboRIO and Driver Station do, since the engine does not:
- **Brownout:** when `battery.Brownout()` (or your own threshold, `RobotController` defaults to
  6.75 V) is true, the roboRIO disables motor outputs: set every device to `NeutralOut` (or
  feed WPILib's brownout state from the sim) until the voltage recovers.
- **Disabled:** when the Driver Station is disabled, every motor goes neutral. Phoenix does this
  on the real device; in the sim, set each `TalonFx` to `NeutralOut` (honouring its neutral
  mode) whenever `frc::DriverStation::IsDisabled()`.

Between robot loops advance WPILib's clock by 20 ms with `SteppedTime` (`wpilib_sim.hpp`).

### Driving it from Phoenix

Mechanism motors: robot code keeps calling `SetControl` on its real `hardware::TalonFX`
objects. Each loop, read what each motor was told and hand it to its emulator:

```cpp
#include <mayhem/sim/phoenix6.hpp>
emulator.Configure(mayhem::sim::FromPhoenix(talonConfiguration));   // once
if (auto r = mayhem::sim::FromApplied(*talon.GetAppliedControl())) emulator.SetControl(*r);
```

`Follower`/`StrictFollower` come through with the leader's CAN ID; resolve it to the leader's
emulator with `TalonFx::SetLeader(&leader)` and step the leader first. A follower takes the
plant quantities in the leader's (mechanism) frame and applies Phoenix's rule internally: its
voltage is the leader's times (leader inverted) x (opposed) x (own inverted), so all motors on
one mechanism are wired to the plant the same way.

Swerve: Phoenix's `SwerveModuleImpl::Apply` reads the steer angle from status signals, which lag
under stepped time, so the module code cannot run in simulation. Convert the drivetrain's
current request and let the emulator reproduce Phoenix's math against the exact module angles:

```cpp
auto constants = swerve::DrivetrainConstants::From(params, TunerConstants::kSpeedAt12Volts.value());
swerve::SwerveRequestEmulator requests(constants);
swerve::ConfigureLikePhoenix(robot, constants, FromPhoenix(TunerConstants::steerGains),
                             FromPhoenix(TunerConstants::driveGains), TunerConstants::kSlipCurrent.value());
// every robot loop:
if (auto r = FromRequest(currentPhoenixRequest))
  requests.Apply(*r, robot, swerve::SwerveRequestEmulator::ParamsFrom(robot, now, operatorForward));
```

Non-Phoenix teams fill the request structs (`swerve::FieldCentric`, `ApplyRobotSpeeds`, ...)
directly.

## Seasons (`games/`)

A season's game lives in Mayhem, not in the robot: everything that is the same whichever robot
plays it (field, pieces, scoring, the match). A robot project keeps only its mechanisms and wires
them to the game: it adds its robot to the game's pieces (`AddRobot`, `AddIntake`), launches with
`LaunchHeld`, steps its swerve against the game's terrain and obstacles, then steps the game.

### REBUILT 2026 (`games/rebuilt2026.hpp`)

```cpp
using namespace mayhem::games::rebuilt2026;
Score score;
Game game({}, score);          // Options{field, neutralFuel, stageFuel, seed, returnDelay}
game.PlaceFieldFuel();         // 6.3.4 staging: NEUTRAL ZONE, DEPOTS, CHUTES
const int me = game.Fuel().AddRobot(&robot);
IntakeZone intake{"intake", me, 0.42, 0.65, -0.3, 0.3, 0.0, 0.25};
game.Fuel().AddIntake(intake);
game.towerLevels = [&](bool red) { return std::vector<int>{red ? 0 : climber.Level()}; };
// on a DriverStation change: game.SetMode(Mode::Auto / Teleop / Disabled, t)
// every 1 ms: robot.Step(dt, busVolts, &game.FieldTerrain(), &game.RobotObstacles()); game.Step(dt, t);
// shooting: game.Fuel().LaunchHeld(me, exitPoint, exitVelocity, spin)
```

- **The HUB is its CAD.** `rebuilt2026_hub_mesh.hpp` is generated by
  `node scripts/rebuilt2026-cad.mjs` from the FE-2026 field model AdvantageScope ships (about
  12k triangles: panels, funnel, roof, internal walls, ramps, the counter's plates and lane
  dividers, exits). FUEL falls through the opening, rolls down the ramps, is carried through the
  counter by its wheels (one ball per lane at a time, as the wheels take them) and leaves through
  the exits on its own. A shot that hits a panel bounces off; the net behind stops overshots.
- **Scoring as the manual does it (6.5.1).** A FUEL counts when it crosses the counter's sensors.
  It scores if that HUB is active then or was within the last 3 s; otherwise it is counted as
  inactive. AUTO FUEL (with the 3 s after AUTO) decides which HUB is inactive in SHIFT 1; a tie
  is the FMS's seeded pick. TOWER points are taken at the manual's assessment moments from the
  levels the robot reports. `Ranking()` applies the BONUS RP thresholds for the event type.
- **OUTPOST.** The CHUTE is a 15-degree tunnel holding 24 FUEL behind a door
  (`SetChuteDoorOpen`). FUEL pushed through the bottom opening rolls down the exchange ramp into
  the CORRAL. The HUMAN PLAYER reloads the CHUTE from the CORRAL (`HumanPlayerLoad`) or throws
  over the wall (`HumanPlayerThrow`, G425).
- **Strays (6.8).** FUEL that leaves the field any way except into an OUTPOST is put back near
  where it left after `returnDelay`.
- **Estimates.** Marked `[EST]` in the header, not in the manual or the CAD: foam restitution and
  rolling friction, Magnus slope, counter wheel surface speed (1.6 m/s) and grip, and how long
  staff take to return a stray.
- **Cost.** The FUEL uses `BallParams::sleep`: a resting ball is skipped until something touches
  it. A staged field of 456 FUEL costs about 6 ms per 20 s of match, and a 20 s AUTO with a ball
  stream through the HUB about 50 ms (Apple M-series, -O2).

### REEFSCAPE 2025 (`games/reefscape2025.hpp`)

See the header comment for the per-step call order. Coral counts once it has slid down a branch
pipe and come to rest; algae counts held up by the net or entering the processor.

The coral stations' chutes (`Chutes(red)`) open along the station's face, 30 cm in from each end,
and their floors slope into the station at 55 deg. `NearChute(p, within, red)` finds the opening
nearest a robot's intake, and `DropFromChute(chute, red, at)` drops the human player's coral in
line with it: it slides down the floor and off the lip, under gravity. The angle, the inset and the
lip are estimates, not taken from the field drawings.

Both games give `MechanismSolids()` for a robot's arm (next section). REEFSCAPE's options for it
are in `reefscape2025::mechanism`: `kOpenChannel` (the part of an end effector where an L4 post may
pass), `HeldCoral(a, b)` (the reef meets it by its bore over the L4 posts; it passes the coral
stations, whose chute hands it over) and `HeldAlgae(c)`. The reef's troughs are not among its
solids: an end effector scoring L1 reaches over the real, sloped trough.

## Mechanisms against the field (`sim/mechanism_collision.hpp`)

A robot's arm, elevator, wrist and held pieces meet every solid on the field: the coral stations,
the alliance walls, the guardrails, the reef's pipes, the barge, the HUB. The robot declares its
mechanisms once and gives Mayhem the poses it already logs; Mayhem says what they hit.

```cpp
using namespace mayhem::sim;
MechanismBody body;  // components in the order of the AdvantageScope model (joints.json)
const int stage = body.AddComponent("Elevator stage 1");
const int ee = body.AddComponent("End effector");
// Shapes in the component's frame: Sphere, Capsule, Box (probes at most `spacing` apart), Hull
// (the points given, e.g. a sampled CAD outline).
body.AddShape(stage, ColliderShape::Box({0, -0.12, -0.21}, {0.78, 0.12, -0.07}, {0.025, 0.12, 0.07}));
body.AddShape(ee, ColliderShape::Hull(outlinePoints));
auto channel = ColliderShape::Hull(channelPoints);
channel.passes = reefscape2025::mechanism::kOpenChannel;  // a game option
body.AddShape(ee, channel);
const int coral = body.AddShape(ee, reefscape2025::mechanism::HeldCoral(a, b));

// Every 1 ms, around each motion (a joint step, then a chassis step):
body.SetShapeEnabled(coral, holdsCoral);
body.SetPoses(swerve.Pose3(), componentPoses);  // robot-frame RigidPoses, the logged Pose3ds
const MechanismOverlap before = body.Overlap(game.MechanismSolids());
StepJoints();
body.SetPoses(swerve.Pose3(), componentPoses);
const MechanismBlock block = Blocking(before, body.Overlap(game.MechanismSolids()), 0.007);
if (block.blocked) {
  PutJointsBack();  // and zero their speed: an inelastic stop, as the swerve's appendages get
  Log("arm blocked by ", block.contact.group, " (", block.contact.solidName, ") at t=...");
}
```

- **Contacts.** `Overlap` gives, per solid touched, the deepest penetration: the solid's name and
  group, the component and shape, depth, normal and point. `Blocking` compares two overlaps by
  group: a motion is blocked when it pushed deeper into a group than both the slop and its depth
  there before, so a mechanism touching a wall can still move along it or away.
- **Shapes are probe spheres.** A capsule is a row of spheres at most `spacing[0]` (and its radius)
  apart, a box a lattice filling it at `spacing` per axis, a hull the points given. A solid
  thinner than the spacing can pass between probes; give it a `margin` (the barge's net has 15 mm).
- **Game options.** A solid has `tags`, a shape `passes` (tags it goes through) and `role`; custom
  solids (`AddCustom`, a game rule such as a coral's bore over a post) see only the roles they list.
- **Cost.** Each shape is culled by its bounding sphere, then by boxes of 16 neighbouring probes,
  against each solid's box: an arm away from everything costs a box test per shape and solid; a
  900-probe elevator into the reef's pipes about 10 us per `Overlap` (-O2).

## Composing a season from primitives

The primitives the games are built from, for a game Mayhem does not ship yet:

```cpp
Terrain terrain;
Obstacles obstacles;
obstacles.SetPerimeter(0, 0, 16.54, 8.07, /*chamfer*/ 0.0, /*wallHeight*/ 0.5);
// REBUILT bump: 1.128 m deep, 1.854 m wide, 0.1654 m tall, two 15-degree ramps to a ridge.
terrain.AddProfile(4.6, 2.5, 0, 1.854, {{-0.564, 0}, {-0.556, 0.0127}, {0, 0.1654}, {0.556, 0.0127}, {0.564, 0}});
// A trench arm: robots shorter than 0.5652 m drive under it, taller ones hit it.
obstacles.AddBox("trench_blue_left", 4.6, 7.4, 0, 1.2, 0.3, 0.5652, 1.0);
// A simple goal: a solid column robots and pieces bounce off, and a volume pieces fall into.
// (games/rebuilt2026.hpp models the real HUB from its CAD instead.)
obstacles.AddCylinder("hub_blue", 4.6, 4.03, 0.6, 0, 1.4);
GamePieces pieces(BallParams{/*radius*/ 0.075, /*mass*/ 0.215});
GoalVolume hub;
hub.cx = 4.6; hub.cy = 4.03; hub.radius = 0.5; hub.zMin = 1.4; hub.zMax = 1.9;  // falling in
hub.onScore = [&](int ball, int) { score += 1; pieces.Place(ball, 8.27, 4.03); };
pieces.AddGoal(hub);
for (auto [x, y] : fuelSpots) pieces.Spawn(x, y);
int me = pieces.AddRobot(&robot);
IntakeZone intake{"intake", me, 0.42, 0.65, -0.3, 0.3, 0.0, 0.25};
intake.canAccept = [&] { return pieces.HeldCount(me) < 40; };
int intakeIndex = pieces.AddIntake(intake);   // pieces.Intake(intakeIndex).enabled = deployed;
// Shooting: pieces.LaunchHeld(me, exitPoint, exitVelocity, spin) and flywheel.RemoveEnergy(...)
```

Season dimensions above are examples; use the field drawings. Boxes in `Terrain` are things you
drive onto; anything taller than about a wheel radius that should stop a robot belongs in
`Obstacles` as well, because terrain only ever pushes up.

Visualize with AdvantageScope: log `ToPose3d(robot.Pose3())` as the robot,
`ToTranslations(pieces.FlyingPositions())` and `ToTranslations(pieces.GroundPositions())` as
game pieces, and component poses for an articulated model from `scripts/sim/cad-to-advantagescope.py`.

### Cylinder pieces (coral)

`CylinderPieces` simulates rigid cylinders, so an auto can show that a ground intake really gets
a coral instead of a proximity check. The defaults are 2025 coral (4.5 in OD, 11.875 in long,
1.5 lb, hollow PVC; carpet mu 0.8, restitution 0.2). A piece's axis is its pose's local x axis.

```cpp
CylinderPieces coral;                           // CylinderParams{} = 2025 coral
int me = coral.AddRobot(&robot);                // bumper box; reactions reach the robot
for (auto [x, y, yaw] : lyingSpots) coral.SpawnLying(x, y, yaw);
for (auto [x, y] : markSpots) coral.SpawnStanding(x, y);
// End effector and elevator, in the robot frame, updated every loop from the mechanisms.
MechanismCollider ee;
ee.robot = me;
ee.outline = {{0.30, 0.05}, {0.55, 0.05}, {0.55, 0.20}, {0.30, 0.20}};  // (x, z), extruded along y
ee.width = 0.35;
int eeIndex = coral.AddCollider(ee);
MechanismCollider carriage;
carriage.shape = MechanismCollider::Shape::Capsule;
carriage.robot = me;
carriage.a = {0.1, 0, 0.2}; carriage.b = {0.1, 0, 1.0}; carriage.radius = 0.04;
coral.AddCollider(carriage);
// Each 1 ms, after robot.Step:
coral.Collider(eeIndex).position = eeOriginInRobotFrame;      // + orientation, velocity
coral.Step(0.001, &terrain, &obstacles);
// Intake: pieces within 1 cm of the wheel line; season code decides whether the wheels get it.
for (const auto& n : coral.Near(wheelA, wheelB, 0.01))
  if (WheelsGrab(n)) { coral.Hold(n.index, me); held = n.index; break; }
coral.SetHeldPose(held, heldPose);                // every loop while carried
coral.Release(held, exitPose, exitVelocity);      // drop, eject or score
// Logging: Sim/Coral as Pose3d[] (AdvantageScope and the Mayhem 3D replay)
Logger::RecordOutput("Sim/Coral", ToPoses(coral.Poses()));
```

`ApplyImpulse(index, point, impulse)` lets wheel rules pull a piece before taking it, and
`LastRobotImpulse(robot)` reports what the pieces pushed on a robot. Polygon colliders are
convex outlines in their frame's x-z plane extruded along y; capsules are a segment and a radius.
Set `robotFrame = false` for a world-frame collider.

### Ball pieces (algae)

Balls live in the same `CylinderPieces` world as the coral, so the two push each other and share
the colliders, force limits, contact reports and sleeping:

```cpp
CylinderParams params;                       // params.sphere: 16.25 in, 1.4 lb algae by default
CylinderPieces pieces(params);
// Reef pipes: static world-frame capsules (radius 0.021 m) that balls and coral rest on.
MechanismCollider pipe;
pipe.shape = MechanismCollider::Shape::Capsule;
pipe.robotFrame = false;
pipe.radius = 0.021;
pipe.a = trunkBottom; pipe.b = trunkTop;
pipe.stiffness = 0;                          // rigid
pieces.AddCollider(pipe);                    // ... every pipe of every branch
int algae = pieces.SpawnBall({x, y, z});     // let it settle into its cradle
for (const auto& n : pieces.NearBalls(wheelA, wheelB, 0.02))  // intake hook, nearest first
  if (WheelsGrab(n)) pieces.Hold(n.index, me);
Logger::RecordOutput("Sim/Algae", ToTranslations(pieces.BallPositions()));
```

- A ball is a rigid sphere with thin-shell inertia (`SphereParams::inertiaFactor`, 2/3) and its
  own friction and restitution against the carpet (restitution 0.55), field elements, bumpers and
  other pieces; mechanism colliders use their own. Rolling resistance
  (`SphereParams::rollingResistance`, a torque of coefficient x N x radius against the ball's
  rotation) slows a rolling ball: 2 m/s on carpet drops to 1.76 m/s after 1 s.
- Contacts are exact for a sphere: the closest point of a prism, bumper box or polygon collider
  (no early stop at their edges), the closest point of a capsule, and the closest point of a
  coral's cylinder, so an algae rests on a standing coral's flat top (centre at 0.508 m) and
  comes down when the coral tips.
- Indices are shared with coral: `Get`, `Hold`, `SetHeldPose`, `Release` (or `ReleaseBall` with a
  centre), `Remove`, `ApplyImpulse` and `LastContacts` work for both. `Count`, `HeldCount`,
  `Poses` and `Near` stay coral-only; `BallCount`, `HeldBallCount`, `BallPositions`,
  `BallPoses` and `NearBalls` are the ball versions. `IsBall(i)` tells them apart.
- Static capsules no longer keep resting pieces awake (only moving colliders wake them), so a
  cradled ball sleeps.

**Reef algae.** With the 2025 pipe geometry (per branch, (r, z) from the reef centre: trunk
(0.537, 0.46)-(0.537, 1.45), L2 arm (0.537, 0.625)-(0.776, 0.795), L3 arm (0.537, 1.03)-(0.776,
1.20), L4 arm (0.537, 1.38)-(0.78, 1.58), post (0.78, 1.58)-(0.78, 1.83), branches 0.164 m either
side of the face centre) a low algae settles between the L2 and L3 arms against the trunks at
r 0.694 m, z 0.930 m, and a high one between the L3 and L4 arms at r 0.755 m, z 1.355 m. A rigid
ball placed farther out (r 0.83 m) touches only the L2 arm tips and rolls off, so spawn it nearer
the reef and let it settle. Wedged between the branches it sleeps, and a plate scraping across the
face (1 or 6 cm deep, 300 N) moves it less than a millimetre. It comes off when something lifts
it about 9 cm up the slot (a plate rising under it: 6 cm and it settles back, 12 cm and it rolls
out and drops). No extra deformation or friction model is needed to keep it there.

## Physics model

**Chassis.** A rigid body with mass, a diagonal inertia (yaw from `moiKgM2`; roll and pitch
default to a solid box of the bumper footprint and robot height) and gravity along -z,
integrated with semi-implicit Euler and an exact quaternion update at the fixed sub-step.

**Wheels.** Each wheel is a sphere of the wheel radius at its module, `cgHeightM - wheelRadius`
below the centre of mass. `Terrain::SphereContact` gives the exact distance to the surface, so a
wheel rolling over a crest sees a smoothly rotating normal. The normal force is a stiff
spring-damper (`tireNormalStiffness`, carpet plus tread, 2e5 N/m default), clamped at zero: a
wheel can lift off, and loads redistribute by themselves (longitudinal and lateral load transfer
under acceleration, one side climbing a bump). Static loads on a 10-degree slope match the
rigid-body closed form within 0.3%.

**Tires.** Forces act in the local terrain plane; the drive direction is the steer angle
projected onto it. Friction is elasto-plastic: a tangential bristle spring
(`tireTangentialStiffness`) holds true static friction up to `muStatic * N`, so a parked or
X-locked robot does not creep; beyond it the contact slides with the Stribeck curve
`mu(s) = muKinetic + (muStatic - muKinetic) exp(-|s| / slipVelocity)` on the combined slip
velocity (a friction circle). The wheel spin is integrated implicitly against the tire and the
motor's back-EMF damping. Drive torque reaches the wheel through `driveGearing` and
`driveEfficiency`; rolling resistance is `rollingResistance * N`.

**Modules.** The coupling ratio makes azimuth rotation turn the drive rotor (rotor turns =
`driveGearing` x wheel turns + `couplingRatio` x azimuth turns) and feeds drive torque back into
the azimuth, as on a coaxial module. The azimuth has its own inertia and tread scrub
(`muStatic * N * scrubRadius`).

**Chassis contacts.** The belly pan (a grid over `frameLengthX/Y` at `frameClearanceM`) and the
bumper edges (`bumperBottomM`, `bumperTopM`) are sampled against the terrain with penalty
springs and sliding friction: a robot can scrape, catch a bumper on a ramp face, or high-centre
on a crest with its wheels unloaded. `Beached()` is true when the frame carries more than
`beachedFrameFraction` of the weight, or the wheels carry less than `beachedWheelFraction` while
the frame touches, for longer than `beachedTimeS`. `SupportMargin()` and `TippedOver()` report
tipping. The bumper rectangle also collides with `Obstacles` whose z range overlaps the robot
(`SetRobotHeight` updates the top, e.g. when a hood rises), with penalty springs
(`bumperStiffness`), Coulomb friction, and a `ContactEvent` per obstacle per Step. Obstacle
forces are horizontal only: an overhead structure (a trench arm) stops a robot taller than its
`zMin` like a wall at the robot's top edge and never pushes it up. A roof grid at the current
robot height lets an overturned robot rest on its top.

**Appendages.** Parts that leave the frame perimeter (a deployed intake, an arm over the side) are
`Appendage` boxes: `AddAppendage({name, xMin, xMax, yMin, yMax, zMin, zMax, enabled})` in the robot
frame (from the frame centre, heights above the floor). While enabled, each collides with the
`Obstacles` exactly as the bumpers do, at its own z range, and its `ContactEvent`s carry its name
in `part` (empty for the bumpers). Robot code keeps it in step with the mechanism each loop with
`SetAppendage` (extent from the pivot angle; disabled when the part is inside the frame). They do
not touch the terrain, game pieces or other robots.

**Robust contacts.** Teleports (odometry resets, `SetPose`) can start a robot inside an obstacle,
another robot, game pieces or the terrain, so no contact can launch it:
- obstacle and robot-robot springs are capped at 3x the robot's weight, terrain samples at 1x
  weight each and wheel springs at 8x weight;
- an overlap deeper than 3 cm (no real impact gets there) is resolved without forces: the robot
  is moved out at 0.5 m/s and its velocity into the obstacle removed (robot-robot overlaps
  separate at <= 0.5 m/s);
- game pieces inside a robot's bumpers are pushed out at <= 3 m/s; pieces never hold a robot up.
The cap makes hard impacts nearly inelastic: a robot hitting a wall at full speed stops within
about 2.5 cm without bouncing.

**Mechanisms.** Implicit 1-DOF integration: the motor's back-EMF damping (`RotorDamping()`) is
treated implicitly, Coulomb friction sticks exactly, and hard stops are either rigid or implicit
spring-dampers, so light, stiff mechanisms are stable at 1 ms. `Arm` and `Elevator` take a pitch
offset so a tilted robot changes the gravity torque. `Flywheel::RemoveEnergy` models a piece
taking energy out of a shooter.

**Game pieces.** Flight integrates gravity exactly (drag-free ranges match the closed form to
0.1 mm), plus quadratic drag and Magnus lift `0.5 rho A r Cm (spin x v)` (spin in rad/s, world
frame; backspin on a +x shot is -y). On the ground pieces roll with slope gravity scaled by the
rolling-inertia factor (5/7 for a solid ball) and rolling resistance; impacts bounce above
`restSpeed` with Coulomb-limited tangential friction. Ball-ball contacts use a counting-sort
spatial hash (500 balls cost ~40 us per 1 ms step on an M-series Mac). Robots push pieces with
restitution relative to the bumper's velocity and feel the reaction.

**Cylinder pieces.** Each piece is a rigid body (hollow-tube inertia) integrated with
semi-implicit Euler and an exact quaternion update; gyroscopic torque is ignored. Contacts are
solved with sequential impulses (Coulomb friction circle, restitution above `restSpeed`,
speculative contacts against tunnelling) and split-impulse position correction capped at
`maxPushSpeed`. Contact points lie on the real cylinder: the generator line nearest a surface
(clipped to a hull's other faces) and rim points at +-120 degrees from it, so a lying piece
touches along a line (rolls across its axis, slides along it at mu g), and a standing one rests on
a triangle whose apex is always its lowest rim point, so it pivots on the base edge when pushed
high and slides when pushed low (then trips when it stops, as mu 0.8 > r / h_cm). Rolling
resistance is a torque `rollingResistance * N * radius` about the axis. Prisms, bumper boxes
(`bumperBottomM` up to `robotBoxTopM` or `RobotHeight()`) and polygon colliders are convex hulls
tested on their face normals, then on each edge crossed with the piece's axis and the direction
from the axis to each vertex, so a piece beside an edge parallel to its axis is exactly clear of it
(between an edge and a rim, a piece can still be stopped up to `r (sqrt 2 - 1)`, 2.4 cm for coral,
early). (Before 0.17.1 only the face normals were tested: a standing coral that came up against an
end effector between its two wheel stacks, clear of both, was pushed at its base by a stack's front
face extended past its edge, so it was carried along upright instead of tipping over.) The contact face is the one the piece is least deep behind, measured on
the part of the piece inside the hull, so a shape smaller than the piece (a bar or the sloped face
of an end effector against a standing coral) pushes with the face that touches it: the coral tips
over its base edge when pushed above `r / mu` (7 cm) and slides when pushed lower. (Before 0.14.0
the whole piece was measured, and a coral leaning 10 degrees away from a small shape was pushed
back down by the shape's underside, so it was carried along upright.) A lying coral rolls with
`rollingResistance` 0.04, an estimate, not a measurement: 0.21 m/s^2, so one nudged to 0.5 m/s
rolls 0.6 m and one at 1 m/s rolls 2.4 m; set `CylinderParams::rollingResistance` from a roll
test on your carpet (coefficient = 1.9 v^2 / (2 g distance)); capsules use the exact point-to-cylinder distance. Piece-piece
contacts treat each piece as a capsule of the same radius and length: pieces rest on each other
side-on (crosswise, in a groove), not balanced end-on; `pieceContacts = false` turns them off.
Pieces at rest sleep until something moving comes within 2 cm. 20 coral with a robot, a plate
and a capsule collider cost ~17 us per 1 ms step on an M-series Mac.

**Mechanism colliders on pieces.** A collider's `stiffness` (N/m of overlap, default 3000) gives
a squeezed piece a normal force even when nothing moves toward it, as a compliant roller does, so
a roller or belt pressing on a coral grips it and drives it by friction. A capsule spinning about
its own axis (`angularVelocity` along the capsule, `position` on the axis) is a roller: its
surface moves at omega x r. Set `stiffness = 0` for a rigid plate. The compliance force only
grips: it is not applied once the piece is already moving away from the shape faster than 5 cm/s.

**Force limits.** A kinematic collider is unstoppable by default: a coral pinched between it and
the carpet, a wall, a prism or the robot's own box gets whatever impulse it takes to separate them,
and that reaches the robot (an arm pressing a standing coral into the carpet at 1 m/s put ~8 kN on
the robot in the tests). Real mechanisms back-drive or current-limit long before that. Set
`MechanismCollider::maxForce` (N) to the most the mechanism can push, and
`CylinderParams::robotMaxForce` for the bumper boxes: the total contact force that shape puts on
all pieces in a step (normal plus friction) stays at or below it, so the reaction on the robot does
too. Past the limit the shape gives way: it passes through the piece instead of pushing it out, and
the piece is squeezed or slips rather than launched. Both default to infinity (rigid, the earlier
behaviour).

The limit is per collider. An arm built from several shapes (stages, end-effector body, wheel
stacks, a held piece) can push with all of their limits at once: give them the same
`MechanismCollider::forceGroup` (any number >= 0) and the shapes of that robot share one budget, the
smallest `maxForce` among them. Choose the limit from the mechanism: the most the arm can push at
its tip (stall torque at the current limit over the reach). A push F up on the arm at reach d
ahead of the robot's centre lifts the front wheels once `F (d + a) > m g a` (a: centre to the rear
wheels): 151 N at 0.9 m for the 68 kg reference robot, about 135 N for a 55 kg one. Below that the
robot stays down; above it the front comes up until the arm no longer presses on the piece, which
for a coral under the end effector is 5 to 6 degrees lying and about 15 degrees standing. That is
what a real arm driven into something it cannot crush does; if your arm cannot push that hard, its
limit is too high.

**Contact reports.** `LastContacts()` lists, for the last Step, each piece's contact with each
thing (floor, wall, prism, robot box, collider, other piece) that pushed it: the source and its
index (the AddCollider/AddRobot/Obstacles index, or the other piece), the robot that felt the
reaction, the impulse on the piece, the normal impulse, the contact point and whether a force limit
capped it. `LastContactsWith(CylinderContactSource::Collider, endEffector)` filters it, e.g. to log
"end effector hit coral".

`MechanismCollider::SetFromRobotFrame(robot, position, orientation, velocity, angularVelocity)`
places a world-frame collider from a robot-frame pose and velocity (the same transform
`robotFrame = true` applies), for robot code that positions the shape itself but keeps `robot` set
for the reaction.

### Sleeping balls

With `BallParams::sleep`, a ball whose step changed nothing goes to sleep and is skipped until
something touches it: another ball, a robot's bumpers or intake, or `Wake`/`WakeAll` (call it
after moving a ball yourself or changing a mesh or obstacle under it, e.g. opening a door).
Sleeping balls wait in a spatial grid, so a step costs only the awake balls plus the grid cells
around them and around each robot. With `sleepSpeed > 0` a ball also sleeps once it has stayed
within `sleepSpeed * sleepTime` of one spot for `sleepTime` (a pile, a slope, a ball against a
door, where contacts leave a micro-jitter); then a touch too gentle to move it faster than
`sleepSpeed` leaves it in place and the awake ball takes the whole correction. With `sleep` off
(the default) every ball is stepped every time, exactly as in earlier versions.

### Triangle meshes

`GamePieces::AddMesh(&mesh)` adds a `TriangleMesh` (kept by pointer; disable it with
`SetEnabled(false)`). Contact is the exact closest point on each triangle, so a ball in a crease or
on an edge gets the right normal. An impact faster than `restSpeed` bounces with the mesh's
restitution and Coulomb friction limited to rolling; a ball resting on the mesh rolls with a solid
sphere's 5/7 of the slope's pull (sliding past atan(mu / (1 - 5/7))) and rolling resistance. A ball
must not move more than its radius per step (75 m/s for a 7.5 cm ball at 1 ms).

## AprilTag camera

`AprilTagCamera` reports what a PhotonVision coprocessor would, from the robot's true pose:

```cpp
#include <mayhem/sim/wpilib_apriltag.hpp>
auto layout = frc::AprilTagFieldLayout::LoadField(frc::AprilTagField::k2025ReefscapeWelded);
mayhem::sim::CameraParams front;
front.robotToCamera = mayhem::sim::ToRigidPose(kRobotToFrontCamera);  // the Transform3d the robot uses
front.widthPx = 1280; front.heightPx = 800; front.horizontalFovRad = 1.2217;  // 70 deg
mayhem::sim::AprilTagCamera cam(front, mayhem::sim::ToAprilTags(layout));
// every 1 ms physics step, after the swerve step:
for (const auto& f : cam.Update(t, swerve, &obstacles))
  if (f.hasEstimate)  // hand it to the same filtering code the real VisionIO uses
    io.Publish(mayhem::sim::ToPose3d(f.robotPose), f.captureTime, f.tags.size(), f.ambiguity,
               f.averageTagDistanceM);
```

- **Projection and detection.** Each tag's four corners (6.5 in) go through a pinhole model
  (`fx`/`fy`/`cx`/`cy` from a calibration, or from the field of view). A tag is detected when all
  corners are in front of the lens and inside the image, its shortest edge is at least
  `minSidePx`, it is within `maxDistanceM` and `maxViewAngleRad` of its normal, no corner is
  behind an `Obstacles` prism or an extra `Occluder` (`AprilTagCamera::RobotOccluder(otherRobot)`),
  and its motion blur is below `maxBlurPx`. A tag on the face of its own structure is not hidden
  by that structure.
- **Noise.** Corners get Gaussian noise of `pixelNoisePx`, plus blur / sqrt(12) when the robot
  moves (blur = each corner's image velocity x `exposureS`; spinning at 1 rad/s smears a 70-degree
  1280 px camera by ~3.9 px at 4 ms).
- **Estimation.** The pose is solved from the noisy corners by Levenberg-Marquardt PnP, so the
  error comes from the geometry as on a real camera: it grows faster than distance, it is worst
  along the camera's orbit around coplanar tags, tags on faces at different angles (two reef faces)
  constrain it much better, and a single tag gives two solutions, the tag tilted either way. The
  lower-error one is reported with `ambiguity` = best / alternate reprojection error, so a nearly
  frontal or distant single tag sometimes reports the mirrored pose. Measured in the tests with
  0.5 px noise: two coplanar tags 0.7 m apart, 1.6 cm mean error at 1.5 m and 58 cm at 5 m (12 cm
  if they are on faces 60 degrees apart); one tag at 2.5 m, ambiguity 0.87 and half the frames
  mirrored seen frontally, 0.22 and none 40 degrees off its normal. Robot code should filter on
  ambiguity, tag count and distance exactly as it does on the real robot.
- **Timing.** Frames are captured at `fps` and arrive `latencyS` + uniform(0, `latencyJitterS`)
  later; `captureTime` is the timestamp for `AddVisionMeasurement`. `frameDropProbability` drops
  frames.
- `truthErrorM` and `truthYawErrorRad` compare the estimate with the truth, for tests and logs
  only.

The defaults (0.25 px noise, 30 ms latency, 4 ms exposure, 15 px minimum edge) are starting
estimates. To measure yours: park the robot at known spots 1-5 m from a tag and log PhotonVision's
estimates for a minute at each; set `pixelNoisePx` until the simulated spread matches. Latency is
PhotonVision's reported pipeline latency plus NetworkTables time; exposure is in the camera
settings.

## Sensor errors

`GyroModel` turns the swerve's true yaw into a Pigeon2 reading: `(1 + scaleError)` times each yaw
change, plus `biasRadPerS` and a random-walk bias (`biasRandomWalk`, rad/s per sqrt s), saturated
at 2000 deg/s, with white noise per sample, delivered at `updatePeriodS` (100 Hz, the Pigeon2
default) after `latencyS`. `SetYaw` re-zeroes the reading like Pigeon2 `SetYaw`. Feed robot code
`gyro.Yaw()` instead of `swerve.GyroYaw()`:

```cpp
mayhem::sim::GyroModel gyro{{.updatePeriodS = 0.004, .scaleError = 0.002, .biasRadPerS = 1e-4}};
gyro.Step(t, dt, swerve);  // each physics step
pigeonSim.SetRawYaw(units::radian_t{gyro.Yaw()});
```

Measure them: leave the robot still for five minutes and log yaw (the drift rate is
`biasRadPerS`, its wander `biasRandomWalk`); spin it ten turns in place against a mark on the
carpet (the error over 10 x 360 degrees is `scaleError`).

`SampledSignal<T>` models any value read over CAN or NetworkTables: it samples the truth every
`periodS` (the signal's update frequency) and delivers each sample `latencyS` later, with its
capture time. Wheel odometry, an absolute encoder or a distance sensor can go through it so robot
code sees what it would on the bus.

### Parameters worth measuring on the real robot

`massKg`, `cgHeightM` (affects load transfer and tipping), `moiKgM2` (SysId rotation),
`muStatic`/`muKinetic` (pull test with the tread on carpet), `wheelInertia` (include the
reflected rotor: `J_rotor * driveGearing^2`), `steerInertia`, `frameClearanceM`, bumper heights,
and each mechanism's inertia and friction. Tune them until simulated SysId and acceleration
tests match the real logs; the controller gains then transfer.

## Phoenix emulation fidelity

Matches Phoenix 6 (26.x) documentation and source where available:

- Mechanism units through `SensorToMechanismRatio * RotorToSensorRatio`; `SetMechanismPosition`
  latches at the next device update like `SetPosition`. ContinuousWrap takes the short way in
  the closed loop and in Motion Magic.
- Slot gains kP kI kD kS kV kA kG; kG `ElevatorStatic` or `ArmCosine` (cosine of mechanism
  position + `gravityArmPositionOffset`, in rotations); kS by velocity-reference sign or
  closed-loop-error sign; the slot selected per request.
- Voltage requests clamp to `PeakForward/ReverseVoltage` and the bus; duty cycle to the peak
  duty cycles; torque current to the peak torque currents.
- Stator limit: the voltage is clamped to back-EMF +/- limit x R, in both signs (regenerative
  current and brake mode too), after the bus clamp, and re-applied between device updates (the
  current loop is faster than 1 kHz). When the back-EMF exceeds the bus the required voltage is
  above the bus; the emulator applies it anyway, so overspeed regeneration is approximate. Supply limit: solved exactly from
  `I_supply = V (V - EMF) / (R V_bus)`; drops to `SupplyCurrentLowerLimit` after
  `SupplyCurrentLowerTime` at the limit. Defaults equal Phoenix's factory defaults (120 A stator,
  70/40 A for 1 s supply).
- Neutral: brake shorts the windings (`StaticBrake`), coast opens them (`CoastOut`); `NeutralOut`
  follows the configured neutral mode.
- Hardware limits (`HardwareLimitSwitchConfigs`): enable, normally open/closed, source (the
  device's pin, RemoteTalonFX, RemoteCANcoder, RemoteCANifier, RemoteCANrange, RemoteCANdi S1/S2,
  Disabled), remote sensor ID and autoset position. An asserted limit, or the request's
  `LimitForwardMotion` / `LimitReverseMotion`, puts the output in neutral (the configured
  brake/coast) while the demanded output pushes that way; output away from it is allowed.
  `IgnoreHardwareLimits` overrides both, `IgnoreSoftwareLimits` the soft limits. Inputs:
  `SetForwardLimitPin` / `SetReverseLimitPin` (switch closed), `SetRemoteLimit(source, id,
  closed)`, or `AttachCanRange(id, &range)` for a `CanRange`, which the Talon reads at each step
  and therefore sees at the CANrange's measurement rate. `FromPhoenix(TalonFXConfiguration)`,
  `FromPhoenix(CANrangeConfiguration)` and `FromApplied` carry all of these over:

  ```cpp
  mayhem::sim::CanRange farRange{mayhem::sim::FromPhoenix(CoralRangeConfigs())};
  coralEmulator.Configure(mayhem::sim::FromPhoenix(coralLeaderConfigs));  // RemoteCANrange, ID 21
  coralEmulator.AttachCanRange(21, &farRange);
  // each 1 ms tick: farRange.SetDistance(distanceToCoral); farRange.Step(dt); then step the Talon
  ```
- FOC: every request carries `enableFoc` (default true) and picks the FOC or trapezoidal curve.
- Motion Magic: WPILib-equivalent trapezoid; Motion Magic Expo is WPILib's exponential profile
  with `MotionMagicExpo_kV/kA`; Motion Magic Velocity ramps at the request's acceleration (or
  the config's). A profile starts from the measured position and velocity when entered from
  another request type and re-plans from its own state on a new target.
- Swerve: ChassisSpeeds discretization, kinematics with heading memory, desaturation to
  `kSpeedAt12Volts`, module optimization, cosine compensation, coupling correction, wheel force
  feedforward, drive Velocity/OpenLoopVoltage and steer Position/MotionMagicExpo outputs in
  voltage or torque-current form, FacingAngle heading PID, Phoenix's steer Expo gains
  (kV = 0.12 x ratio, kA = 1.2 / ratio).

Chosen where Phoenix does not document behaviour (verify against hardware logs if it matters):

- kD uses (reference velocity - measured velocity) in position modes and (reference
  acceleration - measured acceleration) in velocity modes; the integrator resets on a request
  type or slot change and is clamped to the peak output.
- Motion Magic with a jerk limit uses an online jerk-limited approximation, not CTRE's exact
  S-curve. Motion Magic Expo assumes a 12 V maximum input; a cruise velocity caps it by scaling
  that input. Motion Magic with zero cruise velocity or acceleration holds its start.
- The supply-limit lower timer runs while the demanded supply current is at or above the
  regular limit; regenerated current is not supply-limited.
- Arm_Cosine uses the measured position.
- Hardware limits compare the sign of the demanded output (volts or amps, before the stator and
  supply limits); autoset holds the position at its value while the limit is asserted;
  followers apply the leader's output without checking their own limits; an unwired
  normally-closed pin reads asserted, as on the device. CANrange detection is below
  threshold - hysteresis and clears above threshold + hysteresis (Phoenix's documented
  semantics); signal strength and the field of view are not modeled.
- Swerve wheel force feedforward is projected on the optimized target angle; open-loop drive
  adds its feedforward volts; a non-zero update period adds a steer velocity feedforward (target
  change / period, 180-degree flips excluded) to Position steer requests only.

Known gaps: no voltage ramps, differential or DutyCycle closed-loop requests,
no velocity-measurement filtering, CAN latency only through `SampledSignal`, no motor temperature or thermal limits, motor
rotor inertia must be folded into the plant inertia, the terrain is a height field (no
overhangs; tall steps should also be obstacles), the chassis is rigid (no suspension or bumper
compression beyond the penalty springs), and ball spin is not simulated on the ground.

## Monte Carlo runs

`scripts/sim/montecarlo.py` runs N copies of a test executable in parallel and summarizes them:

```sh
python3 scripts/sim/montecarlo.py --cmd "./build/install/simAutoTest --auto Left4" \
  --runs 200 --jobs 8 --out sim-runs --worst-metric autoTime --higher-is-worse --json summary.json
```

Each run gets `MAYHEM_SIM_SEED=<seed>` (seed it with `Rng(Rng::SeedFromEnv())`) and
`MAYHEM_SIM_OUT=<out>/run_<seed>.json`, where it writes
`{"passed": bool, "failure": "why", "metrics": {"name": number}, "log": "path.wpilog"}`. The
summary lists failure modes by frequency, metric percentiles (p5, p50, p95, min, max) and the
worst seeds with their logs to open in AdvantageScope. Exits 1 if any run failed.

## CAD to AdvantageScope

`scripts/sim/cad-to-advantagescope.py` turns a CAD GLB (an Onshape export of a whole robot:
hundreds of MB, millions of vertices, thousands of nodes) into an AdvantageScope custom robot
asset folder:

```sh
uv run scripts/sim/cad-to-advantagescope.py robot.glb robot-asset.json --list   # every instance
uv run scripts/sim/cad-to-advantagescope.py robot.glb robot-asset.json --out assets/
```

The JSON config names the CAD axes for robot forward and up (Onshape exports are often Z-up;
check the preview), the origin (or "auto": the x-y centre of the drivetrain parts, floor at the
lowest point of the `originMatch` parts), regexes of node paths to drop (fasteners, bearings,
spacers), `dropBelowFloor` (drop part instances whose top is below a height, e.g. unmated parts
left at an assembly origin under the robot) and `dropOutside` (a robot-frame box; instances
whose centre is outside it are dropped, except parts of a component, which may extend), and the articulated
components, each with node-path regexes and a joint (`revolute` axis + origin, or `prismatic`
axis). The script's docstring documents every field. `--list` prints every part instance (node index,
robot-frame box centre, z range, whether and why it is dropped), so strays that share a path with
real parts can be found by position. An optional `"clip": {"minZ": m, "maxZ": m}` on a component
(or at the top level for the base model) clamps its vertices to that robot-frame height range,
for parts cut down after the CAD export (e.g. a hopper trimmed to 0.555 m). Output: `Robot_<Name>/config.json`,
`model.glb`, `model_<i>.glb` (flat-shaded, CAD colours kept, robot frame, total size within
`targetMB`, default 15 MB), plus `Robot_<Name>.preview.png` (side and top views coloured by
component, with the origin and joint axes) and `Robot_<Name>.joints.json`. Copy the folder into
AdvantageScope's custom assets folder.

Each component's `zeroedPosition` is minus its joint origin, so robot code logs, in config order,
`Pose3d(origin, Rotation3d(axis * angle))` for a revolute joint and
`Pose3d(origin + axis * distance, Rotation3d())` for a prismatic one. Decimation is uniform
vertex clustering with the cell size bisected to the byte budget (a 232 MB, 5.7M-triangle robot
becomes 13.7 MB in ~18 s); `"quadric": true` adds a quadric pass first, which is sharper on
organic shapes but can fold long thin CAD parts.

## Tests

`lib-cpp/tests/game_rebuilt2026_test.cpp` checks REBUILT staging, FUEL dropped anywhere into
either HUB scoring only at the sensors and leaving through an exit, a 40-ball dump all counted
with nothing jammed, misses and the net, the timeline and grace, the CHUTE door, the CORRAL and
HUMAN PLAYER, strays put back, TOWER points and RP, and a 20 s AUTO on a full field under a time
budget. `game_reefscape2025_test.cpp` checks the 2025 game. `sim_mechanism_test.cpp` checks
mechanism colliders: component and robot poses composed, probes per shape, every kind of solid
(prism, capsule, mesh, margin, custom rule, tags passed, disabled), blocking only motion into a
group, REEFSCAPE's stations, alliance walls, guardrails, processor opening, reef pipes and base,
barge, the open channel at an L4 post, a held coral over a post (lined up and sideways) and a held
algae, REBUILT's HUB body and mesh, alliance wall and guardrail, and the cost near the reef.

`lib-cpp/tests/sim_devices_test.cpp`, `sim_swerve_test.cpp` and `sim_pieces_test.cpp` (run by
ctest) check: free speed, free current, stall current and torque of every curve; FOC vs
trapezoidal; velocity, position and all Motion Magic loops converge within their limits;
ArmCosine kG holds an arm; stator and supply (lower-limit) current limits; brake vs coast;
follower directions; battery sag and brownout; hard stops; top speed (5.2 m/s for 68 kg, Kraken
X60 FOC at 5.9:1 on 2 in wheels) and a traction-limited launch; a current-limited launch matching
the closed form (including wheel inertia) within 0.1%; lateral sliding at mu_k g; walls and a
5 cm panel at full speed without tunnelling; trench clearance by robot height; the REBUILT bump
straight at 1, 2 and 4 m/s and at 45 degrees (roll, an unloaded wheel); high-centring a 4.1 cm
belly pan by crawling over the ridge; X-brake holding on a 15-degree ramp (and sliding when mu is
too low); static slope loads vs closed form; Phoenix request math; robot-robot pushing; 20 ms
Steps stay stable; spawning under an overhead trench arm, into a wall or column, into another
robot and on top of game pieces resolves without a launch; drag-free projectile ranges vs closed form, drag and Magnus; bounce and
rolling; 500 balls with a robot plowing through them under a time budget; intake capacity and
goal entry direction; sleeping balls (a resting field costs nothing, a hit or a robot's bumper and intake wake one and it behaves as if awake); and bit-for-bit determinism. `sim_cylinders_test.cpp` checks coral at rest
(no drift, sleeping), a flat drop's rebound against e^2 h, a standing coral pushed at the top
falling over its base edge and pushed at the base sliding upright, rolling across the axis vs
sliding along it at mu g (closed form), a bumper and an end-effector plate pushing a coral, a
robot spawned on one, a wall and a prism stopping one, resting on and tipping off a box,
stacking, the intake query and hold/release, a spinning roller driving a coral, a coral pinched by
a force-limited plate against the carpet and against the robot's own box and by two jaws on one
robot (robot impulse within maxForce dt, no tipping, no launch, reports naming the collider),
bars and sloped faces tipping a standing coral at 15 to 28 cm (and one pressed low sliding
upright), an arm of three shapes sharing one force budget (reaction within it, robot not lifted
below the lifting force, lifted onto the coral and no further above it),
SetFromRobotFrame matching a robot-frame collider, 20 coral under a time budget, and determinism.
`sim_algae_test.cpp` checks a ball's bounce against e^2 h and rolling without slip, low and high
reef algae settling and sleeping in a cradle of capsule pipes, surviving 1 and 6 cm scrapes and a
1 or 6 cm lift and coming off a 12 cm one, an algae resting on a standing coral and falling when it
is knocked over, one dropped on a lying coral, a 150 N plate pinching a ball (robot impulse within
maxForce dt, reported as limited), a bumper pushing one, the ball intake query, and determinism
with coral and algae together. `sim_sensors_test.cpp` checks the camera's projection, each
detection limit, occlusion by a prism and another robot (and not by the tag's own mount), motion
blur against fx w t_exp, frame rate and latency, error growing with distance and smaller for
non-coplanar tags, single-tag ambiguity and mirrored solutions frontal vs oblique, determinism,
SampledSignal timing, and the gyro's scale error, bias, saturation and seeded random walk.
