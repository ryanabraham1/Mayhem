// The 2026 REBUILT game (mayhem::games::rebuilt2026): staging, FUEL through the HUB's CAD and
// counter (scored at the sensors, out the exits), a dumped stream with no jam, the timeline and
// the 3 s grace, the AUTO winner going inactive first, the CHUTE door, the CORRAL and the HUMAN
// PLAYER, strays put back, TOWER levels, and the cost of a full field.
#include "mayhem/games/rebuilt2026.hpp"
#include "sim_check.hpp"

#include <chrono>

using namespace mayhem;
using namespace mayhem::games::rebuilt2026;
using sim::PieceState;
using sim::Vec3;

namespace {

constexpr double kDt = 0.001;

struct Clock {
  double t = 0;
  void Run(Game& g, double seconds) {
    const int steps = static_cast<int>(seconds / kDt + 0.5);
    for (int k = 0; k < steps; ++k) {
      g.Step(kDt, t);
      t += kDt;
    }
  }
};

int Active(const Game& g) {
  int n = 0;
  for (const auto& b : g.Fuel().Balls()) n += b.state == PieceState::OnGround || b.state == PieceState::Flying;
  return n;
}

/** 504 FUEL: 360 in the NEUTRAL ZONE (48 preloaded), 24 per DEPOT and per CHUTE. */
void Staging() {
  Score s;
  Game g({}, s);
  g.PlaceFieldFuel();
  SIM_CHECK(g.Fuel().Balls().size() == 456, "456 on the field: %zu", g.Fuel().Balls().size());
  int neutral = 0, depots = 0;
  for (const auto& b : g.Fuel().Balls()) {
    const double x = b.position[0], y = b.position[1];
    if (std::abs(x - kFieldLength / 2) < 72 * kInch / 2 && std::abs(y - kFieldWidth / 2) < 206 * kInch / 2) ++neutral;
    if ((x < 0.7 || x > kFieldLength - 0.7) && x > 0 && x < kFieldLength) ++depots;
  }
  SIM_CHECK(neutral == 360, "neutral zone %d", neutral);
  SIM_CHECK(depots == 48, "depots %d", depots);
  SIM_CHECK(g.ChuteCount(false) == 24 && g.ChuteCount(true) == 24, "chutes %d %d", g.ChuteCount(false),
            g.ChuteCount(true));
  // Fewer preloads: the rest go in the box, never overlapping.
  const auto all = Game::NeutralFuel(408);
  SIM_CHECK(all.size() == 408, "408 at most: %zu", all.size());
  double closest = 1;
  for (std::size_t i = 0; i < all.size(); ++i)
    for (std::size_t j = i + 1; j < all.size(); ++j)
      closest = std::min(closest, std::hypot(all[i][0] - all[j][0], all[i][1] - all[j][1]));
  SIM_CHECK(closest >= 2 * fuel::kRadius - 1e-9, "no overlap: %.4f", closest);
  for (const auto& p : all)
    SIM_CHECK(std::abs(p[1] - kFieldWidth / 2) + fuel::kRadius <= 206 * kInch / 2 + 1e-6, "in the 206 in box %.3f",
              p[1]);
  // Staged and untouched, the field is at rest: nearly every ball sleeps.
  Clock c;
  c.Run(g, 2.0);
  SIM_CHECK(g.Fuel().AsleepCount() >= 400, "resting balls sleep: %zu", g.Fuel().AsleepCount());
  SIM_CHECK(g.ChuteCount(false) == 24, "the door holds the chute: %d", g.ChuteCount(false));
}

/** Dropped through the opening anywhere: down the ramps, through the counter, scored, out an exit. */
void ThroughTheHub() {
  for (bool red : {false, true}) {
    const double drops[][2] = {{0, 0}, {0.2, 0.3}, {-0.3, -0.3}, {0.25, -0.1}, {-0.35, 0}};
    for (const auto& d : drops) {
      Score s;
      Game g({}, s);
      g.SetMode(Mode::Teleop, 0);
      const auto c = hub::Center(red);
      const double sx = red ? -1 : 1;
      const int ball = g.Fuel().Launch({c[0] + sx * d[0], c[1] + sx * d[1], 2.2}, {0, 0, -1});
      Clock clock;
      clock.Run(g, 0.3);
      SIM_CHECK(s.Of(red).fuelTeleop == 0, "not scored entering the opening");
      clock.Run(g, 5.7);
      SIM_CHECK(s.Of(red).fuelTeleop == 1 && s.Of(!red).Points() == 0, "%s (%.2f, %.2f) scored %d",
                red ? "red" : "blue", d[0], d[1], s.Of(red).fuelTeleop);
      const Vec3 out = hub::ToLocal(red, g.Fuel().Balls()[static_cast<std::size_t>(ball)].position);
      SIM_CHECK(out[0] > hub::kHalf + fuel::kRadius && out[2] < 0.1,
                "out an exit onto the NEUTRAL ZONE side: (%.2f, %.2f, %.2f)", out[0], out[1], out[2]);
    }
  }
}

/** A dumper's worth at once: every one is counted, none jams, they leave through all four exits. */
void DumpedStream() {
  Score s;
  Game g({}, s);
  g.SetMode(Mode::Teleop, 0);
  const auto c = hub::Center(false);
  constexpr int kBalls = 40;
  Clock clock;
  for (int k = 0; k < kBalls; ++k) {
    const double y = -0.25 + 0.5 * ((k * 7) % 11) / 10.0, x = -0.25 + 0.5 * ((k * 3) % 7) / 6.0;
    g.Fuel().Launch({c[0] + x, c[1] + y, 2.3}, {0.3, 0, -1.5});
    clock.Run(g, 0.05);  // 20 balls a second
  }
  clock.Run(g, 15);
  SIM_CHECK(s.blue.fuelTeleop == kBalls, "all %d counted: %d", kBalls, s.blue.fuelTeleop);
  int inside = 0;
  std::array<int, 4> lanes{};
  for (const auto& b : g.Fuel().Balls()) {
    const Vec3 l = hub::ToLocal(false, b.position);
    if (std::abs(l[0]) < hub::kHalf && std::abs(l[1]) < hub::kHalf) ++inside;
    if (l[0] > hub::kHalf)
      for (std::size_t k = 0; k < 4; ++k) lanes[k] += std::abs(l[1] - hub::kLaneCenterY[k]) < 0.6 && (k < 2) == (l[1] < 0);
  }
  SIM_CHECK(inside == 0, "nothing left in the HUB: %d", inside);
  SIM_CHECK(lanes[0] + lanes[1] > 5 && lanes[2] + lanes[3] > 5, "both sides used: %d %d", lanes[0] + lanes[1],
            lanes[2] + lanes[3]);
}

/** A shot that hits the HUB's side panel bounces off and does not score; the net stops overshots. */
void MissesAndTheNet() {
  Score s;
  Game g({}, s);
  g.SetMode(Mode::Teleop, 0);
  const auto c = hub::Center(false);
  // Into the front panel, below the rim.
  g.Fuel().Launch({c[0] - 2.0, c[1], 1.0}, {6, 0, 1.0});
  // Over the top, into the net behind.
  const int over = g.Fuel().Launch({c[0] - 1.0, c[1] + 0.2, 2.8}, {7, 0, 0.5});
  Clock clock;
  double highest = -10;  // furthest the overshot got while above the net's bottom edge
  for (int k = 0; k < 4000; ++k) {
    clock.Run(g, kDt);
    const Vec3 l = hub::ToLocal(false, g.Fuel().Balls()[static_cast<std::size_t>(over)].position);
    if (l[2] > games::rebuilt2026::cad::kNetZ0) highest = std::max(highest, l[0]);
  }
  SIM_CHECK(s.blue.Points() == 0, "no points: %d", s.blue.Points());
  SIM_CHECK(highest < games::rebuilt2026::cad::kNetX0 + 0.1, "the net stopped it at %.2f m past the centre",
            highest);
}

/** Table 6-3 and the 3 s grace; the alliance with more AUTO FUEL is inactive first. */
void Timeline() {
  Score s;
  Game g({}, s);
  g.SetMode(Mode::Auto, 0);
  SIM_CHECK(g.PeriodAt(10) == Period::Auto && g.HubActive(false, 10) && g.HubActive(true, 10), "AUTO: both");
  SIM_CHECK(g.PeriodAt(21) == Period::AutoGrace && !g.HubActive(false, 21) && g.HubCounts(false, 22.9),
            "AUTO's 3 s");
  SIM_CHECK(!g.HubCounts(false, 23.1), "then nothing");
  // Blue scores 2 in AUTO, red 1.
  const auto drop = [&](bool red) {
    const auto c = hub::Center(red);
    g.Fuel().Launch({c[0], c[1] + 0.1, 2.2}, {0, 0, -1});
  };
  Clock clock;
  drop(false);
  drop(false);
  clock.Run(g, 0.2);
  drop(true);
  clock.Run(g, 19.8);
  g.SetMode(Mode::Disabled, clock.t);
  SIM_CHECK(!g.FirstInactiveIsRed(), "not decided during AUTO's 3 s");
  clock.Run(g, 3.1);
  SIM_CHECK(s.blue.fuelAuto == 2 && s.red.fuelAuto == 1, "auto fuel %d %d", s.blue.fuelAuto, s.red.fuelAuto);
  SIM_CHECK(g.FirstInactiveIsRed() && !*g.FirstInactiveIsRed(), "blue scored more: blue inactive first");
  g.SetMode(Mode::Teleop, 30.0);
  clock.Run(g, 30.0 - clock.t);
  const double t0 = 30.0;
  SIM_CHECK(g.HubActive(false, t0 + 5) && g.HubActive(true, t0 + 5), "TRANSITION: both");
  SIM_CHECK(!g.HubActive(false, t0 + 15) && g.HubActive(true, t0 + 15), "SHIFT 1: blue off");
  SIM_CHECK(g.HubActive(false, t0 + 40) && !g.HubActive(true, t0 + 40), "SHIFT 2: red off");
  SIM_CHECK(!g.HubActive(false, t0 + 70) && g.HubActive(true, t0 + 70), "SHIFT 3");
  SIM_CHECK(g.HubActive(false, t0 + 90) && !g.HubActive(true, t0 + 90), "SHIFT 4");
  SIM_CHECK(g.HubActive(false, t0 + 120) && g.HubActive(true, t0 + 120), "END GAME: both");
  SIM_CHECK(g.HubCounts(true, t0 + 37.9) && !g.HubCounts(true, t0 + 38.1), "red's grace after SHIFT 1");
  SIM_CHECK(g.PeriodAt(t0 + 141) == Period::TeleopGrace && g.HubCounts(false, t0 + 142.9) &&
                !g.HubCounts(false, t0 + 143.1),
            "TELEOP's 3 s");
  // FUEL into blue's inactive HUB in SHIFT 1 counts nothing; red's does.
  clock.Run(g, t0 + 15 - clock.t);
  drop(false);
  drop(true);
  clock.Run(g, 3);
  SIM_CHECK(s.blue.fuelInactive == 1 && s.blue.fuelTeleop == 0, "blue inactive: %d %d", s.blue.fuelInactive,
            s.blue.fuelTeleop);
  SIM_CHECK(s.red.fuelTeleop == 1, "red active: %d", s.red.fuelTeleop);
  // Tie in AUTO (practice, no AUTO): the FMS's pick, the same for the same seed.
  Score a, b;
  Game ga({false, 360, true, 7}, a), gb({false, 360, true, 7}, b);
  ga.SetMode(Mode::Teleop, 0);
  gb.SetMode(Mode::Teleop, 0);
  SIM_CHECK(ga.FirstInactiveIsRed() && gb.FirstInactiveIsRed() && *ga.FirstInactiveIsRed() == *gb.FirstInactiveIsRed(),
            "seeded tie-break");
}

/** The door holds 24 in the CHUTE; opened, they roll down and out onto the FIELD. */
void ChuteDoor() {
  Score s;
  Game g({}, s);
  g.PlaceFieldFuel();
  Clock clock;
  clock.Run(g, 1.0);
  SIM_CHECK(g.ChuteCount(false) == 24, "staged: %d", g.ChuteCount(false));
  g.SetChuteDoorOpen(false, true);
  clock.Run(g, 6.0);
  SIM_CHECK(g.ChuteCount(false) == 0, "emptied: %d", g.ChuteCount(false));
  SIM_CHECK(g.ChuteCount(true) == 24, "red's still closed: %d", g.ChuteCount(true));
  int onField = 0;
  for (const auto& b : g.Fuel().Balls())
    onField += b.position[0] > 0 && b.position[0] < 3.0 && b.position[1] < 3.0 && b.position[2] < 0.1;
  SIM_CHECK(onField >= 24, "out in front of the OUTPOST: %d", onField);
  SIM_CHECK(s.fuelReturned == 0, "none left the FIELD: %d", s.fuelReturned);
}

/** Push a ball at 0.5 m/s toward the wall, like a robot's bumper, until it is over the lip. */
void PushIntoCorral(Game& g, Clock& clock, double y) {
  const Vec3 p = outpost::ToField(false, 0.3, y, fuel::kRadius);
  const int ball = g.Fuel().Spawn(p[0], p[1]);
  for (int k = 0; k < 3000; ++k) {
    sim::Ball& b = g.Fuel().Get(ball);
    if (b.position[0] > -0.02) {
      b.velocity[0] = -0.5;
      g.Fuel().Wake(ball);
    }
    clock.Run(g, kDt);
  }
}

/** Pushed through the opening, FUEL rolls down into the CORRAL; the HUMAN PLAYER loads it. */
void CorralAndHumanPlayer() {
  Score s;
  Game g({}, s);
  Clock clock;
  PushIntoCorral(g, clock, 0.2);
  SIM_CHECK(g.CorralCount(false) == 1, "in the CORRAL: %d", g.CorralCount(false));
  SIM_CHECK(s.fuelReturned == 0, "not a stray");
  SIM_CHECK(g.HumanPlayerLoad(false), "loaded");
  clock.Run(g, 1.0);
  SIM_CHECK(g.CorralCount(false) == 0 && g.ChuteCount(false) == 1, "into the CHUTE: %d %d", g.CorralCount(false),
            g.ChuteCount(false));
  // Over the wall from the OUTPOST AREA.
  PushIntoCorral(g, clock, -0.2);
  SIM_CHECK(g.HumanPlayerThrow(false, {4.0, 0.5, 2.0}), "thrown");
  clock.Run(g, 2.0);
  SIM_CHECK(g.CorralCount(false) == 0 && s.fuelReturned == 0, "on the FIELD");
}

/** Over the guardrail: FIELD STAFF put it back near where it left, after a moment. */
void Strays() {
  Score s;
  Game g({}, s);
  const int ball = g.Fuel().Launch({6.0, 0.5, 0.8}, {0, -4, 1});
  Clock clock;
  clock.Run(g, 1.0);
  SIM_CHECK(g.Fuel().Balls()[static_cast<std::size_t>(ball)].state == PieceState::Removed, "off the FIELD");
  clock.Run(g, 3.0);
  const auto& b = g.Fuel().Balls()[static_cast<std::size_t>(ball)];
  SIM_CHECK(s.fuelReturned == 1 && b.state == PieceState::OnGround, "put back: %d", s.fuelReturned);
  SIM_CHECK(std::abs(b.position[0] - 6.0) < 0.5 && b.position[1] > 0.2 && b.position[1] < 0.5, "where it left (%.2f, %.2f)",
            b.position[0], b.position[1]);
}

/** 6.5.2 levels; AUTO pays 15 for at most two robots, TELEOP 10/20/30 each. */
void Tower() {
  SIM_CHECK(TowerLevel({false, true, 0.5}) == 0, "touching the carpet");
  SIM_CHECK(TowerLevel({true, false, 0.5}) == 0, "not on a rung");
  SIM_CHECK(TowerLevel({true, true, 0.3}) == 1, "L1");
  SIM_CHECK(TowerLevel({true, true, 0.72}) == 2, "L2: above the LOW rung");
  SIM_CHECK(TowerLevel({true, true, 1.17}) == 3, "L3: above the MID rung");
  Score s;
  Game g({false}, s);
  g.towerLevels = [](bool red) { return red ? std::vector<int>{1, 1, 1} : std::vector<int>{3, 0, 1}; };
  g.SetMode(Mode::Auto, 0);
  Clock clock;
  clock.Run(g, 20.01);
  SIM_CHECK(s.red.towerAuto == 30 && s.blue.towerAuto == 30, "AUTO: 2 robots max: %d %d", s.red.towerAuto,
            s.blue.towerAuto);
  g.SetMode(Mode::Teleop, clock.t);
  const double start = clock.t;
  clock.Run(g, 143.01);
  SIM_CHECK(s.red.towerTeleop == 30 && s.blue.towerTeleop == 40, "TELEOP: %d %d (from %.1f)", s.red.towerTeleop,
            s.blue.towerTeleop, start);
  const auto rp = Ranking(s.blue, s.red);
  SIM_CHECK(rp.traversal && rp.match == 3, "TRAVERSAL and the win");
}

/** A whole AUTO on a staged field with a ball stream: well under a second of CPU. */
void Speed() {
  Score s;
  Game g({}, s);
  g.PlaceFieldFuel();
  g.SetMode(Mode::Auto, 0);
  const auto c = hub::Center(false);
  Clock clock;
  const auto start = std::chrono::steady_clock::now();
  for (int k = 0; k < 20; ++k) {
    g.Fuel().Launch({c[0] - 0.1, c[1] + 0.02 * k, 2.3}, {0, 0, -1});
    clock.Run(g, 1.0);
  }
  const double seconds = std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count();
  std::printf("20 s of AUTO, %d FUEL: %.3f s\n", Active(g), seconds);
  if (kSimOptimized) SIM_CHECK(seconds < 0.25, "20 s of field in %.3f s", seconds);
  SIM_CHECK(s.blue.fuelAuto >= 18, "the stream scored: %d", s.blue.fuelAuto);
}

}  // namespace

int main() {
  Staging();
  ThroughTheHub();
  DumpedStream();
  MissesAndTheNet();
  Timeline();
  ChuteDoor();
  CorralAndHumanPlayer();
  Strays();
  Tower();
  Speed();
  return SimResult("game_rebuilt2026");
}
